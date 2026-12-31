import { isAppSoundKey, isReleaseVersion, type AppSoundKey } from '@monky/shared';
import {
  DEFAULT_ACCENT, DEFAULT_ACCESSIBILITY, EventBus, SERVER_SOUND_PACK_MODES, chatSoundModeMap, globalChatSoundMode, readMutedSoundPackOffers,
  SOUNDBOARD_DEFAULT_LIMIT, isSoundboardLimitLevel, readPinnedSoundPack, resolveChatSoundMode, restoreAccent, restoreAccessibility,
  type AccentName, type AccessibilityPreferences, type ChatSoundMode, type PinnedSoundPack, type ResolvedChatSoundMode, type ServerSoundPackMode,
} from '@monky/client-core';
import { DEFAULT_VOICE, restoreVoice, type VoicePreferences } from './voicePreferences';
import { KEPT_FILE_NAME } from './keptFileName';
import { NORMAL_VOLUME, readVolume, readVolumes, withVolume } from './call/volumes';
import { readJson, writeJson } from '../platform/storage';

const PREFERENCES_KEY = 'monky_preferences';

/** What the person chose in Settings, kept on this phone. */
export interface AppPreferences {
  /** The incoming-message cue, everywhere unless a server or channel says otherwise (#153). */
  chatSound: boolean;
  chatSoundMentionsOnly: boolean;
  /** A light vibration answering switches, choices and call buttons. */
  haptics: boolean;
  chatSoundServers: Record<string, Exclude<ChatSoundMode, 'inherit'>>;
  chatSoundChannels: Record<string, Exclude<ChatSoundMode, 'inherit'>>;
  /** Contrast, motion, status shapes, underlined links and what a screen reader is told (the desktop's Accessibility tab). */
  accessibility: AccessibilityPreferences;
  /** How the microphone is opened and when it sends (the desktop's Voice tab). */
  voice: VoicePreferences;
  /** "Receber chamadas de atenção": people in the same call may ring this phone. */
  voiceAttention: boolean;
  /** Whose sounds play (server-sound-pack): Monky's own, or the pack of the server chosen, as last seen. */
  serverSoundPackMode: ServerSoundPackMode;
  serverSoundPackPinned: PinnedSoundPack | null;
  /** Servers whose sounds are never offered again, by server id. */
  serverSoundPackOfferMuted: string[];
  /** The person's own sound for a cue: the name of its file among the app's documents. */
  customSounds: Partial<Record<AppSoundKey, string>>;
  /** How loud the soundboard plays here, 0 to 100, and whether it is silenced (only for this person). */
  soundboardVolume: number;
  soundboardMuted: boolean;
  /** The soundboard limiter (the desktop's): it holds clips under a ceiling, 1 (most reduction) to 10. */
  soundboardLimiterEnabled: boolean;
  soundboardLoudnessLimit: number;
  /** Sounds of this phone's soundboard marked as favorites, by file name. */
  soundboardFavorites: string[];
  /** How loud calls play here (0 to 200): everything heard in them, then each person, each person's screens and each bot's miniapps, by member id. */
  outputVolume: number;
  userVolumes: Record<string, number>;
  screenVolumes: Record<string, number>;
  miniappVolumes: Record<string, number>;
  /** A watched screen floats over other apps when the person leaves Monky (the desktop's automatic PiP). */
  screenAutoPip: boolean;
  /** How loud the audio files of a conversation play here, 0 to 100. */
  audioVolume: number;
  accent: AccentName;
  /** "Receive beta versions": which releases count when looking for a newer one. */
  betaUpdates: boolean;
  /** The version whose notice was put away; a newer one is told again. */
  updateDismissed: string | null;
}

function readCustomSounds(value: unknown): Partial<Record<AppSoundKey, string>> {
  const sounds: Partial<Record<AppSoundKey, string>> = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return sounds;
  for (const [key, file] of Object.entries(value)) {
    if (isAppSoundKey(key) && typeof file === 'string' && KEPT_FILE_NAME.test(file)) sounds[key] = file;
  }
  return sounds;
}

function readNames(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((name): name is string => typeof name === 'string' && name.length <= 255))] : [];
}

const DEFAULTS: AppPreferences = {
  chatSound: true,
  chatSoundMentionsOnly: false,
  haptics: true,
  chatSoundServers: {},
  chatSoundChannels: {},
  accessibility: DEFAULT_ACCESSIBILITY,
  voice: DEFAULT_VOICE,
  voiceAttention: true,
  serverSoundPackMode: 'off',
  serverSoundPackPinned: null,
  serverSoundPackOfferMuted: [],
  customSounds: {},
  soundboardVolume: 80,
  soundboardMuted: false,
  soundboardLimiterEnabled: false,
  soundboardLoudnessLimit: SOUNDBOARD_DEFAULT_LIMIT,
  soundboardFavorites: [],
  outputVolume: NORMAL_VOLUME,
  userVolumes: {},
  screenVolumes: {},
  miniappVolumes: {},
  screenAutoPip: true,
  audioVolume: 100,
  accent: DEFAULT_ACCENT,
  betaUpdates: false,
  updateDismissed: null,
};

export const preferenceEvents = new EventBus<{ changed: void }>();

