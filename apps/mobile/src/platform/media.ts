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

/** Passes a captured video through the native processors registered with those names; none gives the camera back as it is. */
export function setVideoEffects(track: MediaStreamTrack, names: string[]): void {
  const apply: unknown = Reflect.get(track, '_setVideoEffects');
  if (typeof apply !== 'function') throw new Error('This track cannot have video effects');
  apply.call(track, names);
}

/**
 * The video codecs this phone's WebRTC lists for `direction`, as `H264 42e01f` or `VP8`: they come from the
 * device's encoders and decoders and decide which screens it can share and watch, so the logs carry them.
 */
export function videoCodecs(direction: 'receive' | 'send'): string[] {
  const capabilities = direction === 'receive' ? RTCRtpReceiver.getCapabilities('video') : RTCRtpSender.getCapabilities('video');
  return (capabilities?.codecs ?? []).filter(codec => !/\/(rtx|red|ulpfec|flexfec)/i.test(codec.mimeType)).map(codec => {
    const profile = /profile-level-id=([0-9a-f]{6})/i.exec(codec.sdpFmtpLine ?? '')?.[1];
    return `${codec.mimeType.replace(/^video\//i, '')}${profile ? ` ${profile}` : ''}`;
  });
}
