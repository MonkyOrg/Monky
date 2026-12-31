import { t } from '../../i18n';
import { releaseTrack } from '../../platform/media';
import { applyCameraEffects } from '../cameraEffects';
import { phoneQualityProfile, type NamedQuality } from './phoneQuality';

/**
 * Opens the phone's camera with the person's effects already on it: what they hid is never filmed as it is.
 * `ensureWanted` throws when something newer made this camera unnecessary while it was opening.
 */
export async function openCamera(facing: 'user' | 'environment', quality: NamedQuality, ensureWanted: () => void): Promise<MediaStreamTrack> {
  const { cameraWidth, cameraHeight, cameraFps } = phoneQualityProfile(quality);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: facing, width: { ideal: cameraWidth }, height: { ideal: cameraHeight }, frameRate: { ideal: cameraFps } },
  });
  const track = stream.getVideoTracks()[0];
  if (!track) throw new Error(t('call.cameraUnavailable'));
  try {
    ensureWanted();
    await applyCameraEffects(track);
    ensureWanted();
  } catch (error) {
    releaseTrack(track);
    throw error;
  }
  return track;
}
