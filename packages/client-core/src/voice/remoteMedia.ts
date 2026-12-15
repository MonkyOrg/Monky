export type RemoteMediaKind = 'mic' | 'camera';

/** The receiver of a remote microphone, read for its voice activity. */
export interface AudioLevelReceiver {
  readonly track: Pick<MediaStreamTrack, 'readyState'>;
  getStats(): Promise<RTCStatsReport>;
}

export interface RemoteTrack {
  readonly peerSessionId: string;
  readonly kind: RemoteMediaKind;
  readonly track: MediaStreamTrack;
  /** Receiver of a microphone, read for its voice activity while no playback graph exists. */
  readonly receiver?: () => AudioLevelReceiver | null | undefined;
}

/**
 * Where the transports hand every remote microphone and camera, whichever of
 * them carried it (R-VOICE-5). Each app plays and shows them its own way: the
 * desktop through its audio graph and stage, the phone through the system's
 * call audio and native video views.
 */
export interface RemoteMediaTarget {
  trackArrived(remote: RemoteTrack): void;
  trackUnmuted(peerSessionId: string, kind: RemoteMediaKind, track: MediaStreamTrack): void;
  trackEnded(peerSessionId: string, kind: RemoteMediaKind, track: MediaStreamTrack): void;
  /** The P2P link to this peer closed: whatever it carried is gone. */
  linkLost(peerSessionId: string): void;
}
