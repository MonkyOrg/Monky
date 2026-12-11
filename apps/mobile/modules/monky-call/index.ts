import { requireNativeModule } from 'expo';

/** Where the call sounds now. */
export type CallRoute = 'speaker' | 'earpiece' | 'headset';

interface MonkyCallNative {
  /** Call audio on, and on Android the ongoing notification: `channel` names its notification channel. */
  start(channel: string, title: string, text: string): void;
  update(channel: string, title: string, text: string): void;
  stop(): void;
  setSpeaker(on: boolean): void;
  route(): CallRoute;
}

export default requireNativeModule<MonkyCallNative>('MonkyCall');