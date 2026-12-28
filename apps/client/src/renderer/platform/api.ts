import type {
  BotDeviceStorageDecision, BotDeviceStorageDocumentState, BotDeviceStorageEntry, BotDeviceStorageRequest,
  BotDeviceStorageResponse, BotDeviceStorageScope, DmApi, IpcInvoker as Invoke, IpcSubscriber as Subscribe,
  NativeScreenCaptureKind, NativeScreenPresentation, NativeScreenPresentationSample, NativeScreenVideoProfile,
  SoundboardSoundEntry, StickerEntry,
} from '@monky/shared';
export type { LinkPreviewData, OverlayBounds, OverlayConfig, OverlayMode, OverlayLayout, OverlayPosition, OverlayParticipantState, OverlaySyncState } from '@monky/shared';

/**
 * - `origin`: each document has an origin of its own, and only that origin receives the bridge.
 * - `opaque`: documents share a site, so each frame runs sandboxed in an opaque origin.
 * `loaderLoads` counts the frame loads before the miniapp's own (a page that receives it).
 */
export interface BotScreenDocumentHost {
  isolation: 'origin' | 'opaque';
  loaderLoads: 0 | 1;
}

export interface BotStorageApi {
  documentState: (url: string) => Promise<BotDeviceStorageDocumentState>;
  documentRequest: (url: string, request: BotDeviceStorageRequest) => Promise<BotDeviceStorageResponse>;
  list: () => Promise<BotDeviceStorageEntry[]>;
  get: (scope: BotDeviceStorageScope) => Promise<BotDeviceStorageEntry>;
  setDecision: (scope: BotDeviceStorageScope, decision: BotDeviceStorageDecision) => Promise<BotDeviceStorageEntry>;
  setQuota: (scope: BotDeviceStorageScope, maxBytes: number) => Promise<BotDeviceStorageEntry>;
  /** Deletes what the bot stored and keeps the preference. */
  clear: (scopeId: string) => Promise<void>;
  /** Deletes what the bot stored and the preferences of that server, account and bot. */
  forget: (scopeId: string) => Promise<void>;
  onChanged: Subscribe<'bot-storage:changed'>;
}

/** A capture the browser's own dialog handed over; `sourceId` names it in the screen commands. */
/** The downloads the app saved and their progress (DOWNLOADS_IPC); on the web, the page keeps the list itself. */
export interface DownloadsApi {
  list: Invoke<'downloads:list'>;
  cancel: Invoke<'downloads:cancel'>;
  open: Invoke<'downloads:open'>;
  show: Invoke<'downloads:show'>;
  remove: Invoke<'downloads:remove'>;
  clear: Invoke<'downloads:clear'>;
  onChanged: Subscribe<'downloads:changed'>;
}

export interface BrowserDisplayCapture {
  sourceId: string;
  /** What the browser says was chosen (a tab title, a window, a screen). */
  label: string;
  captureKind: NativeScreenCaptureKind;
  /** The browser also gave its sound, which the person may decline in the dialog. */
  audio: boolean;
}

/**
 * What the platform running the app can do (#858). What is false is never
 * a button that fails: `featureAvailability` shows it locked, offering the
 * desktop app. The desktop has everything, the web version only what a
 * browser tab can do.
 */
