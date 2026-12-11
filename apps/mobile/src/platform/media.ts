/**
 * Lets go of a track this phone captured, for good. react-native-webrtc's `stop()` only pauses the capture:
 * its native track, source and capture thread, and for the screen Android's capture service with its
 * notification, are freed by `release()`, which it adds to the tracks it captures. Call it once no
 * connection sends the track any more.
 */
export function releaseTrack(track: MediaStreamTrack): void {
  track.stop();
  const release: unknown = Reflect.get(track, 'release');
  if (typeof release === 'function') release.call(track);
}
