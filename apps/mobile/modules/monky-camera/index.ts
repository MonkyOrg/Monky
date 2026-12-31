import { NativeModule, requireNativeModule } from 'expo';
import type { CameraEffectErrorCode, CameraEffectSettings } from '@monky/client-core';

/** The name react-native-webrtc knows these effects by: `track._setVideoEffects([CAMERA_EFFECTS])`. */
export const CAMERA_EFFECTS = 'monkyCameraEffects';

type MonkyCameraEvents = {
  /** The effect cannot go on: the camera sends black until other choices arrive or it is turned off. */
  onFailure: (failure: { code: CameraEffectErrorCode }) => void;
};

declare class MonkyCameraNative extends NativeModule<MonkyCameraEvents> {
  /**
   * What the effects draw from the next frame on; every open camera follows it. `image` is the background picture's
   * file. Rejects with a `CameraEffectErrorCode` in `code`, changing nothing, when the needed picture cannot be read.
   */
  setEffects(settings: CameraEffectSettings, image: string | null): Promise<void>;
}

export default requireNativeModule<MonkyCameraNative>('MonkyCamera');
