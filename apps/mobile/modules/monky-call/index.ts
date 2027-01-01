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

/** Whether this phone floats a video over other apps: not at all, or turned off for Monky in Android's settings. */
export type FloatingSupport = 'ready' | 'unsupported' | 'blocked';

/** The watched screen that may float: its stream URL, its size and the window's microphone button. */
export interface FloatingVideo {
  stream: string;
  width: number;
  height: number;
  /** Float it on its own when the person leaves Monky. */
  automatic: boolean;
  muted: boolean;
  /** What the button does, for the screen reader. */
  microphone: string;
}

type MonkyCallEvents = {
  /** The device really changed (Android 12 switches it after the request), or a headset came or went. */
  onRouteChange: (audio: CallAudio) => void;
  /** Android only: the microphone button of the floating window. */
  onFloatingMicrophone: () => void;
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
  floatingSupport(): FloatingSupport;
  /** Android only: the screen that may float over other apps; null stops that and closes a window already floating. */
  setFloatingScreen(screen: FloatingVideo | null): Promise<void>;
  /** Android only: floats it now; false when the system refused. */
  floatScreen(): Promise<boolean>;
}

export default requireNativeModule<MonkyCallNative>('MonkyCall');
