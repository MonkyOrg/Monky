import {
  QualityPresetType,
  QualityProfile,
  DEFAULT_CUSTOM_PROFILE,
  DEFAULT_QUALITY_PRESET,
  QUALITY_PRESET_REVISION,
  restoreQualityPreset,
  PttKeyBinding,
  OverlayMode,
  OverlayLayout,
  OverlayPosition,
  OverlayBounds,
  OverlayConfig,
  botSettingsValuesSchema,
  customStatusSchema,
  type CustomStatus,
  normalizeBotLocale,
  type BotFormValues,
  type BotLocale,
  type ScreenEncodingMode,
  type ScreenCodec, type ScreenEncodingStrategy, type ScreenFormat, screenFormatSchema,
  type ScreenCaptureGpuPriority, screenCaptureGpuPrioritySchema,
} from '@monky/shared';
import { appEvents } from '../core/EventBus';
import {
  isNoiseSuppressionMode, resolveAudioOutput, restoreAudioOutputDevices, restoreNoiseSuppressionMode,
  type AudioOutputCategory, type AudioOutputDevices, type NoiseSuppressionMode,
} from '../utils/audioPreferences';
import { restoreMediaDeviceLabels } from '../utils/savedMediaDevices';
import { DEFAULT_ACCESSIBILITY, restoreAccessibility, type AccessibilityPreferences } from '../utils/accessibilityPreferences';
import { autoEntryServerKey, restoreAutoEntryServerKeys, type AutoEntryServerAddress } from '../utils/autoEntry';
import { normalizeCustomQualityProfile } from '../utils/qualityProfileLimits';
import { platformSupports } from '../platform/capabilities';
import type { ResolvedChatSoundMode } from '@monky/client-core';
import {
  SERVER_SOUND_PACK_MODES, readMutedSoundPackOffers, readPinnedSoundPack, type PinnedSoundPack, type ServerSoundPackMode,
} from '../core/serverSoundPackSources';

const DEFAULT_SCREEN_FORMAT: ScreenFormat = 'main';

/**
 * Chat-notification-sound mode for the 3-level configuration (#153).
 * - `inherit`: fall back to the next level up (channel → server → global).
 * - `all`: play the cue for every message.
 * - `mentions`: play the cue only when the current user is @-mentioned.
 * - `none`: never play the cue.
 */
export type ChatSoundMode = 'inherit' | 'all' | 'mentions' | 'none';

/** The resolved (effective) mode, after `inherit` has been resolved away. */
export type { ResolvedChatSoundMode };
export type ScreenShareReceiver = 'native' | 'chromium';

/** When a whole screen carrying the sound stops: ask, always hand the sound to what stays on air, or let it end. */
export const SCREEN_AUDIO_HANDOFFS = ['ask', 'always', 'never'] as const;
export type ScreenAudioHandoff = typeof SCREEN_AUDIO_HANDOFFS[number];
const CHAT_SOUND_MODES: ChatSoundMode[] = ['inherit', 'all', 'mentions', 'none'];
const MAX_BOT_PREFERENCE_SCOPES = 256;
const STORAGE_KEY = 'monky_settings';
/** How long a grouped save waits after the last change before writing. */
const SAVE_DELAY_MS = 300;

/** Everything `save()` writes, in the order it is stored. */
function savedSettings(store: SettingsStore) {
  return {
    qualityPreset: store.qualityPreset,
    qualityPresetRevision: store.qualityPresetRevision,
    screenEncodingMode: store.screenEncodingMode,
    screenEncodingStrategy: store.screenEncodingStrategy,
    preferredScreenCodec: store.preferredScreenCodec,
    screenFormat: store.screenFormat,
    screenCaptureGpuPriority: store.screenCaptureGpuPriority,
    vadSensitivity: store.vadSensitivity,
    speechDetectionEnabled: store.speechDetectionEnabled,
    inputVolume: store.inputVolume,
    outputVolume: store.outputVolume,
    navigationSidebarHidden: store.navigationSidebarHidden,
    membersSidebarHidden: store.membersSidebarHidden,
    discordWebEnabled: store.discordWebEnabled,
    discordWebBackground: store.discordWebBackground,
    discordWebNoticeAccepted: store.discordWebNoticeAccepted,
    selectedMicrophoneId: store.selectedMicrophoneId,
    selectedSpeakerId: store.selectedSpeakerId,
    advancedAudioOutputs: store.advancedAudioOutputs,
    audioOutputDevices: store.audioOutputDevices,
    selectedCameraId: store.selectedCameraId,
    mediaDeviceLabels: store.mediaDeviceLabels,
    maxUploadKbps: store.maxUploadKbps,
    maxDownloadKbps: store.maxDownloadKbps,
    userVolumes: store.userVolumes,
    noiseSuppressionEnabled: store.noiseSuppressionEnabled,
    noiseSuppressionMode: store.noiseSuppressionMode,
    lastNoiseSuppressionMode: store.lastNoiseSuppressionMode,
    inputMode: store.inputMode,
    pttKey: store.pttKey,
    pttReleaseDelay: store.pttReleaseDelay,
    pttSoundCue: store.pttSoundCue,
    isMuted: store.isMuted,
    isDeafened: store.isDeafened,
    soundboardFolderPath: store.soundboardFolderPath,
    botDownloadConfirmationExceptions: store.botDownloadConfirmationExceptions,
    botUserPreferences: store.botUserPreferences,
    botLocalePreferences: store.botLocalePreferences,
    soundboardVolume: store.soundboardVolume,
    soundboardMuted: store.soundboardMuted,
    soundboardLimiterEnabled: store.soundboardLimiterEnabled,
    soundboardLoudnessLimit: store.soundboardLoudnessLimit,
    stickersFolderPath: store.stickersFolderPath,
    screenAudioVolumes: store.screenAudioVolumes,
    miniappVolumes: store.miniappVolumes,
    screenShareTelemetryEnabled: store.screenShareTelemetryEnabled,
    screenShareReceiver: store.getScreenShareReceiver(),
    screenSharePreviewPauseWhenUnfocused: store.screenSharePreviewPauseWhenUnfocused,
    screenShareAutoPictureInPicture: store.screenShareAutoPictureInPicture,
    screenShareTelemetryPosition: store.screenShareTelemetryPosition,
    screenShareTelemetryMode: store.screenShareTelemetryMode,
    screenAudioHandoff: store.screenAudioHandoff,
    customProfile: store.customProfile,
    customSounds: store.customSounds,
    soundboardShortcuts: store.soundboardShortcuts,
    soundboardViewMode: store.soundboardViewMode,
    keybindShortcuts: store.keybindShortcuts,
    chatMessageSoundEnabled: store.chatMessageSoundEnabled,
    chatMessageSoundMentionsOnly: store.chatMessageSoundMentionsOnly,
    hapticsEnabled: store.hapticsEnabled,
    accessibility: store.accessibility,
    updateBetaChannel: store.updateBetaChannel,
    minimizeToTrayOnClose: store.minimizeToTrayOnClose,
    askShutdownOnLastLeave: store.askShutdownOnLastLeave,
    warnHostedServerReach: store.warnHostedServerReach,
    appearOffline: store.appearOffline,
    brb: store.brb,
    customStatus: store.customStatus,
    customStatusActive: store.customStatusActive,
    shareGameActivity: store.shareGameActivity,
    suggestGameShare: store.suggestGameShare,
    voiceAttentionEnabled: store.voiceAttentionEnabled,
    chatSoundServerOverrides: store.chatSoundServerOverrides,
    serverSoundPackMode: store.serverSoundPackMode,
    serverSoundPackPinned: store.serverSoundPackPinned,
    serverSoundPackOfferMuted: store.serverSoundPackOfferMuted,
    chatSoundChannelOverrides: store.chatSoundChannelOverrides,
    onboardingCompleted: store.onboardingCompleted,
    autoEntryServerKeys: store.autoEntryServerKeys,
    autoConnectServers: store.autoConnectServers,
    overlayMode: store.overlayMode,
    overlayLayout: store.overlayLayout,
    overlayPosition: store.overlayPosition,
    overlayCardOpacity: store.overlayCardOpacity,
    overlayFocusActiveSpeaker: store.overlayFocusActiveSpeaker,
    overlayAutoOpenOnLeaveStage: store.overlayAutoOpenOnLeaveStage,
    overlayMinimalistMode: store.overlayMinimalistMode,
    overlayHideSelf: store.overlayHideSelf,
    overlayHideStagePreviews: store.overlayHideStagePreviews,
    overlayHideInactiveParticipants: store.overlayHideInactiveParticipants,
    overlayPreserveAspectRatio: store.overlayPreserveAspectRatio,
    overlayCardSize: store.overlayCardSize,
    overlayMinimalistCardSize: store.overlayMinimalistCardSize,
    overlaySavedBounds: store.overlaySavedBounds,
  };
}