export interface PlatformCapabilities {
  automation: boolean;
  /** Window frame drawn by the app (minimize, maximize, close). */
  windowControls: boolean;
  /** A screen share popped out into its own always-on-top window. */
  screenPictureInPicture: boolean;
  /**
   * That window comes from the browser's Document Picture-in-Picture API
   * (Chrome and Edge), which opens only on a click: never automatically.
   */
  documentPictureInPicture: boolean;
  /** That window also opens on its own, when Monky goes to the background with a screen on stage. */
  automaticPictureInPicture: boolean;
  hostServer: boolean;
  lanDiscovery: boolean;
  overlay: boolean;
  /** Push-to-talk and shortcuts that work with the app in the background. */
  globalShortcuts: boolean;
  tray: boolean;
  autoStart: boolean;
  autoUpdate: boolean;
  gamePresence: boolean;
  /** Native screen and system audio capture, with its own source picker. */
  nativeScreenAudio: boolean;
  /** Sharing this computer's screen in a call. */
  screenShare: boolean;
  /**
   * What to share is chosen in the browser's own dialog (getDisplayMedia), which
   * opens only on a click; the app cannot list the windows and screens itself.
   */
  browserScreenPicker: boolean;
  /** The app chooses the screen encoder (hardware or software, H.264 or AV1); a browser encodes on its own. */
  screenEncoderChoice: boolean;
  /** Bots that run tools on this computer. */
  localExecution: boolean;
  /** Bot screens and the storage they keep on this device. */
  botScreens: boolean;
  /** Personal top-level browsing, in a disposable desktop session. */
  miniappBrowser: boolean;
  /** The official Discord web app, drawn inside Monky's rail and main area. */
  discordWeb: boolean;
  /** The app's own interface size (Accessibility); a browser tab has its own zoom instead. */
  interfaceZoom: boolean;
  /** Friends and direct messages. */
  directMessages: boolean;
  /** Soundboard sounds and stickers. */
  mediaFolders: boolean;
  /**
   * Media comes from a folder the user picks. Without it (browsers lacking the
   * File System Access API), "choose folder" adds files to the browser's storage.
   */
  mediaFolderPicker: boolean;
  /** Several files saved one by one into a chosen folder; otherwise they come together in a ZIP. */
  folderDownloads: boolean;
  /** A finished download is opened, or shown in its folder, from the list of downloads; a browser keeps its own. */
  openDownloads: boolean;
  /** Bots may save a sound into the soundboard folder (downloads from any https address). */
  botSoundDownloads: boolean;
  /**
   * The identity survives anything short of deleting it in the app. In a
   * browser, clearing the site's data also deletes it, so a copy is urged.
   */
  durableIdentity: boolean;
  /**
   * Servers reached over plain `ws://` on another machine. A page served over
   * HTTPS may only open `wss://` or this machine (mixed content).
   */
  plainRemoteServers: boolean;
}

/**
 * What the app page may ask of its platform. On the desktop it is the preload,
 * where a member typed `Invoke<channel>` or `Subscribe<event>` is exactly that
 * channel of the contract in @monky/shared (`IpcInvokeChannels`/`IpcEvents`);
 * on the web, `platform/web/webPlatform.ts`.
 */
