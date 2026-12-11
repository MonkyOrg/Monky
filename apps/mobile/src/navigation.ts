import type { NativeStackScreenProps } from '@react-navigation/native-stack';

export type RootStackParams = {
  Welcome: undefined;
  ImportIdentity: undefined;
  Nickname: undefined;
  Home: undefined;
  AddServer: { address?: string } | undefined;
  Server: { key: string };
  /** `messageId` opens the channel on that message, loading the history around it when needed. */
  Chat: { key: string; channelId: string; messageId?: string };
  Search: { key: string; channelId?: string };
  Forum: { key: string; channelId: string };
  Profile: undefined;
  Accessibility: undefined;
  VoiceSettings: undefined;
  Members: { key: string };
  Call: undefined;
  Screen: { publisher: string; shareId: string };
  Friends: undefined;
  Dm: { peer: string };
  Settings: undefined;
};

export type ScreenProps<Name extends keyof RootStackParams> = NativeStackScreenProps<RootStackParams, Name>;