/** A saved setting: `settings.updated` names the ones whose value changed. */
export type SettingsKey = keyof ReturnType<typeof savedSettings>;

/**
 * The settings that belong to the identity rather than to this device: logout
 * forgets them, and a guest keeps its own in memory only.
 */
const ACCOUNT_SETTINGS = [
  'autoEntryServerKeys', 'chatSoundServerOverrides', 'chatSoundChannelOverrides', 'botUserPreferences',
  'botLocalePreferences', 'botDownloadConfirmationExceptions', 'appearOffline', 'brb', 'customStatus',
  'customStatusActive', 'onboardingCompleted', 'serverSoundPackMode', 'serverSoundPackPinned', 'serverSoundPackOfferMuted',
] as const satisfies readonly SettingsKey[];

/** Payload of `settings.updated`. */
export interface SettingsUpdate {
  readonly keys: readonly SettingsKey[];
}

/**
 * Whether a `settings.updated` concerns any of these settings. An event
 * without keys did not come from the store and may concern any of them.
 */
export function settingsChanged(update: SettingsUpdate | undefined, ...keys: SettingsKey[]): boolean {
  return !update || keys.some(key => update.keys.includes(key));
}

/** `'soon'` groups the writes of a value still moving, such as a dragged slider. */
export type SaveTiming = 'now' | 'soon';

/** A saved master volume, 0–200%; anything unreadable is the neutral 100%. */
function restoreMasterVolume(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(200, Math.round(value))) : 100;
}

/** Each field serialized on its own, so the fields that changed can be told apart. */
function serializeFields<T extends object>(fields: T): Map<keyof T, string | undefined> {
  const serialized = new Map<keyof T, string | undefined>();
  for (const key in fields) serialized.set(key, JSON.stringify(fields[key]));
  return serialized;
}

/** The entries of `parsed` that are settings; any other key it holds is left out. */
function settingsIn<T extends object>(settings: T, parsed: Record<string, unknown>): Partial<Record<keyof T, unknown>> {
  const found: Partial<Record<keyof T, unknown>> = {};
  for (const key in settings) if (Object.hasOwn(parsed, key)) found[key] = parsed[key];
  return found;
}

/** The same text `JSON.stringify` gives for the object the fields came from. */
function joinFields(fields: ReadonlyMap<string, string | undefined>): string {
  const members: string[] = [];
  for (const [key, json] of fields) if (json !== undefined) members.push(`${JSON.stringify(key)}:${json}`);
  return `{${members.join(',')}}`;
}

