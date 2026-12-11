import type { NativeStackScreenProps } from '@react-navigation/native-stack';

export type RootStackParams = {
  Welcome: undefined;
  ImportIdentity: undefined;
  Nickname: undefined;
  Home: undefined;
  AddServer: { address?: string } | undefined;
  Server: { key: string };
  Chat: { key: string; channelId: string };
  Members: { key: string };
  Call: undefined;
  Screen: { publisher: string; shareId: string };
  Friends: undefined;
  Dm: { peer: string };
  Settings: undefined;
};

export type ScreenProps<Name extends keyof RootStackParams> = NativeStackScreenProps<RootStackParams, Name>;
