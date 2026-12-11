import {
  DEFAULT_ACCESSIBILITY, EventBus, chatSoundModeMap, globalChatSoundMode, resolveChatSoundMode, restoreAccessibility,
  type AccessibilityPreferences, type ChatSoundMode, type ResolvedChatSoundMode,
} from '@monky/client-core';
import { DEFAULT_VOICE, restoreVoice, type VoicePreferences } from './voicePreferences';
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
};

export const preferenceEvents = new EventBus<{ changed: void }>();

let cached: AppPreferences | null = null;

function read(): AppPreferences {
  const stored = readJson(PREFERENCES_KEY);
  if (typeof stored !== 'object' || stored === null) return DEFAULTS;
  const flag = (key: 'chatSound' | 'chatSoundMentionsOnly' | 'haptics' | 'voiceAttention'): boolean => {
    const value: unknown = key in stored ? Reflect.get(stored, key) : undefined;
    return typeof value === 'boolean' ? value : DEFAULTS[key];
  };
  return {
    chatSound: flag('chatSound'),
    chatSoundMentionsOnly: flag('chatSoundMentionsOnly'),
    haptics: flag('haptics'),
    voiceAttention: flag('voiceAttention'),
    chatSoundServers: chatSoundModeMap('chatSoundServers' in stored ? stored.chatSoundServers : undefined),
    chatSoundChannels: chatSoundModeMap('chatSoundChannels' in stored ? stored.chatSoundChannels : undefined),
    accessibility: restoreAccessibility('accessibility' in stored ? stored.accessibility : undefined),
    voice: restoreVoice('voice' in stored ? stored.voice : undefined),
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
