import type { ParticipantManager, RemoteMediaKind, RemoteMediaTarget, RemoteTrack, RemoteVadMonitor } from '@monky/client-core';
import { setTrackVolume } from './volumes';

/**
 * Where the call's remote media goes on the phone. WebRTC plays every remote
 * microphone through the call audio on its own, so this only decides which
 * ones may sound: none while deafened, never our own other device (#309).
 * Cameras become the participant's stream, which the call screen shows.
 */
export class MobileRemoteMedia implements RemoteMediaTarget {
  private readonly microphones = new Map<string, MediaStreamTrack>();
  private readonly cameras = new Map<string, MediaStreamTrack>();
  private deafened = false;

  constructor(
    private readonly participants: () => ParticipantManager,
    private readonly vad: RemoteVadMonitor,
    private readonly isOwnOtherDevice: (peerSessionId: string) => boolean,
    /** How loud a person plays, 1 as they came. */
    private readonly gain: (peerSessionId: string) => number,
  ) {}

  public trackArrived({ peerSessionId, kind, track, receiver }: RemoteTrack): void {
    if (kind === 'mic') {
      if (this.microphones.get(peerSessionId) === track) return;
      this.microphones.set(peerSessionId, track);
      track.enabled = this.audible(peerSessionId);
      setTrackVolume(track, this.gain(peerSessionId));
      if (receiver) this.vad.setupRemoteReceiverVad(peerSessionId, receiver);
      return;
    }
    if (this.cameras.get(peerSessionId) === track) return;
    this.cameras.set(peerSessionId, track);
    this.participants().setRemoteStream(peerSessionId, new MediaStream([track]));
  }

  public trackUnmuted(peerSessionId: string, kind: RemoteMediaKind, track: MediaStreamTrack): void {
    this.trackArrived({ peerSessionId, kind, track });
  }

  public trackEnded(peerSessionId: string, kind: RemoteMediaKind, track: MediaStreamTrack): void {
    const tracks = kind === 'mic' ? this.microphones : this.cameras;
    if (tracks.get(peerSessionId) !== track) return;
    tracks.delete(peerSessionId);
    if (kind === 'mic') {
      this.vad.cleanupRemoteVad(peerSessionId);
      this.participants().setSpeaking(peerSessionId, false);
    } else {
      this.participants().setRemoteStream(peerSessionId, new MediaStream());
    }
  }

  public linkLost(peerSessionId: string): void {
    this.peerGone(peerSessionId);
  }

  /** The person left the call, or their link is gone: nothing of theirs remains. */
  public peerGone(peerSessionId: string): void {
    const microphone = this.microphones.get(peerSessionId);
    if (microphone) this.trackEnded(peerSessionId, 'mic', microphone);
    const camera = this.cameras.get(peerSessionId);
    if (camera) this.trackEnded(peerSessionId, 'camera', camera);
  }

  public setDeafened(deafened: boolean): void {
    this.deafened = deafened;
    for (const [peerSessionId, track] of this.microphones) track.enabled = this.audible(peerSessionId);
  }

  /** A volume changed: everyone plays at theirs. */
  public applyVolumes(): void {
    for (const [peerSessionId, track] of this.microphones) setTrackVolume(track, this.gain(peerSessionId));
  }

  public closeAll(): void {
    for (const peerSessionId of new Set([...this.microphones.keys(), ...this.cameras.keys()])) this.peerGone(peerSessionId);
    this.vad.cleanupAll();
  }

  private audible(peerSessionId: string): boolean {
    return !this.deafened && !this.isOwnOtherDevice(peerSessionId);
  }
}
