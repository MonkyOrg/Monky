import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { ChannelType, NativePoll } from '@monky/shared';
import type { ServerSettingsTab } from '@monky/client-core';

export type RootStackParams = {
  Welcome: undefined;
  ImportIdentity: undefined;
  RestoreIdentity: undefined;
  Nickname: undefined;
  /** `key` shows that server's channels, as after adding it. */
  Home: { key?: string } | undefined;
  AddServer: { address?: string } | undefined;
  /** `messageId` opens the channel on that message, loading the history around it when needed. */
  Chat: { key: string; channelId: string; messageId?: string };
  Search: { key: string; channelId?: string };
  Forum: { key: string; channelId: string };
  Profile: undefined;
  Accessibility: undefined;
  VoiceSettings: undefined;
  /** What replaces the background of the person's camera. */
  CameraEffects: undefined;
  /** The desktop's "Notificações e Sons": chat notifications, server sound packs and the person's own sounds. */
  Notifications: undefined;
  /** The phone's soundboard; `key` is the server it was opened from, whose recent sounds and rules apply out of a call. */
  Soundboard: { key?: string };
  RecentSounds: { key: string };
  Members: { key: string };
  Bots: { key: string };
  /** `scope` opens on one part of the bot's settings. */
  BotSettings: { key: string; botId: string; scope?: 'storage' };
  /** The server's events and live actions, opening on `tab`. */
  Community: { key: string; tab?: 'events' | 'live' };
  Event: { key: string; eventId: string };
  /** Without `eventId`, a new event. */
  EventForm: { key: string; eventId?: string };
  LiveItem: { key: string; kind: 'action' | 'poll' | 'form'; id: string };
  FormResults: { key: string; formId: string };
  LiveFormCreate: { key: string; channelId: string };
  /** With `edit`, that open poll is changed; `liveAction` is a poll created from the live actions, which stays one. */
  PollForm: { key: string; channelId: string; edit?: NativePoll; liveAction?: boolean };
  /** Creating (no `id`) or editing a channel or a category; a new channel may start in a category or with a type. */
  ChannelForm: { key: string; kind: 'channel' | 'category'; id?: string; categoryId?: string | null; type?: ChannelType };
  Invite: { key: string };
  /** Without `tab`, the list of the settings pages. */
  ServerSettings: { key: string; tab?: ServerSettingsTab };
  /** Without `roleId`, a new role. */
  RoleEdit: { key: string; roleId?: string };
  IdentityBans: { key: string };
  ServerAudit: { key: string };
  ServerMonitor: { key: string };
  Call: undefined;
  Screen: { publisher: string; shareId: string };
  Friends: undefined;
  Dm: { peer: string };
  Settings: undefined;
  Language: undefined;
  /** How the app connects to the saved servers. */
  Servers: undefined;
  /** The person's key, its backup and leaving it. */
  Identity: undefined;
  /** How the camera and the screen are sent and watched. */
  Quality: undefined;
  Stickers: undefined;
  Logs: undefined;
  About: undefined;
  /** The devices signed in with this identity. */
  Devices: undefined;
  /** What miniapps stored on this phone, of every server and bot. */
  BotData: undefined;
  /** Without `version`, what the installed version brought. */
  WhatsNew: { version?: string } | undefined;
};

export type ScreenProps<Name extends keyof RootStackParams> = NativeStackScreenProps<RootStackParams, Name>;
