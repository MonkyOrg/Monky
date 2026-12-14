import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { ChannelType } from '@monky/shared';
import type { ServerSettingsTab } from '@monky/client-core';

export type RootStackParams = {
  Welcome: undefined;
  ImportIdentity: undefined;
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
  /** The desktop's "Notificações e Sons": chat notifications, server sound packs and the person's own sounds. */
  Notifications: undefined;
  /** The phone's soundboard; `key` is the server it was opened from, whose recent sounds and rules apply out of a call. */
  Soundboard: { key?: string };
  RecentSounds: { key: string };
  Members: { key: string };
  Bots: { key: string };
  BotSettings: { key: string; botId: string };
  /** The server's events and live actions, opening on `tab`. */
  Community: { key: string; tab?: 'events' | 'live' };
  Event: { key: string; eventId: string };
  /** Without `eventId`, a new event. */
  EventForm: { key: string; eventId?: string };
  LiveItem: { key: string; kind: 'action' | 'poll' | 'form'; id: string };
  FormResults: { key: string; formId: string };
  LiveFormCreate: { key: string; channelId: string };
  /** Creating (no `id`) or editing a channel or a category; a new channel may start in a category or with a type. */
  ChannelForm: { key: string; kind: 'channel' | 'category'; id?: string; categoryId?: string | null; type?: ChannelType };
  Invite: { key: string };
  /** Without `tab`, the list of the settings pages. The server's bots are managed from the computer for now. */
  ServerSettings: { key: string; tab?: Exclude<ServerSettingsTab, 'bots'> };
  /** Without `roleId`, a new role. */
  RoleEdit: { key: string; roleId?: string };
  IdentityBans: { key: string };
  ServerAudit: { key: string };
  Call: undefined;
  Screen: { publisher: string; shareId: string };
  Friends: undefined;
  Dm: { peer: string };
  Settings: undefined;
};

export type ScreenProps<Name extends keyof RootStackParams> = NativeStackScreenProps<RootStackParams, Name>;