export interface PlatformApi {
  getAutomationSnapshot: Invoke<'automation:snapshot'>;
  mutateAutomation: Invoke<'automation:mutate'>;
  automationReady: Invoke<'automation:ready'>;
  replyAutomation: Invoke<'automation:reply'>;
  onAutomationRequest: Subscribe<'automation:request'>;
  onAutomationCancel: Subscribe<'automation:cancel'>;
  onAutomationChanged: Subscribe<'automation:changed'>;
  capabilities: PlatformCapabilities;
  /** Returns the URL of a document only the miniapp's own frame may load. */
  createBotScreenDocument: Invoke<'bot-screen-document:create'>;
  removeBotScreenDocument: Invoke<'bot-screen-document:remove'>;
  openMiniappBrowser: Invoke<'miniapp-browser:open'>;
  miniappBrowserCommand: Invoke<'miniapp-browser:owner'>;
  captureMiniappBrowser: Invoke<'miniapp-browser:capture'>;
  onMiniappBrowserClosed: Subscribe<'miniapp-browser:closed'>;
  openDiscordWeb: Invoke<'discord-web:open'>;
  discordWebCommand: Invoke<'discord-web:command'>;
  /** Hands files the person dropped on Discord's page to it, as if dropped there; only files from the disk go. */
  discordWebDrop: (drop: { x: number; y: number; files: readonly File[] }) => Promise<void>;
  onDiscordWebClosed: Subscribe<'discord-web:closed'>;
  onDiscordWebFrame: Subscribe<'discord-web:frame'>;
  onDiscordWebCursor: Subscribe<'discord-web:cursor'>;
  onDiscordWebFullscreen: Subscribe<'discord-web:fullscreen'>;
  /** How the documents of `createBotScreenDocument` are isolated and loaded. */
  botScreenDocuments: BotScreenDocumentHost;
  botStorage: BotStorageApi;
  nativeScreenCommand: Invoke<'native-screen:invoke'>;
  nativeScreenReply: Invoke<'native-screen:reply'>;
  onNativeScreenEvent: Subscribe<'native-screen:event'>;
  attachNativeScreenPresentation: (input: NativeScreenPresentation) => Promise<void>;
  attachNativeScreenPreview: (input: NativeScreenPresentation) => Promise<void>;
  stopNativeScreenPresentation: (presentationId: string) => Promise<void>;
  sampleNativeScreenPresentation: (presentationId: string) => Promise<NativeScreenPresentationSample | null>;
  onNativeScreenPresentationError: (callback: (value: { presentationId: string | null; message: string }) => void) => () => void;
  takeServerInvite: Invoke<'server-invite:take'>;
  onServerInviteAvailable: Subscribe<'server-invite:available'>;
  getDevelopmentQaConfig: Invoke<'development-qa:config'>;
  reportDevelopmentQaState: Invoke<'development-qa:report'>;
  startLanDiscovery: Invoke<'lan:start'>;
  stopLanDiscovery: Invoke<'lan:stop'>;
  onLanDiscoveryFound: Subscribe<'lan:found'>;
  onLanDiscoveryLost: Subscribe<'lan:lost'>;
  setLanguage: Invoke<'app:set-language'>;
  /** Whether this computer has a usable identity, none yet, or one that could not be opened. */
  getIdentityStatus: Invoke<'identity:status'>;
  /** Creates an identity when there is no readable one; an unreadable file is set aside, never deleted. */
  createIdentity: Invoke<'identity:create'>;
  createGuestIdentity: Invoke<'identity:guest'>;
  getIdentity: Invoke<'identity:get'>;
  getClientId: Invoke<'identity:get-client-id'>;
  signChallenge: Invoke<'identity:sign-challenge'>;
  exportIdentity: Invoke<'identity:export'>;
  /** Reads an identity file with its password, without importing it: whose it is and what it carries. */
  inspectIdentity: Invoke<'identity:inspect'>;
  /** Imports an identity file; one of another account than the one in use is refused (sign out first). */
  importIdentity: Invoke<'identity:import'>;
  /** Deletes the identity, friends and DMs from this computer, then relaunches Monky. */
  logOut: Invoke<'identity:logout'>;
  dm: DmApi;
  saveBackupFile: Invoke<'backup:save-file'>;
  openBackupFile: Invoke<'backup:open-file'>;
  decryptBackup: Invoke<'backup:decrypt'>;
  hostServerStart: Invoke<'server-host:start'>;
  hostServerStop: Invoke<'server-host:stop'>;
  hostServerStatus: Invoke<'server-host:status'>;
  hostServerLogs: Invoke<'server-host:logs'>;
  hostServerClearLogs: Invoke<'server-host:clear-logs'>;
  hostServerStats: Invoke<'server-host:stats'>;
  hostServerDeleteData: Invoke<'server-host:delete-data'>;
  hostServerAutoTlsStatus: Invoke<'server-host:auto-tls-status'>;
  hostServerAutoTlsEnable: Invoke<'server-host:auto-tls-enable'>;
  hostServerAutoTlsDisable: Invoke<'server-host:auto-tls-disable'>;
  onHostServerLog: Subscribe<'server-host:log'>;
  onHostServerStatusChanged: Subscribe<'server-host:status-changed'>;
  onHostServerAutoTlsProblem: Subscribe<'server-host:auto-tls-problem'>;
  getDesktopSources: Invoke<'screen-share:get-sources'>;
  getDesktopSourcePreviews: Invoke<'screen-share:get-previews'>;
  cancelDesktopSourcePreviews: Invoke<'screen-share:cancel-previews'>;
  prepareScreenShareWindow: Invoke<'screen-share:prepare-window'>;
  ensureScreenPermission: Invoke<'screen-share:ensure-permission'>;
  /**
   * Opens the browser's own dialog to choose what to share (`browserScreenPicker`), asking for at
   * most `video`; resolves null when the person closed it without choosing.
   */
  captureDisplay: (request: { audio: boolean; video: NativeScreenVideoProfile }) => Promise<BrowserDisplayCapture | null>;
  /** The share of `sourceId` ended: a browser capture stops; a desktop source needs nothing. */
  releaseScreenCapture: (sourceId: string) => void;
  selectImageDialog: Invoke<'dialog:select-image'>;
  selectImagesDialog: Invoke<'dialog:select-images'>;
  selectSoundFile: Invoke<'dialog:select-sound-file'>;
  selectSoundboardFolder: Invoke<'dialog:select-soundboard-folder'>;
  getDefaultSoundboardFolder: Invoke<'soundboard:default-folder'>;
  /** How a soundboard or sticker folder is shown to the user. */
  describeMediaFolder: (folder: string) => string;
  /** The preload adds whether a direct user action asked for it (D4). */
  listSoundboardSounds: (folderPath: string) => Promise<SoundboardSoundEntry[]>;
  readSoundboardSound: Invoke<'soundboard:read-sound'>;
  readSoundboardEdit: Invoke<'soundboard:edit-read'>;
  openSoundboardEditor: Invoke<'soundboard:open-editor'>;
  overwriteSoundboardAudio: Invoke<'soundboard:overwrite-audio'>;
  renameSoundboardFile: Invoke<'soundboard:rename-file'>;
  deleteSoundboardFile: Invoke<'soundboard:delete-file'>;
  saveSoundboardEdit: Invoke<'soundboard:save-edited-copy'>;
  soundDownloadAvailability: Invoke<'soundboard:download-availability'>;
  confirmSoundboardFolder: Invoke<'soundboard:confirm-download-folder'>;
  authorizeSoundDownload: Invoke<'soundboard:authorize-download'>;
  downloadSound: Invoke<'soundboard:download-sound'>;
  cancelSoundDownload: Invoke<'soundboard:cancel-download'>;
  onSoundDownloadProgress: Subscribe<'soundboard:download-progress'>;
  loadAudioPreview: Invoke<'audio-preview:load'>;
  cancelAudioPreview: Invoke<'audio-preview:cancel'>;
  getLocalExecutionState: Invoke<'local-execution:get-state'>;
  setLocalExecutionPermission: Invoke<'local-execution:set-permission'>;
  removeLocalTool: Invoke<'local-execution:remove-tool'>;
  clearLocalExecutionCache: Invoke<'local-execution:clear-cache'>;
  cancelLocalExecutionTask: Invoke<'local-execution:cancel-task'>;
  onLocalExecutionChanged: Subscribe<'local-execution:changed'>;
  prepareLocalExecution: Invoke<'local-execution:prepare'>;
  startLocalExecutionTask: Invoke<'local-execution:start-task'>;
  readLocalExecutionFrames: Invoke<'local-execution:read-frames'>;
  acknowledgeLocalExecutionFrames: Invoke<'local-execution:acknowledge-frames'>;
  cancelLocalExecutionRequest: Invoke<'local-execution:cancel-request'>;
  setLocalExecutionPaused: Invoke<'local-execution:set-paused'>;
  setLocalExecutionConnection: Invoke<'local-execution:set-connection'>;
  onLocalExecutionTaskFailed: Subscribe<'local-execution:task-failed'>;
  selectStickersFolder: Invoke<'dialog:select-stickers-folder'>;
  /** Where stickers go when no folder was chosen, or null when the user must pick one. */
  getDefaultStickersFolder: () => Promise<string | null>;
  /** The preload adds whether a direct user action asked for it (D4). */
  listStickers: (folderPath: string) => Promise<StickerEntry[]>;
  readSticker: Invoke<'stickers:read'>;
  saveSticker: Invoke<'stickers:save'>;
  registerSoundboardShortcuts: Invoke<'soundboard:register-shortcuts'>;
  onSoundboardShortcutTriggered: Subscribe<'soundboard:shortcut-triggered'>;
  registerActionShortcuts: Invoke<'shortcuts:register-actions'>;
  setShortcutCapture: Invoke<'shortcuts:set-capture'>;
  onActionShortcutTriggered: Subscribe<'shortcut:action-triggered'>;
  setPttConfig: Invoke<'ptt:set-config'>;
  startPttCapture: Invoke<'ptt:start-capture'>;
  stopPttCapture: Invoke<'ptt:stop-capture'>;
  onPttStateChanged: Subscribe<'ptt:state-changed'>;
  onPttCaptured: Subscribe<'ptt:captured'>;
  minimize: Invoke<'window:minimize'>;
  openScreenPictureInPicture: Invoke<'screen-pip:open'>;
  returnFromScreenPictureInPicture: Invoke<'screen-pip:return'>;
  onWindowInactive: Subscribe<'window:inactive'>;
  onWindowActive: Subscribe<'window:active'>;
  maximize: Invoke<'window:maximize'>;
  toggleMaximize: Invoke<'window:toggle-maximize'>;
  setWindowInServer: Invoke<'window:set-in-server'>;
  setWindowZoom: Invoke<'window:set-zoom'>;
  fitHomeWindowToContent: Invoke<'window:fit-home-content'>;
  close: Invoke<'window:close'>;
  getAppVersion: Invoke<'app:get-version'>;
  getScreenReaderActive: Invoke<'app:screen-reader-active'>;
  onScreenReaderChanged: Subscribe<'app:screen-reader-changed'>;
  /** Reveals the window and tells the crash recovery that the renderer started. */
  signalRendererReady: () => void;
  reportFatalBootstrap: Invoke<'crash-recovery:bootstrap-failed'>;
  checkForUpdates: Invoke<'updater:check'>;
  downloadUpdate: Invoke<'updater:download'>;
  cancelUpdate: Invoke<'updater:cancel'>;
  checkUpdateCompatibility: Invoke<'updater:preflight'>;
  installUpdate: Invoke<'updater:install'>;
  setUpdateChannel: Invoke<'updater:set-channel'>;
  getUpdateOutcome: Invoke<'updater:outcome'>;
  getReleaseNotes: Invoke<'updater:release-notes'>;
  getReleaseHistory: Invoke<'updater:release-history'>;
  listPreviousVersions: Invoke<'updater:previous-versions'>;
  selectUpdateVersion: Invoke<'updater:select-version'>;
  onUpdateProgress: Subscribe<'updater:progress'>;
  onUpdateDownloaded: Subscribe<'updater:downloaded'>;
  onUpdateError: Subscribe<'updater:error'>;
  openExternal: Invoke<'app:open-external'>;
  editorCommand: Invoke<'editor:command'>;
  fetchLinkPreview: Invoke<'link-preview:fetch'>;
  downloadFile: Invoke<'app:download-file'>;
  downloadFiles: Invoke<'app:download-files'>;
  downloads: DownloadsApi;
  saveRecentSound: Invoke<'app:save-recent-sound'>;
  saveCsvFile: Invoke<'app:save-csv-file'>;
  saveEventCalendar: Invoke<'community:save-event-calendar'>;
  saveHostingSkill: Invoke<'onboarding:save-hosting-skill'>;
  probeServer: Invoke<'net:probe-server'>;
  updateTrayVoiceStatus: Invoke<'tray:update-voice-status'>;
  // Encerramento gracioso: sair das chamadas antes do processo morrer (#458)
  onAppBeforeQuit: Subscribe<'app:before-quit'>;
  notifyLeaveComplete: Invoke<'app:leave-complete'>;
  onTrayToggleMute: Subscribe<'tray:toggle-mute'>;
  onTrayToggleDeafen: Subscribe<'tray:toggle-deafen'>;
  onTrayLeaveCall: Subscribe<'tray:leave-call'>;
  getAutoStart: Invoke<'app:get-auto-start'>;
  setAutoStart: Invoke<'app:set-auto-start'>;
  setMinimizeToTray: Invoke<'app:set-minimize-to-tray'>;
  // Presença de jogo (#675)
  setGamePresenceEnabled: Invoke<'game-presence:set-enabled'>;
  getCurrentGameActivity: Invoke<'game-presence:get-current'>;
  listCustomGames: Invoke<'game-presence:list-custom'>;
  listGameCandidates: Invoke<'game-presence:list-candidates'>;
  addCustomGame: Invoke<'game-presence:add-custom'>;
  removeCustomGame: Invoke<'game-presence:remove-custom'>;
  findGameWindows: Invoke<'game-share:find-windows'>;
  followGameWindow: Invoke<'game-share:follow-window'>;
  /** Seconds since the last keyboard or mouse input in the whole system, for the AFK channel. */
  getSystemIdleSeconds: Invoke<'system:get-idle-seconds'>;
  onGamePresenceChanged: Subscribe<'game-presence:changed'>;
  // Sobreposição de Tela (Overlay) (#169)
  openOverlay: Invoke<'overlay:open'>;
  closeOverlay: Invoke<'overlay:close'>;
  isOverlayOpen: Invoke<'overlay:is-open'>;
  getOverlayConfig: Invoke<'overlay:get-config'>;
  setOverlayConfig: Invoke<'overlay:set-config'>;
  saveOverlayBounds: Invoke<'overlay:save-bounds'>;
  resetOverlayBounds: Invoke<'overlay:reset-bounds'>;
  layoutOverlayCards: Invoke<'overlay:layout-cards'>;
  sendOverlaySignal: Invoke<'overlay:send-signal'>;
  sendOverlaySyncState: Invoke<'overlay:send-sync-state'>;
  onOverlayStateChanged: Subscribe<'overlay:state-changed'>;
  onOverlayConfigUpdated: Subscribe<'overlay:config-updated'>;
  onOverlaySignalReceived: Subscribe<'overlay:signal-received'>;
  onOverlaySyncStateReceived: Subscribe<'overlay:sync-state-received'>;
  onOverlayCloseRequested: Subscribe<'overlay:close-requested'>;
  onOverlayHoverChanged: Subscribe<'overlay:hover-changed'>;
  onOverlayResizeStateChanged: Subscribe<'overlay:resize-state-changed'>;

  // Client Logging (#444)
  writeClientLog: Invoke<'client-log:write'>;
  getClientLogConfig: Invoke<'client-log:get-config'>;
  setClientLogConfig: Invoke<'client-log:set-config'>;
  exportClientLogs: Invoke<'client-log:export'>;
  bundleClientLogs: Invoke<'client-log:bundle'>;
  getClientLogSize: Invoke<'client-log:get-size'>;
  clearClientLogs: Invoke<'client-log:clear'>;
  platform: string;
}
