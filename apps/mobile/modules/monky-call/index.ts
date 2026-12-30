import { NativeModule, requireNativeModule } from 'expo';

/** What a call can sound on: the phone's own speaker and earpiece, or a headset. */
export type CallDeviceKind = 'speaker' | 'earpiece' | 'wired' | 'usb' | 'bluetooth' | 'hearingAid' | 'car';

export interface CallDevice {
  id: string;
  kind: CallDeviceKind;
  /** The headset's own name (Bluetooth, USB); the phone's speaker and earpiece are named by the app. */
  name: string;
  /** It hears with its own microphone; the speaker and the earpiece use the phone's. */
  microphone: boolean;
}

/** The devices the call can use, the one it uses now, and the one the person picked (null: automatic). */
export interface CallAudio {
  devices: CallDevice[];
  current: string | null;
  chosen: string | null;
}

type MonkyCallEvents = {
  /** The device really changed (Android 12 switches it after the request), or a headset came or went. */
  onRouteChange: (audio: CallAudio) => void;
};

declare class MonkyCallNative extends NativeModule<MonkyCallEvents> {
  /** Call audio on, and on Android the ongoing notification: `channel` names its notification channel. */
  start(channel: string, title: string, text: string): void;
  update(channel: string, title: string, text: string): void;
  /** On Android the call's service also holds the camera while it is on: it keeps filming with the phone locked. */
  setCamera(on: boolean): void;
  stop(): void;
  audio(): CallAudio;
  /** Plays and hears the call on that device; null goes back to the automatic choice. */
  selectDevice(id: string | null): void;
}

export default requireNativeModule<MonkyCallNative>('MonkyCall');
