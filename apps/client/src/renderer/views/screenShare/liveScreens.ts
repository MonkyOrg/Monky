import { videoService } from '../../core/VideoService';
import { voiceStore } from '../../stores/voiceStore';
import type { LiveScreens } from './captureRules';

/** The local shares as the audio rules read them. */
export function liveScreens(): LiveScreens {
  return {
    shareIds: voiceStore.screenShareIds,
    audioShareIds: voiceStore.screenAudioShareIds,
    capture: shareId => videoService.getNativeScreenCapture(shareId),
  };
}
