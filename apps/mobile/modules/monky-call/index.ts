import { NativeModule, requireNativeModule } from 'expo';

/** Where the call sounds now. */
export type CallRoute = 'speaker' | 'earpiece' | 'headset';

/** Where the call sounds, and whether there is anywhere else for it to sound (the earpiece or a headset). */
export interface CallRouteChange {
  route: CallRoute;
  canLeaveSpeaker: boolean;
}

type MonkyCallEvents = {
  /** The output really changed (Android 12 switches it after the request) or a headset came or went. */
  onRouteChange: (change: CallRouteChange) => void;
};

declare class MonkyCallNative extends NativeModule<MonkyCallEvents> {
  /** Call audio on, and on Android the ongoing notification: `channel` names its notification channel. */
  start(channel: string, title: string, text: string): void;
  update(channel: string, title: string, text: string): void;
  stop(): void;
  setSpeaker(on: boolean): void;
  route(): CallRoute;
  /** A phone without an earpiece (a tablet, the emulator) and without a headset can only use the speaker. */
  canLeaveSpeaker(): boolean;
}

export default requireNativeModule<MonkyCallNative>('MonkyCall');