/** What storage holds now; an unreadable storage holds nothing worth keeping. */
function storedSettings(): string | null {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

/** The stored settings, each serialized on its own; anything unreadable counts as none. */
function storedFields(): Map<string, string | undefined> {
  try {
    const parsed: unknown = JSON.parse(storedSettings() ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return new Map(Object.entries(parsed).map(([key, value]) => [key, JSON.stringify(value)]));
    }
  } catch { /* nothing readable is stored */ }
  return new Map();
}

function restoreBotLocalePreferences(value: unknown): Record<string, BotLocale> {
  if (value === undefined) return {};
  const entries = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : null;
  if (entries && entries.length <= MAX_BOT_PREFERENCE_SCOPES) {
    const locales = new Map<string, BotLocale>();
    for (const [key, raw] of entries) {
      const locale = normalizeBotLocale(raw);
      if (!key || key.length > 2048 || !locale) {
        console.warn('[Settings] Invalid bot language preferences; saved overrides were discarded.');
        return {};
      }
      locales.set(key, locale);
    }
    return Object.fromEntries(locales);
  }
  console.warn('[Settings] Invalid bot language preferences; saved overrides were discarded.');
  return {};
}

export class SettingsStore {
  public speechDetectionEnabled = false;
  public qualityPreset: QualityPresetType = DEFAULT_QUALITY_PRESET;
  /** Saved next to the preset; always the current one once read (see `restoreQualityPreset`). */
  public qualityPresetRevision = QUALITY_PRESET_REVISION;
  public screenEncodingMode: ScreenEncodingMode = 'hardware';
  public screenEncodingStrategy: ScreenEncodingStrategy = 'automatic';
  public preferredScreenCodec: ScreenCodec = 'h264';
  /** The H.264 profile screens are shared in (#858): better quality by default, everywhere; AV1 ignores it (#890). */
  public screenFormat: ScreenFormat = DEFAULT_SCREEN_FORMAT;
  /** Windows: the GPU priority of the screen capture; `default` keeps the capture library's own. */
  public screenCaptureGpuPriority: ScreenCaptureGpuPriority = 'default';
  public customProfile: QualityProfile = { ...DEFAULT_CUSTOM_PROFILE };
  public inputMode: 'voice_activity' | 'push_to_talk' = 'voice_activity'; // #186
  public pttKey: PttKeyBinding = { code: 'KeyV', display: 'V', keyType: 'keyboard', keyCode: 47 };
  public pttReleaseDelay: number = 200; // 0 - 2000 ms
  public pttSoundCue: boolean = true;
  public isMuted: boolean = false; // persistent user mic mute (#358)
  public isDeafened: boolean = false; // persistent user audio deafen (#358)
  public vadSensitivity: number = 25; // 0 - 100
  /** Gain applied to the microphone before it is sent, 0–200%. */
  public inputVolume: number = 100;
  /** Master level over everything the call plays (voices and screen audio), 0–200%. */
  public outputVolume: number = 100;
  /** The server rail and the channel list, folded away. */
  public navigationSidebarHidden: boolean = false;
  /** The member list, folded away. */
  public membersSidebarHidden: boolean = false;
  /** The notice that the Discord inside Monky is the official, unaffiliated discord.com was acknowledged. */
  public discordWebNoticeAccepted: boolean = false;
  /** The Discord button in the server rail; turned off, it is gone and the page is ended. */
  public discordWebEnabled: boolean = true;
  /** Discord keeps running while put away; off, putting it away ends the page, so it uses nothing. */
  public discordWebBackground: boolean = false;
  public selectedMicrophoneId: string = '';
  public selectedSpeakerId: string = '';
  public advancedAudioOutputs: boolean = false;
  public audioOutputDevices: AudioOutputDevices = { voice: null, screen: null, media: null };
  public selectedCameraId: string = '';
  /** The name each chosen device had, to find it again when the system gives it another ID. */
  public mediaDeviceLabels: Record<string, string> = {};
  public maxUploadKbps: number = 1000;
  public maxDownloadKbps: number = 2000;
  /**
   * Per-connection playback volume, keyed by `sessionId` (`userId:deviceId`).
   *
   * Until #363 this was keyed by `clientId`, i.e. per *person*. That meant
   * someone signed in from two machines had a single slider: turning down their
   * desktop also turned down their notebook. Volume addresses a connection, so
   * it follows the same rule as voice participants and WebRTC peers (#309).
   *
   * `deviceId` lives in this machine's localStorage, so the key is stable
   * across reconnects and restarts.
   */
  public userVolumes: Record<string, number> = {};
  public noiseSuppressionMode: NoiseSuppressionMode = 'rnnoise';
  public lastNoiseSuppressionMode: Exclude<NoiseSuppressionMode, 'off'> = 'rnnoise';
  public get noiseSuppressionEnabled(): boolean {
    return this.noiseSuppressionMode !== 'browser' && this.noiseSuppressionMode !== 'off';
  }
  public set noiseSuppressionEnabled(enabled: boolean) {
    this.noiseSuppressionMode = enabled ? 'rnnoise' : 'browser';
  }
  public soundboardFolderPath: string = '';
  public botDownloadConfirmationExceptions: string[] = [];
  public botUserPreferences: Record<string, BotFormValues> = {};
  public botLocalePreferences: Record<string, BotLocale> = {};
  public soundboardVolume: number = 80; // 0 - 100
  public soundboardMuted: boolean = false;
  public soundboardLimiterEnabled: boolean = false;
  public soundboardLoudnessLimit: number = 6;
  /** Folder the user picked for custom chat stickers (#356). */
  public stickersFolderPath: string = '';
  public screenAudioVolumes: Record<string, number> = {}; // per-connection screen audio volume (#75), keyed by sessionId (#363)
  public miniappVolumes: Record<string, number> = {}; // miniapp audio volume, keyed by the bot offering it; 100% is not stored
  public screenShareTelemetryEnabled: boolean = false;
  public screenShareReceiver: ScreenShareReceiver = 'native';
  public screenSharePreviewPauseWhenUnfocused: boolean = true;
  public screenShareAutoPictureInPicture: boolean = true;
  public screenShareTelemetryPosition: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' = 'top-right';
  public screenShareTelemetryMode: 'simple' | 'complete' = 'simple';
  /** What happens to the sound of a whole screen that stops while other shares stay on air. */
  public screenAudioHandoff: ScreenAudioHandoff = 'ask';
  public customSounds: Partial<Record<string, string>> = {}; // key → file path
  public soundboardShortcuts: Record<string, { accelerator: string; display: string }> = {};
  public soundboardViewMode: 'grid' | 'list' = 'grid'; // view mode in soundboard modal (#326)
  public keybindShortcuts: Record<string, { accelerator: string; display: string }> = {};
  public chatMessageSoundEnabled: boolean = true; // play a cue when a chat message arrives (#152)
  public chatMessageSoundMentionsOnly: boolean = false; // only play the cue when you are mentioned (#153)
  public hapticsEnabled: boolean = true; // controls reply to the touch on phones (utils/haptics)
  /** Interface size, motion, contrast and what screen readers are told (Accessibility tab). */
  public accessibility: AccessibilityPreferences = { ...DEFAULT_ACCESSIBILITY };
  public updateBetaChannel: boolean = false; // opt into receiving beta (pre-release) updates
  public minimizeToTrayOnClose: boolean = true; // minimize to tray when closing window (#256)
  // Ask whether to shut the local server down when its owner is the last one
  // leaving (#334). Turned off from the prompt itself or in Settings.
  public askShutdownOnLastLeave: boolean = true;
  // Before creating a server, warn that friends only reach it over a VPN, the
  // local network or forwarded ports (#877). Turned off from the warning or in Settings.
  public warnHostedServerReach: boolean = true;
  // Appear offline to other users on all servers (#561).
  public appearOffline: boolean = false;
  // "Volto já" status (user-brb). Never combined with appearOffline.
  public brb: boolean = false;
  // Custom status (custom-status): the saved definition outlives its use, so it can be picked again.
  public customStatus: CustomStatus | null = null;
  // Whether the saved custom status is the current choice. Never with brb or appearOffline.
  public customStatusActive: boolean = false;
  // Share the game being played with the channel (#675); users can turn it off.
  public shareGameActivity: boolean = true;
  // Suggest sharing the game being played while in a call (#763), as Discord
  // does. On by default: the detection it needs stays on this machine.
  public suggestGameShare: boolean = true;
  // Receive "Chamar a atenção" from people in the same voice channel. Per
  // device, and told to each server so the caller learns it is off.
  public voiceAttentionEnabled: boolean = true;
  // Per-server / per-channel overrides of the global chat-sound mode (#153).
  // A missing entry (or 'inherit') means "use the level above".
  public chatSoundServerOverrides: Record<string, ChatSoundMode> = {};
  // Whose sounds the app plays (server-sound-pack): Monky's own by default, or those of one chosen server.
  public serverSoundPackMode: ServerSoundPackMode = 'off';
  public serverSoundPackPinned: PinnedSoundPack | null = null;
  // Servers, by id, whose offer of their sounds the person asked never to see again.
  public serverSoundPackOfferMuted: string[] = [];
  public chatSoundChannelOverrides: Record<string, ChatSoundMode> = {};
  public onboardingCompleted: boolean = false;
  public autoEntryServerKeys: string[] = [];
  public autoConnectServers: boolean = true;

  // Sobreposição de Tela Flutuante (Overlay) (#169)
  public overlayMode: OverlayMode = 'cameras-only';
  public overlayLayout: OverlayLayout = 'grid';
  public overlayPosition: OverlayPosition = 'bottom-right';
  public overlayCardOpacity: number = 85; // 20 - 100%
  public overlayFocusActiveSpeaker: boolean = false;
  public overlayAutoOpenOnLeaveStage: boolean = false;
  public overlayMinimalistMode: boolean = false;
  public overlayHideSelf: boolean = false;
  public overlayHideStagePreviews = false;
  public overlayHideInactiveParticipants = false;
  public overlayPreserveAspectRatio: boolean = true;
  public overlayCardSize: OverlayConfig['cardSize'] | null = null;
  public overlayMinimalistCardSize: OverlayConfig['minimalistCardSize'] | null = null;
  public overlaySavedBounds: OverlayBounds | null = null;

  /** Each saved setting as last written or read: `save()` writes and announces only what differs. */
  private saved = new Map<SettingsKey, string | undefined>();
  private pendingSave: ReturnType<typeof setTimeout> | null = null;
  /** A guest's account settings, kept here instead of in storage; `null` outside guest mode. */
  private guestAccount: Map<SettingsKey, string | undefined> | null = null;

  constructor() {
    this.load(false);
  }

  /**
   * Enters or leaves guest mode: a guest starts with the account settings at
   * their defaults and never writes them; leaving reads the saved ones again.
   * Device preferences are shared by both.
   */
  public useGuestAccount(guest: boolean): void {
    this.flush();
    this.guestAccount = guest ? new Map() : null;
    this.resetAccountFields();
    this.load();
  }

  /** The text `load()` reads: what is stored, with a guest's account settings in place of the saved ones. */
  private settingsText(): string | null {
    if (!this.guestAccount) return localStorage.getItem(STORAGE_KEY);
    const fields = storedFields();
    for (const key of ACCOUNT_SETTINGS) fields.set(key, this.guestAccount.get(key));
    return joinFields(fields);
  }

  /** For a guest: its account settings stay in memory and storage keeps the ones saved here. */
  private keepStoredAccount(fields: ReadonlyMap<string, string | undefined>): Map<string, string | undefined> {
    const stored = storedFields();
    const written = new Map(fields);
    for (const key of ACCOUNT_SETTINGS) {
      this.guestAccount?.set(key, fields.get(key));
      written.set(key, stored.get(key));
    }
    return written;
  }

  /** Replaces the settings with those of a backup and reads them back; device-specific ones are already left out. */
  public restore(settings: Record<string, unknown>): void {
    const fields = new Map(Object.entries(settings).map(([key, value]) => [key, JSON.stringify(value)]));
    localStorage.setItem(STORAGE_KEY, joinFields(this.guestAccount ? this.keepStoredAccount(fields) : fields));
    this.load();
  }

  /** The settings as they are in use, for a backup. */
  public toBackup(): unknown {
    return JSON.parse(joinFields(serializeFields(savedSettings(this))));
  }

  public load(notify = true): void {
    this.cancelPendingSave();
    this.screenEncodingMode = 'hardware';
    this.screenEncodingStrategy = 'automatic';
    this.preferredScreenCodec = 'h264';
    this.screenFormat = DEFAULT_SCREEN_FORMAT;
    this.screenCaptureGpuPriority = 'default';
    this.screenShareReceiver = 'native';
    this.soundboardLimiterEnabled = false;
    this.soundboardLoudnessLimit = 6;
    this.botDownloadConfirmationExceptions = [];
    this.botUserPreferences = {};
    this.botLocalePreferences = {};
    this.autoEntryServerKeys = [];
    this.mediaDeviceLabels = {};
    this.overlayHideStagePreviews = false;
    this.overlayHideInactiveParticipants = false;
    this.accessibility = { ...DEFAULT_ACCESSIBILITY };
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = this.settingsText();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new TypeError('Saved settings must be an object');
        }
        // Only the settings are read back. The text may hold other keys, left by an
        // older version or brought by an imported backup, and those must not replace
        // the store's own state or methods, such as what `save()` compares against.
        Object.assign(this, settingsIn(savedSettings(this), parsed));
        this.qualityPreset = restoreQualityPreset(parsed.qualityPreset, parsed.qualityPresetRevision);
        this.qualityPresetRevision = QUALITY_PRESET_REVISION;
        this.screenEncodingMode = parsed.screenEncodingMode === 'software' ? 'software' : 'hardware';
        this.preferredScreenCodec = parsed.preferredScreenCodec === 'av1' ? 'av1' : 'h264';
        // v41.5.4 saved the web's choice as browserScreenFormat.
        const screenFormat = screenFormatSchema.safeParse(parsed.screenFormat ?? parsed.browserScreenFormat);
        this.screenFormat = screenFormat.success ? screenFormat.data : DEFAULT_SCREEN_FORMAT;
        const gpuPriority = screenCaptureGpuPrioritySchema.safeParse(parsed.screenCaptureGpuPriority);
        this.screenCaptureGpuPriority = gpuPriority.success ? gpuPriority.data : 'default';
        this.screenEncodingStrategy = parsed.screenEncodingStrategy === 'manual' ? 'manual'
          : parsed.screenEncodingStrategy === undefined
            && (parsed.screenEncodingMode === 'software' || parsed.preferredScreenCodec === 'h264'
              || parsed.preferredScreenCodec === 'av1') ? 'manual' : 'automatic';
        if (parsed.screenShareReceiver !== undefined && parsed.screenShareReceiver !== 'native'
          && parsed.screenShareReceiver !== 'chromium') {
          console.warn('[Settings] Invalid screen receiver preference; restoring the platform default.');
        }
        this.screenShareReceiver = parsed.screenShareReceiver === 'chromium' ? 'chromium' : 'native';
        this.autoEntryServerKeys = restoreAutoEntryServerKeys(parsed.autoEntryServerKeys);
        this.botLocalePreferences = restoreBotLocalePreferences(parsed.botLocalePreferences);
        if (!this.userVolumes || typeof this.userVolumes !== 'object') {
          this.userVolumes = {};
        }
        this.inputVolume = restoreMasterVolume(parsed.inputVolume);
        this.outputVolume = restoreMasterVolume(parsed.outputVolume);
        this.navigationSidebarHidden = parsed.navigationSidebarHidden === true;
        this.membersSidebarHidden = parsed.membersSidebarHidden === true;
        this.discordWebNoticeAccepted = parsed.discordWebNoticeAccepted === true;
        this.discordWebEnabled = parsed.discordWebEnabled !== false;
        this.discordWebBackground = parsed.discordWebBackground === true;
        this.noiseSuppressionMode = restoreNoiseSuppressionMode(parsed.noiseSuppressionMode, parsed.noiseSuppressionEnabled);
        this.speechDetectionEnabled = parsed.speechDetectionEnabled === true;
        this.lastNoiseSuppressionMode = isNoiseSuppressionMode(parsed.lastNoiseSuppressionMode) && parsed.lastNoiseSuppressionMode !== 'off'
          ? parsed.lastNoiseSuppressionMode : this.noiseSuppressionMode === 'off' ? 'rnnoise' : this.noiseSuppressionMode;
        this.advancedAudioOutputs = parsed.advancedAudioOutputs === true;
        this.audioOutputDevices = restoreAudioOutputDevices(parsed.audioOutputDevices);
        this.mediaDeviceLabels = restoreMediaDeviceLabels(parsed.mediaDeviceLabels);
        this.accessibility = restoreAccessibility(parsed.accessibility);
        if (typeof this.soundboardFolderPath !== 'string') {
          this.soundboardFolderPath = '';
        }
        if (!Array.isArray(this.botDownloadConfirmationExceptions) ||
            this.botDownloadConfirmationExceptions.length > MAX_BOT_PREFERENCE_SCOPES ||
            this.botDownloadConfirmationExceptions.some((key: unknown) => typeof key !== 'string' || !key || key.length > 2048)) {
          console.warn('[Settings] Invalid bot download confirmations; confirmation is required again.');
          this.botDownloadConfirmationExceptions = [];
        }
        if (!this.botUserPreferences || typeof this.botUserPreferences !== 'object' || Array.isArray(this.botUserPreferences) ||
            Object.keys(this.botUserPreferences).length > MAX_BOT_PREFERENCE_SCOPES ||
            Object.entries(this.botUserPreferences).some(([key, values]) => !key || key.length > 2048 ||
              !botSettingsValuesSchema.safeParse(values).success)) {
          console.warn('[Settings] Invalid individual bot preferences; saved overrides were discarded.');
          this.botUserPreferences = {};
        }
        if (typeof this.stickersFolderPath !== 'string') {
          this.stickersFolderPath = '';
        }
        if (typeof this.soundboardVolume !== 'number' || isNaN(this.soundboardVolume)) {
          this.soundboardVolume = 80;
        }
        if (typeof this.soundboardMuted !== 'boolean') {
          this.soundboardMuted = false;
        }
        if (parsed.soundboardLimiterEnabled !== undefined && typeof parsed.soundboardLimiterEnabled !== 'boolean') {
          console.warn('[Settings] Invalid soundboard limiter state; the limiter remains disabled.');
        }
        this.soundboardLimiterEnabled = parsed.soundboardLimiterEnabled === true;
        if (parsed.soundboardLoudnessLimit !== undefined &&
            (typeof parsed.soundboardLoudnessLimit !== 'number' || !Number.isInteger(parsed.soundboardLoudnessLimit)
              || parsed.soundboardLoudnessLimit < 1 || parsed.soundboardLoudnessLimit > 10)) {
          console.warn('[Settings] Invalid soundboard loudness limit; using level 6.');
          this.soundboardLoudnessLimit = 6;
        }
        if (!this.screenAudioVolumes || typeof this.screenAudioVolumes !== 'object') {
          this.screenAudioVolumes = {};
        }
        if (!this.miniappVolumes || typeof this.miniappVolumes !== 'object' || Array.isArray(this.miniappVolumes)) {
          this.miniappVolumes = {};
        }
        if (typeof this.screenShareTelemetryEnabled !== 'boolean') {
          this.screenShareTelemetryEnabled = false;
        }
        if (parsed.screenSharePreviewPauseWhenUnfocused !== undefined
          && typeof parsed.screenSharePreviewPauseWhenUnfocused !== 'boolean') {
          console.warn('[Settings] Invalid screen preview focus preference; enabling background pause.');
        }
        this.screenSharePreviewPauseWhenUnfocused = parsed.screenSharePreviewPauseWhenUnfocused !== false;
        if (parsed.screenShareAutoPictureInPicture !== undefined
          && typeof parsed.screenShareAutoPictureInPicture !== 'boolean') {
          console.warn('[SettingsStore] Invalid automatic Picture-in-Picture preference; using the default.');
        }
        this.screenShareAutoPictureInPicture = parsed.screenShareAutoPictureInPicture !== false;
        if (!['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(this.screenShareTelemetryPosition)) {
          this.screenShareTelemetryPosition = 'top-right';
        }
        if (!['simple', 'complete'].includes(this.screenShareTelemetryMode)) {
          this.screenShareTelemetryMode = 'simple';
        }
        if (!SCREEN_AUDIO_HANDOFFS.includes(this.screenAudioHandoff)) {
          this.screenAudioHandoff = 'ask';
        }
        if (!this.customProfile || typeof this.customProfile !== 'object' || !this.customProfile.audioBitrateKbps) {
          this.customProfile = { ...DEFAULT_CUSTOM_PROFILE };
        }
        this.limitCustomProfile();
        if (!this.customSounds || typeof this.customSounds !== 'object') {
          this.customSounds = {};
        }
        if (!this.soundboardShortcuts || typeof this.soundboardShortcuts !== 'object') {
          this.soundboardShortcuts = {};
        }
        if (!['grid', 'list'].includes(this.soundboardViewMode)) {
          this.soundboardViewMode = 'grid';
        }
        // Push-to-talk listens to the keyboard outside the app: desktop only (#858).
        if (!['voice_activity', 'push_to_talk'].includes(this.inputMode) || !platformSupports('globalShortcuts')) {
          this.inputMode = 'voice_activity';
        }
        if (!this.pttKey || typeof this.pttKey !== 'object' || !this.pttKey.code || !this.pttKey.display) {
          this.pttKey = { code: 'KeyV', display: 'V', keyType: 'keyboard', keyCode: 47 };
        }
        if (typeof this.pttReleaseDelay !== 'number' || isNaN(this.pttReleaseDelay)) {
          this.pttReleaseDelay = 200;
        } else {
          this.pttReleaseDelay = Math.max(0, Math.min(2000, this.pttReleaseDelay));
        }
        if (typeof this.pttSoundCue !== 'boolean') {
          this.pttSoundCue = true;
        }
        if (typeof this.isMuted !== 'boolean') {
          this.isMuted = false;
        }
        if (typeof this.isDeafened !== 'boolean') {
          this.isDeafened = false;
        }
        if (!this.keybindShortcuts || typeof this.keybindShortcuts !== 'object') {
          this.keybindShortcuts = {};
        }
        if (typeof this.chatMessageSoundEnabled !== 'boolean') {
          this.chatMessageSoundEnabled = true;
        }
        if (typeof this.chatMessageSoundMentionsOnly !== 'boolean') {
          this.chatMessageSoundMentionsOnly = false;
        }
        if (typeof this.hapticsEnabled !== 'boolean') {
          this.hapticsEnabled = true;
        }
        if (typeof this.updateBetaChannel !== 'boolean') {
          this.updateBetaChannel = false;
        }
        if (typeof this.minimizeToTrayOnClose !== 'boolean') {
          this.minimizeToTrayOnClose = true;
        }
        if (typeof this.askShutdownOnLastLeave !== 'boolean') {
          this.askShutdownOnLastLeave = true;
        }
        if (typeof this.warnHostedServerReach !== 'boolean') {
          this.warnHostedServerReach = true;
        }
        if (typeof this.appearOffline !== 'boolean') {
          this.appearOffline = false;
        }
        if (typeof this.brb !== 'boolean' || this.appearOffline) {
          this.brb = false;
        }
        const customStatus = customStatusSchema.safeParse(this.customStatus);
        this.customStatus = customStatus.success ? customStatus.data : null;
        if (typeof this.customStatusActive !== 'boolean' || !this.customStatus || this.appearOffline || this.brb) {
          this.customStatusActive = false;
        }
        if (typeof this.shareGameActivity !== 'boolean') {
          this.shareGameActivity = true;
        }
        if (typeof this.suggestGameShare !== 'boolean') {
          this.suggestGameShare = true;
        }
        if (typeof this.voiceAttentionEnabled !== 'boolean') {
          this.voiceAttentionEnabled = true;
        }
        this.serverSoundPackPinned = readPinnedSoundPack(parsed.serverSoundPackPinned);
        if (!SERVER_SOUND_PACK_MODES.includes(this.serverSoundPackMode) || !this.serverSoundPackPinned) this.serverSoundPackMode = 'off';
        this.serverSoundPackOfferMuted = readMutedSoundPackOffers(parsed.serverSoundPackOfferMuted);
        this.chatSoundServerOverrides = this.sanitizeModeMap(parsed.chatSoundServerOverrides);
        this.chatSoundChannelOverrides = this.sanitizeModeMap(this.chatSoundChannelOverrides);
        if (typeof this.onboardingCompleted !== 'boolean') {
          this.onboardingCompleted = false;
        }
        if (typeof this.autoConnectServers !== 'boolean') {
          this.autoConnectServers = true;
        }

        if (!['cameras-only', 'cameras-and-screens'].includes(this.overlayMode)) {
          this.overlayMode = 'cameras-only';
        }
        if (!['grid', 'vertical', 'horizontal'].includes(this.overlayLayout)) {
          this.overlayLayout = 'grid';
        }
        if (!['top-left', 'top-right', 'bottom-left', 'bottom-right', 'custom'].includes(this.overlayPosition)) {
          this.overlayPosition = 'bottom-right';
        }
        if (typeof this.overlayCardOpacity !== 'number' || isNaN(this.overlayCardOpacity)) {
          this.overlayCardOpacity = 85;
        } else {
          this.overlayCardOpacity = Math.max(20, Math.min(100, Math.round(this.overlayCardOpacity)));
        }
        if (typeof this.overlayFocusActiveSpeaker !== 'boolean') {
          this.overlayFocusActiveSpeaker = false;
        }
        if (typeof this.overlayAutoOpenOnLeaveStage !== 'boolean') {
          this.overlayAutoOpenOnLeaveStage = false;
        }
        if (typeof this.overlayMinimalistMode !== 'boolean') {
          this.overlayMinimalistMode = false;
        }
        if (typeof this.overlayHideSelf !== 'boolean') {
          this.overlayHideSelf = false;
        }
        if (typeof this.overlayHideStagePreviews !== 'boolean') this.overlayHideStagePreviews = false;
        if (typeof this.overlayHideInactiveParticipants !== 'boolean') this.overlayHideInactiveParticipants = false;
        if (typeof this.overlayPreserveAspectRatio !== 'boolean') this.overlayPreserveAspectRatio = true;
        for (const key of ['overlayCardSize', 'overlayMinimalistCardSize'] as const) {
          const size = this[key];
          if (size != null && (Array.isArray(size) || ![size.width, size.height]
            .every(value => Number.isFinite(value) && value >= 1 && value <= 16384))) {
            console.warn('[Settings] Ignoring invalid overlay card dimensions:', key);
            this[key] = null;
          }
        }
        if (
          this.overlaySavedBounds &&
          (typeof this.overlaySavedBounds.width !== 'number' || typeof this.overlaySavedBounds.height !== 'number')
        ) {
          this.overlaySavedBounds = null;
        }
      } else {
        this.chatSoundServerOverrides = {};
      }
    } catch (error) {
      this.botDownloadConfirmationExceptions = [];
      this.botUserPreferences = {};
      this.botLocalePreferences = {};
      this.autoEntryServerKeys = [];
      console.warn('[Settings] Could not load settings; bot downloads require confirmation:', error);
      return;
    }
    // What was read is what the next save compares against: reading writes nothing back.
    const { fields, keys } = this.diff();
    this.saved = fields;
    if (notify && keys.length) appEvents.emit('settings.updated', { keys } satisfies SettingsUpdate);
  }

  public getOverlayConfig(): OverlayConfig {
    return {
      mode: this.overlayMode,
      layout: this.overlayLayout,
      position: this.overlayPosition,
      cardOpacity: this.overlayCardOpacity / 100,
      focusActiveSpeaker: this.overlayFocusActiveSpeaker,
      autoOpenOnLeaveStage: this.overlayAutoOpenOnLeaveStage,
      minimalistMode: this.overlayMinimalistMode,
      hideSelf: this.overlayHideSelf,
      hideStagePreviews: this.overlayHideStagePreviews,
      hideInactiveParticipants: this.overlayHideInactiveParticipants,
      preserveAspectRatio: this.overlayPreserveAspectRatio,
      cardSize: this.overlayCardSize ?? undefined,
      minimalistCardSize: this.overlayMinimalistCardSize ?? undefined,
      bounds: this.overlaySavedBounds || undefined,
    };
  }

  public getAudioOutputDeviceId(category: AudioOutputCategory): string {
    return resolveAudioOutput(this, category);
  }

  public isServerAutoEntryEnabled(server: AutoEntryServerAddress): boolean {
    const key = autoEntryServerKey(server);
    return key !== null && this.autoEntryServerKeys.includes(key);
  }

  public setServerAutoEntry(server: AutoEntryServerAddress, enabled: boolean): void {
    const key = autoEntryServerKey(server);
    if (!key) throw new TypeError('Invalid automatic-entry server address');
    const next = enabled ? [key] : this.autoEntryServerKeys.filter(item => item !== key);
    this.saveAutoEntryServerKeys(next);
  }

  public setInputMode(mode: 'voice_activity' | 'push_to_talk'): void {
    if (this.inputMode === mode) return;
    const previous = this.inputMode;
    this.inputMode = mode;
    try {
      this.save();
    } catch (error) {
      this.inputMode = previous;
      throw error;
    }
  }

  public clearServerAutoEntry(): void {
    this.saveAutoEntryServerKeys([]);
  }

  /**
   * Logout: drops what belongs to the identity leaving this computer (servers,
   * bots, visibility, first-run guide) and keeps device preferences such as
   * audio, video, language and shortcuts.
   */
  public clearAccountData(): void {
    this.resetAccountFields();
    this.save();
  }

  private resetAccountFields(): void {
    // Typed by ACCOUNT_SETTINGS: a setting added to the list without a default here does not compile.
    const defaults: Pick<SettingsStore, (typeof ACCOUNT_SETTINGS)[number]> = {
      autoEntryServerKeys: [],
      chatSoundServerOverrides: {},
      chatSoundChannelOverrides: {},
      botUserPreferences: {},
      botLocalePreferences: {},
      botDownloadConfirmationExceptions: [],
      appearOffline: false,
      brb: false,
      customStatus: null,
      customStatusActive: false,
      onboardingCompleted: false,
      serverSoundPackMode: 'off',
      serverSoundPackPinned: null,
      serverSoundPackOfferMuted: [],
    };
    Object.assign(this, defaults);
  }

  public retainAutoEntryServers(servers: readonly AutoEntryServerAddress[]): void {
    const available = new Set(servers.map(autoEntryServerKey));
    const retained = restoreAutoEntryServerKeys(this.autoEntryServerKeys).filter(key => available.has(key));
    this.saveAutoEntryServerKeys(retained);
  }

  private saveAutoEntryServerKeys(keys: string[]): void {
    const previous = this.autoEntryServerKeys;
    if (keys.length === previous.length && keys.every((key, index) => key === previous[index])) return;
    this.autoEntryServerKeys = keys;
    try {
      this.save();
    } catch (error) {
      this.autoEntryServerKeys = previous;
      throw error;
    }
  }

  public setOverlayConfig(config: Partial<OverlayConfig>): void {
    if (config.mode) this.overlayMode = config.mode;
    if (config.layout) this.overlayLayout = config.layout;
    if (config.position) this.overlayPosition = config.position;
    if (typeof config.cardOpacity === 'number') {
      this.overlayCardOpacity = Math.max(20, Math.min(100, Math.round(config.cardOpacity * 100)));
    }
    if (typeof config.focusActiveSpeaker === 'boolean') {
      this.overlayFocusActiveSpeaker = config.focusActiveSpeaker;
    }
    if (typeof config.autoOpenOnLeaveStage === 'boolean') {
      this.overlayAutoOpenOnLeaveStage = config.autoOpenOnLeaveStage;
    }
    if (typeof config.minimalistMode === 'boolean') {
      this.overlayMinimalistMode = config.minimalistMode;
    }
    if (typeof config.hideSelf === 'boolean') {
      this.overlayHideSelf = config.hideSelf;
    }
    if (typeof config.hideStagePreviews === 'boolean') this.overlayHideStagePreviews = config.hideStagePreviews;
    if (typeof config.hideInactiveParticipants === 'boolean') this.overlayHideInactiveParticipants = config.hideInactiveParticipants;
    if (typeof config.preserveAspectRatio === 'boolean') {
      this.overlayPreserveAspectRatio = config.preserveAspectRatio;
    }
    if ('cardSize' in config) this.overlayCardSize = config.cardSize ? { ...config.cardSize } : null;
    if ('minimalistCardSize' in config) this.overlayMinimalistCardSize = config.minimalistCardSize ? { ...config.minimalistCardSize } : null;
    // Presence of the key (not truthiness) is what matters: resetting the size
    // sends `{ bounds: undefined }` on purpose, and that has to actually clear
    // the saved bounds so the "reset size" control knows it is back to default
    // (#543).
    if ('bounds' in config) {
      this.overlaySavedBounds = config.bounds ?? null;
    }
    this.save();
    appEvents.emit('overlay_settings.updated', this.getOverlayConfig());
  }

  /**
   * Reads a volume for one connection, falling back to the value saved by
   * builds before #363 (which keyed these maps by `clientId`) so upgrading
   * doesn't silently reset everyone's sliders to 100%. The legacy entry stops
   * being consulted for a device as soon as its slider is touched.
   */
  private readVolume(map: Record<string, number>, sessionId: string, legacyClientId?: string): number {
    const raw = map[sessionId] ?? (legacyClientId ? map[legacyClientId] : undefined);
    return typeof raw === 'number' && !isNaN(raw) ? Math.max(0, Math.min(200, raw)) : 100;
  }

  public getUserVolume(sessionId: string, legacyClientId?: string): number {
    if (!sessionId) return 100;
    return this.readVolume(this.userVolumes, sessionId, legacyClientId);
  }

  public setSidebarHidden(sidebar: 'navigation' | 'members', hidden: boolean): void {
    if (sidebar === 'navigation') this.navigationSidebarHidden = hidden;
    else this.membersSidebarHidden = hidden;
    this.persist('now');
  }

  public acceptDiscordWebNotice(): void {
    this.discordWebNoticeAccepted = true;
    this.persist('now');
  }

  /** Applies at once; a slider still moving passes `'soon'` and saves when released. */
  public setInputVolume(volume: number, timing: SaveTiming = 'now'): void {
    this.inputVolume = restoreMasterVolume(volume);
    this.persist(timing);
    appEvents.emit('master_volume.changed', { direction: 'input', volume: this.inputVolume });
  }

  /** Applies at once; a slider still moving passes `'soon'` and saves when released. */
  public setOutputVolume(volume: number, timing: SaveTiming = 'now'): void {
    this.outputVolume = restoreMasterVolume(volume);
    this.persist(timing);
    appEvents.emit('master_volume.changed', { direction: 'output', volume: this.outputVolume });
  }

  /** Applies at once; a slider still moving passes `'soon'` and saves when released. */
  public setUserVolume(sessionId: string, volume: number, timing: SaveTiming = 'now'): void {
    if (!sessionId) return;
    const clamped = Math.max(0, Math.min(200, Math.round(volume)));
    this.userVolumes[sessionId] = clamped;
    this.persist(timing);
    appEvents.emit('user_volume.changed', { sessionId, volume: clamped });
  }

  public getScreenAudioVolume(sessionId: string, legacyClientId?: string): number {
    if (!sessionId) return 100;
    return this.readVolume(this.screenAudioVolumes, sessionId, legacyClientId);
  }

  /** Applies at once; a slider still moving passes `'soon'` and saves when released. */
  public setScreenAudioVolume(sessionId: string, volume: number, timing: SaveTiming = 'now'): void {
    if (!sessionId) return;
    const clamped = Math.max(0, Math.min(200, Math.round(volume)));
    this.screenAudioVolumes[sessionId] = clamped;
    this.persist(timing);
    appEvents.emit('screen_audio_volume.changed', { sessionId, volume: clamped });
  }

  /** Like a sharer's screen audio, every miniapp from the same bot shares one volume. */
  public getMiniappVolume(botId: string): number {
    if (!botId) return 100;
    return this.readVolume(this.miniappVolumes, botId);
  }

  /** Applies at once to every tile of the bot; a slider still moving passes `'soon'` and saves when released. */
  public setMiniappVolume(botId: string, volume: number, timing: SaveTiming = 'now'): void {
    if (!botId) return;
    const clamped = Math.max(0, Math.min(200, Math.round(volume)));
    const entries = Object.entries(this.miniappVolumes).filter(([id]) => id !== botId);
    if (clamped !== 100) entries.push([botId, clamped]);
    this.miniappVolumes = Object.fromEntries(entries.slice(-MAX_BOT_PREFERENCE_SCOPES));
    this.persist(timing);
    appEvents.emit('miniapp_volume.changed', { botId, volume: clamped });
  }

  /** Keep only valid { id: ChatSoundMode } entries, dropping 'inherit'/garbage (#153). */
  private sanitizeModeMap(map: unknown): Record<string, ChatSoundMode> {
    const result: Record<string, ChatSoundMode> = {};
    if (map && typeof map === 'object') {
      for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
        if (typeof value === 'string' && CHAT_SOUND_MODES.includes(value as ChatSoundMode) && value !== 'inherit') {
          result[key] = value as ChatSoundMode;
        }
      }
    }
    return result;
  }

  /** The global (GERAL) chat-sound mode, derived from the app-wide toggles (#153). */
  public getGlobalChatSoundMode(): ResolvedChatSoundMode {
    if (!this.chatMessageSoundEnabled) return 'none';
    return this.chatMessageSoundMentionsOnly ? 'mentions' : 'all';
  }

  public getServerChatSoundOverride(serverId: string | undefined): ChatSoundMode {
    if (!serverId) return 'inherit';
    return this.chatSoundServerOverrides[serverId] ?? 'inherit';
  }

  public setServerChatSoundOverride(serverId: string, mode: ChatSoundMode): void {
    if (!serverId) return;
    const previous = this.chatSoundServerOverrides;
    const next = { ...previous };
    if (mode === 'inherit') delete next[serverId];
    else next[serverId] = mode;
    this.chatSoundServerOverrides = next;
    try {
      this.save();
    } catch (error) {
      this.chatSoundServerOverrides = previous;
      throw error;
    }
  }

  public getChannelChatSoundOverride(channelId: string | undefined): ChatSoundMode {
    if (!channelId) return 'inherit';
    return this.chatSoundChannelOverrides[channelId] ?? 'inherit';
  }

  public setChannelChatSoundOverride(channelId: string, mode: ChatSoundMode): void {
    if (!channelId) return;
    if (mode === 'inherit') delete this.chatSoundChannelOverrides[channelId];
    else this.chatSoundChannelOverrides[channelId] = mode;
    this.save();
  }

  /**
   * Resolve the effective chat-sound mode for a message, applying the 3-level
   * precedence channel → server → global (#153).
   */
  public getEffectiveChatSoundMode(
    serverId: string | undefined,
    channelId: string | undefined
  ): ResolvedChatSoundMode {
    const channelMode = this.getChannelChatSoundOverride(channelId);
    if (channelMode !== 'inherit') return channelMode;
    const serverMode = this.getServerChatSoundOverride(serverId);
    if (serverMode !== 'inherit') return serverMode;
    return this.getGlobalChatSoundMode();
  }

  public suppressBotDownloadConfirmation(key: string): void {
    this.saveBotPreferences(key, this.getBotUserSettings(key), false);
  }

  public getBotUserSettings(key: string): BotFormValues {
    return Object.hasOwn(this.botUserPreferences, key) ? structuredClone(this.botUserPreferences[key]) : {};
  }

  public getBotLocalePreference(key: string): BotLocale | 'auto' {
    return Object.hasOwn(this.botLocalePreferences, key) ? this.botLocalePreferences[key] : 'auto';
  }

  public saveBotPreferences(key: string, values: BotFormValues, confirmFileName?: boolean, locale?: BotLocale | 'auto'): void {
    if (!key || key.length > 2048 || (confirmFileName !== undefined && typeof confirmFileName !== 'boolean')) {
      throw new Error('Invalid individual bot preference scope.');
    }
    const parsed = botSettingsValuesSchema.safeParse(values);
    if (!parsed.success) throw new Error('Invalid individual bot preferences.');
    const previousLocale = this.getBotLocalePreference(key);
    const nextLocale = locale === undefined ? previousLocale : locale === 'auto' ? 'auto' : normalizeBotLocale(locale);
    if (!nextLocale) throw new Error('Invalid individual bot language preference.');
    const previousPreferences = this.botUserPreferences;
    const previousConfirmations = this.botDownloadConfirmationExceptions;
    const previousLocales = this.botLocalePreferences;
    const customChanged = previousLocale !== nextLocale || JSON.stringify(this.getBotUserSettings(key)) !== JSON.stringify(parsed.data);
    const entries = Object.entries(previousPreferences).filter(([scope]) => scope !== key);
    if (Object.keys(parsed.data).length) entries.push([key, structuredClone(parsed.data)]);
    this.botUserPreferences = Object.fromEntries(entries.slice(-MAX_BOT_PREFERENCE_SCOPES));
    if (confirmFileName !== undefined) {
      const confirmations = previousConfirmations.filter((scope) => scope !== key);
      if (!confirmFileName) confirmations.push(key);
      this.botDownloadConfirmationExceptions = confirmations.slice(-MAX_BOT_PREFERENCE_SCOPES);
    }
    if (locale !== undefined) {
      const locales = Object.entries(previousLocales).filter(([scope]) => scope !== key);
      if (nextLocale !== 'auto') locales.push([key, nextLocale]);
      this.botLocalePreferences = Object.fromEntries(locales.slice(-MAX_BOT_PREFERENCE_SCOPES));
    }
    try {
      this.save();
    } catch (error) {
      this.botUserPreferences = previousPreferences;
      this.botDownloadConfirmationExceptions = previousConfirmations;
      this.botLocalePreferences = previousLocales;
      throw new Error('Could not save individual bot preferences.', { cause: error });
    }
    appEvents.emit('bot.preferences_updated', { scope: key, customChanged });
  }

  public resetBotDownloadConfirmations(): void {
    const previous = this.botDownloadConfirmationExceptions;
    this.botDownloadConfirmationExceptions = [];
    try {
      this.save();
    } catch (error) {
      this.botDownloadConfirmationExceptions = previous;
      throw new Error('Could not restore bot download confirmations.', { cause: error });
    }
  }

  public getScreenShareReceiver(): ScreenShareReceiver {
    // Without the native runtime (the web version, #858) Chromium is the only receiver.
    return platformSupports('nativeScreenAudio') ? this.screenShareReceiver : 'chromium';
  }

  public setScreenShareReceiver(receiver: ScreenShareReceiver): void {
    if (receiver !== 'native' && receiver !== 'chromium') {
      throw new TypeError('The selected screen receiver is unavailable on this platform.');
    }
    const previous = this.screenShareReceiver;
    this.screenShareReceiver = receiver;
    try { this.save(); }
    catch (error) { this.screenShareReceiver = previous; throw error; }
  }

  public setScreenFormat(format: ScreenFormat): void {
    this.screenFormat = screenFormatSchema.parse(format);
    this.save();
  }

  public setScreenCaptureGpuPriority(priority: ScreenCaptureGpuPriority): void {
    this.screenCaptureGpuPriority = screenCaptureGpuPrioritySchema.parse(priority);
    this.save();
  }

  private limitCustomProfile(): void {
    const normalized = normalizeCustomQualityProfile(this.customProfile);
    if (JSON.stringify(normalized) !== JSON.stringify(this.customProfile)) {
      console.warn('[SettingsStore] Custom quality values adjusted to supported limits.');
      this.customProfile = normalized;
    }
  }

  /** Changes some Accessibility settings and saves them; values out of range fall back to their defaults. */
  public setAccessibility(change: Partial<AccessibilityPreferences>): void {
    this.accessibility = restoreAccessibility({ ...this.accessibility, ...change });
    this.save();
  }

  /**
   * Writes the settings and announces, in `settings.updated`, the ones whose value
   * changed since they were last written or read; nothing changed, nothing is
   * announced. Also writes whatever `saveSoon()` left waiting.
   */
  public save(): void {
    this.cancelPendingSave();
    let keys: SettingsKey[];
    try {
      this.limitCustomProfile();
      const changed = this.diff();
      keys = changed.keys;
      const json = joinFields(this.guestAccount ? this.keepStoredAccount(changed.fields) : changed.fields);
      // Only a different text is written: an unchanged save costs no write,
      // while what storage holds from older versions is still rewritten.
      if (storedSettings() !== json) localStorage.setItem(STORAGE_KEY, json);
      this.saved = changed.fields;
    } catch (error) {
      console.error('[SettingsStore] Could not save settings:', error);
      throw error;
    }
    if (keys.length) appEvents.emit('settings.updated', { keys } satisfies SettingsUpdate);
  }

  /**
   * Saves after a short pause, for a value still moving: a dragged slider changes
   * the same setting dozens of times a second, and only where it stops needs
   * writing and announcing. `save()`, leaving the page and quitting the app
   * write it sooner.
   */
  public saveSoon(): void {
    this.cancelPendingSave();
    this.pendingSave = setTimeout(() => {
      this.pendingSave = null;
      this.flushSave();
    }, SAVE_DELAY_MS);
  }

  /** Writes a save `saveSoon()` left waiting, if any. */
  public flush(): void {
    if (this.pendingSave !== null) this.flushSave();
  }

  private flushSave(): void {
    // A failure is already logged by save(); the values stay in memory and the next save writes them.
    try { this.save(); } catch { /* reported by save() */ }
  }

  private cancelPendingSave(): void {
    if (this.pendingSave === null) return;
    clearTimeout(this.pendingSave);
    this.pendingSave = null;
  }

  private persist(timing: SaveTiming): void {
    if (timing === 'soon') this.saveSoon();
    else this.save();
  }

  /** The saved settings as they are now, and the ones that differ from what was last written or read. */
  private diff(): { fields: Map<SettingsKey, string | undefined>; keys: SettingsKey[] } {
    const fields = serializeFields(savedSettings(this));
    return { fields, keys: [...fields.keys()].filter(key => fields.get(key) !== this.saved.get(key)) };
  }
}

export const settingsStore = new SettingsStore();

// Register only after singleton construction; initial hydration must not notify
// consumers that can still be initializing their imports.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    if (event.storageArea !== localStorage) return;
    settingsStore.load();
  });
  // A grouped save still waiting is written before the page goes away, and as
  // soon as the app starts quitting, before its window is torn down.
  window.addEventListener('pagehide', () => settingsStore.flush());
  window.api?.onAppBeforeQuit?.(() => settingsStore.flush());
}