let cached: AppPreferences | null = null;

function read(): AppPreferences {
  const stored = readJson(PREFERENCES_KEY);
  if (typeof stored !== 'object' || stored === null) return DEFAULTS;
  const flag = (key: 'chatSound' | 'chatSoundMentionsOnly' | 'haptics' | 'voiceAttention' | 'soundboardMuted' | 'soundboardLimiterEnabled' | 'screenAutoPip' | 'betaUpdates'): boolean => {
    const value: unknown = key in stored ? Reflect.get(stored, key) : undefined;
    return typeof value === 'boolean' ? value : DEFAULTS[key];
  };
  const field = (key: string): unknown => key in stored ? Reflect.get(stored, key) : undefined;
  const pinned = readPinnedSoundPack(field('serverSoundPackPinned'));
  const mode = SERVER_SOUND_PACK_MODES.find(own => own === field('serverSoundPackMode'));
  const percent = (key: 'soundboardVolume' | 'audioVolume'): number => {
    const value = field(key);
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : DEFAULTS[key];
  };
  const limit = field('soundboardLoudnessLimit');
  const dismissed = field('updateDismissed');
  return {
    chatSound: flag('chatSound'),
    chatSoundMentionsOnly: flag('chatSoundMentionsOnly'),
    haptics: flag('haptics'),
    voiceAttention: flag('voiceAttention'),
    chatSoundServers: chatSoundModeMap('chatSoundServers' in stored ? stored.chatSoundServers : undefined),
    chatSoundChannels: chatSoundModeMap('chatSoundChannels' in stored ? stored.chatSoundChannels : undefined),
    accessibility: restoreAccessibility('accessibility' in stored ? stored.accessibility : undefined),
    voice: restoreVoice('voice' in stored ? stored.voice : undefined),
    // A pinned pack that cannot be read back leaves Monky's own sounds, as the desktop does.
    serverSoundPackMode: mode && pinned ? mode : 'off',
    serverSoundPackPinned: pinned,
    serverSoundPackOfferMuted: readMutedSoundPackOffers(field('serverSoundPackOfferMuted')),
    customSounds: readCustomSounds(field('customSounds')),
    soundboardVolume: percent('soundboardVolume'),
    soundboardMuted: flag('soundboardMuted'),
    soundboardLimiterEnabled: flag('soundboardLimiterEnabled'),
    soundboardLoudnessLimit: isSoundboardLimitLevel(limit) ? limit : SOUNDBOARD_DEFAULT_LIMIT,
    soundboardFavorites: readNames(field('soundboardFavorites')),
    outputVolume: readVolume(field('outputVolume')),
    userVolumes: readVolumes(field('userVolumes')),
    screenVolumes: readVolumes(field('screenVolumes')),
    miniappVolumes: readVolumes(field('miniappVolumes')),
    screenAutoPip: flag('screenAutoPip'),
    audioVolume: percent('audioVolume'),
    accent: restoreAccent(field('accent')),
    betaUpdates: flag('betaUpdates'),
    updateDismissed: isReleaseVersion(dismissed) ? dismissed : null,
  };
}

export function preferences(): AppPreferences {
  cached ??= read();
  return cached;
}

export function updateAccessibility(change: Partial<AccessibilityPreferences>): void {
  updatePreferences({ accessibility: { ...preferences().accessibility, ...change } });
}

export function updateVoice(change: Partial<VoicePreferences>): void {
  updatePreferences({ voice: { ...preferences().voice, ...change } });
}

/** How loud a person, the screens they share or a bot's miniapps sound in this phone's calls. */
export function setPersonVolume(kind: 'userVolumes' | 'screenVolumes' | 'miniappVolumes', userId: string, volume: number): void {
  updatePreferences({ [kind]: withVolume(preferences()[kind], userId, volume) });
}

export function updatePreferences(change: Partial<AppPreferences>): void {
  cached = { ...preferences(), ...change };
  writeJson(PREFERENCES_KEY, cached);
  preferenceEvents.emit('changed');
}

/** The choice a server or a channel made for its messages; 'inherit' when it follows the level above. */
export function chatSoundOverride(level: 'server' | 'channel', id: string): ChatSoundMode {
  const map = level === 'server' ? preferences().chatSoundServers : preferences().chatSoundChannels;
  return map[id] ?? 'inherit';
}

export function setChatSoundOverride(level: 'server' | 'channel', id: string, mode: ChatSoundMode): void {
  const key = level === 'server' ? 'chatSoundServers' : 'chatSoundChannels';
  const next = { ...preferences()[key] };
  if (mode === 'inherit') delete next[id];
  else next[id] = mode;
  updatePreferences({ [key]: next });
}

/** How a channel's messages call for attention: the channel's choice, then the server's, then the app's. */
export function chatSoundModeOf(serverId: string | undefined, channelId: string): ResolvedChatSoundMode {
  const { chatSound, chatSoundMentionsOnly } = preferences();
  return resolveChatSoundMode(
    chatSoundOverride('channel', channelId),
    serverId ? chatSoundOverride('server', serverId) : 'inherit',
    globalChatSoundMode(chatSound, chatSoundMentionsOnly),
  );
}
