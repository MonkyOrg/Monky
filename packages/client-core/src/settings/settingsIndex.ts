import type { CoreTextKey } from '../i18n/text';

/** A page of the settings on a phone screen, in the app and in the web version alike. */
export type SettingsPageId = 'profile' | 'voice' | 'notifications' | 'soundboard' | 'stickers' | 'quality'
  | 'accessibility' | 'language' | 'servers' | 'identity' | 'devices' | 'logs' | 'about'
  | 'keybinds' | 'localTools' | 'automation' | 'discord';

export interface SettingsPage {
  id: SettingsPageId;
  /** Material Symbols name. */
  icon: string;
  label: CoreTextKey;
}

export interface SettingsPageGroup {
  label: CoreTextKey;
  /** Shown under the group. */
  hint?: CoreTextKey;
  pages: readonly SettingsPage[];
}

/**
 * The index of the settings on a phone screen. The app and the web version draw this same list, so
 * they always offer the same pages in the same order; the profile has its own card above it.
 */
export const SETTINGS_INDEX: readonly SettingsPageGroup[] = [
  {
    label: 'settings.groupApp',
    pages: [
      { id: 'voice', icon: 'mic', label: 'settings.tabVoiceVideo' },
      { id: 'notifications', icon: 'notifications', label: 'settings.tabNotifications' },
      { id: 'soundboard', icon: 'music_note', label: 'settings.tabSoundboard' },
      { id: 'stickers', icon: 'mood', label: 'settings.tabStickers' },
      { id: 'quality', icon: 'speed', label: 'settings.tabQuality' },
    ],
  },
  {
    label: 'settings.groupGeneral',
    pages: [
      { id: 'accessibility', icon: 'accessibility_new', label: 'settings.tabAccessibility' },
      { id: 'language', icon: 'language', label: 'settings.languageSection' },
      { id: 'servers', icon: 'dns', label: 'settings.pageServers' },
    ],
  },
  {
    label: 'settings.groupAccount',
    pages: [
      { id: 'identity', icon: 'fingerprint', label: 'identity.sectionTitle' },
      { id: 'devices', icon: 'devices', label: 'identity.sessionsTitle' },
    ],
  },
  {
    label: 'settings.groupHelp',
    pages: [
      { id: 'logs', icon: 'description', label: 'settings.tabLogs' },
      { id: 'about', icon: 'info', label: 'settings.tabAbout' },
    ],
  },
  {
    label: 'settings.groupDesktop',
    hint: 'settings.groupDesktopHint',
    pages: [
      { id: 'keybinds', icon: 'keyboard', label: 'settings.tabKeybinds' },
      { id: 'localTools', icon: 'build', label: 'settings.tabLocalTools' },
      { id: 'automation', icon: 'smart_toy', label: 'automation.title' },
      { id: 'discord', icon: 'sports_esports', label: 'settings.tabDiscord' },
    ],
  },
];
