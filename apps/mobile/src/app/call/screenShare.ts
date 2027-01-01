import { Dimensions, PixelRatio, Platform } from 'react-native';
import {
  MessageType, nativeScreenRpcMethodSchema, nativeScreenSignalAckSchema, nativeScreenSignalSchema, type NativeScreenCall,
  type NativeScreenSignalPayload, type NativeScreenSource, type VoiceStateUpdatePayload,
} from '@monky/shared';
import {
  WebScreenPublisher, browserScreenFormats, browserSourceProfile, screenCallConfig, type CoreLogger,
} from '@monky/client-core';
import { t } from '../../i18n';
import { releaseTrack, videoCodecs } from '../../platform/media';
import type { MobileSession } from '../monky';
import { preferences } from '../preferences';
import { playCue } from '../sounds';
import { phoneQualityProfile } from './phoneQuality';

/**
 * What the phone shares: the quality picked in Settings, its long side at that profile's width, at the 30 FPS
 * Android captures the screen at. The screen goes out in the compatible format, H.264 Constrained Baseline,
 * which every receiver decodes and the phones' hardware encoders produce.
 */
function shareProfile() {
  const { screenWidth, screenHeight, screenFps, screenBitrateKbps } = phoneQualityProfile(preferences().voice.quality);
  return { width: screenWidth, height: screenHeight, fps: screenFps, maxBitrateKbps: screenBitrateKbps };
}

/** Whether this phone can share its screen, or why not: the iPhone needs ReplayKit, and some phones lack an H.264 encoder. */
export type ScreenShareAvailability = 'available' | 'ios' | 'encoder';

interface Share {
  readonly track: MediaStreamTrack;
  readonly source: NativeScreenSource;
  readonly capture: { readonly video: MediaStreamTrack; readonly audioTrack: null; ended: boolean };
  publisher: WebScreenPublisher | null;
}

/** react-native-webrtc's own options for the capture, beside the browser's. */
type PhoneDisplayMediaOptions = DisplayMediaStreamOptions & { android: { resolutionScale: number } };

const declined = (error: unknown): boolean => error instanceof Error && /NotAllowedError|AbortError/.test(`${error.name} ${error.message}`);

/**
 * The phone's own screen in its call, published as the web version publishes a browser capture: the same
 * publisher (`WebScreenPublisher`), which hands each viewer the capture scaled down by its encoder, since
 * react-native-webrtc cannot copy a track. Android asks the person through its own MediaProjection dialog
 * and keeps a notification up while the screen is shared.
 */
export class MobileScreenShare {
  private config: NativeScreenCall | null = null;
  private share: Share | null = null;
  /** Whether the room may still list a screen of this phone: a stop while the call was away is announced on its return. */
  private announced = false;
  /** Bumped by every start and stop: a capture the person granted after the share was cancelled is dropped. */
  private revision = 0;
  private readonly unbind: () => void;

  constructor(
    private readonly session: MobileSession,
    private readonly channelId: () => string,
    private readonly changed: () => void,
    private readonly log: CoreLogger,
  ) {
    const { events, bus } = session;
    const stops = [
      events.on(`message.${MessageType.NATIVE_SCREEN_SIGNAL}`, payload => this.signal(payload)),
      bus.on('participants.updated', () => this.syncViewers()),
    ];
    this.unbind = () => stops.forEach(stop => stop());
  }

  public get sharing(): boolean {
    return this.share !== null;
  }

  public get shareId(): string | null {
    return this.share?.source.shareId ?? null;
  }

  public availability(): ScreenShareAvailability {
    if (Platform.OS !== 'android') return 'ios';
    const codecs = RTCRtpSender.getCapabilities('video')?.codecs ?? [];
    return browserScreenFormats(codecs).includes('compatible') ? 'available' : 'encoder';
  }

  /** The call is admitted (again), on `mode`: a screen still shared is published over it. */
  public start(sessionId: string, mode: 'p2p' | 'sfu'): void {
    // A change of voice mode in place starts again without a suspension: the old publication retires first.
    const previous = this.share?.publisher;
    if (previous && this.share) {
      this.share.publisher = null;
      this.retire(previous, this.session.client.getStatus() === 'CONNECTED');
    }
    this.config = screenCallConfig({
      callId: crypto.randomUUID(), sessionId, channelId: this.channelId(), mode, iceServers: this.session.iceServers ?? [],
    });
    const share = this.share;
    if (share) share.publisher = this.publish(share, this.config);
    if (share || this.announced) this.announce();
  }

  /** The call's media stopped (a re-admission or a lost connection): the screen waits for the next start. */
  public suspend(): void {
    this.config = null;
    const publisher = this.share?.publisher;
    if (!publisher || !this.share) return;
    this.share.publisher = null;
    this.retire(publisher, this.session.client.getStatus() === 'CONNECTED');
  }

  public dispose(): void {
    this.stop();
    this.config = null;
    this.unbind();
  }

  /** Asks Android for the screen and shares it in the call; false when the person declined. */
  public async begin(): Promise<boolean> {
    if (this.share) return true;
    if (!this.config) throw new Error(t('call.screenShareFailed'));
    const revision = ++this.revision;
    const profile = shareProfile();
    const screen = Dimensions.get('screen');
    const longSide = Math.max(screen.width, screen.height) * PixelRatio.get();
    const options: PhoneDisplayMediaOptions = {
      video: true, audio: false, android: { resolutionScale: Math.min(1, profile.width / longSide) },
    };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia(options);
    } catch (error) {
      if (declined(error)) return false;
      this.log.warn('VIDEO', 'Screen capture failed', { error: error instanceof Error ? error.message : String(error) });
      throw new Error(t('call.screenShareFailed'));
    }
    const [track] = stream.getVideoTracks();
    const config = this.config;
    if (!track || revision !== this.revision || !config) {
      stream.getTracks().forEach(releaseTrack);
      if (!track) throw new Error(t('call.screenShareFailed'));
      return false;
    }
    const source: NativeScreenSource = {
      shareId: crypto.randomUUID(), instanceId: crypto.randomUUID(), audio: false, codec: 'h264',
      video: browserSourceProfile(profile, track.getSettings(), 'compatible', false),
    };
    this.log.info('VIDEO', 'Screen share started', {
      shareId: source.shareId, video: source.video, capture: track.getSettings(), mode: config.mode, sendCodecs: videoCodecs('send'),
    });
    const share: Share = { track, source, capture: { video: track, audioTrack: null, ended: false }, publisher: null };
    this.share = share;
    // Android ends the capture itself when the person stops it from the system.
    track.addEventListener('ended', () => { if (this.share === share) this.stop(); });
    share.publisher = this.publish(share, config);
    this.announce();
    this.changed();
    playCue('screen_share_start');
    return true;
  }

  /** Stops sharing: the pixels stop first, then viewers are told and the room forgets the screen. */
  public stop(): void {
    this.revision++;
    const share = this.share;
    if (!share) return;
    this.share = null;
    share.capture.ended = true;
    share.track.stop();
    const publisher = share.publisher;
    share.publisher = null;
    // Android's capture service and its notification go with the capture, once no connection sends it.
    const retired = publisher ? this.retire(publisher, this.session.client.getStatus() === 'CONNECTED') : Promise.resolve();
    void retired.then(() => releaseTrack(share.track));
    this.announce();
    this.changed();
    playCue('screen_share_stop');
  }

  private publish(share: Share, config: NativeScreenCall): WebScreenPublisher {
    const { client } = this.session;
    return new WebScreenPublisher({
      call: config, source: share.source, format: 'compatible', capture: share.capture, audioBitrateKbps: 128,
      copiesCapture: false,
      signal: async signal => {
        const ack = nativeScreenSignalAckSchema.parse(await client.sendRequest<unknown>(MessageType.NATIVE_SCREEN_SIGNAL, signal));
        if (ack.subscriptionId !== signal.subscriptionId) throw new Error('Screen signaling acknowledged another subscription.');
      },
      rpc: async (method, payload) => {
        const response = await client.relayRequest<unknown>(nativeScreenRpcMethodSchema.parse(method), payload);
        if (response === undefined) throw new Error('The screen SFU returned no acknowledgement.');
        return response;
      },
      onError: error => this.log.warn('VIDEO', 'Screen viewer failed', { error: error instanceof Error ? error.message : String(error) }),
    });
  }

  private retire(publisher: WebScreenPublisher, notifyViewers: boolean): Promise<void> {
    return publisher.close('source-unavailable', notifyViewers).catch((error: unknown) => {
      this.log.warn('VIDEO', 'Screen publisher did not close cleanly', { error: error instanceof Error ? error.message : String(error) });
    });
  }

  /** Tells the room which screen this phone shares now, as the desktop does with its voice state. */
  private announce(): void {
    const me = this.session.stores.server.currentUser?.sessionId;
    const share = this.share;
    const update: VoiceStateUpdatePayload = {
      screenShareIds: share ? [share.source.shareId] : [], nativeScreenShares: share ? [share.source] : [],
      isScreenSharing: !!share, isSharingScreenAudio: false,
    };
    const state = me ? this.session.stores.participants.get(me)?.voiceState : undefined;
    if (state) this.session.stores.participants.updateVoiceState({ ...state, ...update });
    if (this.config && this.session.client.getStatus() === 'CONNECTED') {
      this.session.client.send(MessageType.VOICE_STATE_UPDATE, update);
      this.announced = !!share;
    }
  }

  /** A viewer's signal for this phone's screen: a Watch, its end, or P2P negotiation. */
  private signal(payload: unknown): void {
    const parsed = nativeScreenSignalSchema.safeParse(payload);
    const config = this.config, share = this.share;
    if (!parsed.success || !config || !share?.publisher) return;
    const signal: NativeScreenSignalPayload = parsed.data;
    if (signal.channelId !== config.channelId || signal.targetSessionId !== config.sessionId
      || signal.publisherSessionId !== config.sessionId || signal.shareId !== share.source.shareId
      || signal.sourceInstanceId !== share.source.instanceId) return;
    share.publisher.receive(signal).catch((error: unknown) => {
      this.log.warn('VIDEO', 'Screen viewer signal failed', { error: error instanceof Error ? error.message : String(error) });
    });
  }

  /** Viewers who left the call stop receiving. */
  private syncViewers(): void {
    const publisher = this.share?.publisher;
    if (!publisher) return;
    const sessionIds = this.session.stores.participants.getInVoiceChannel(this.channelId())
      .map(participant => participant.user.sessionId ?? participant.user.id);
    publisher.setParticipants(sessionIds).catch((error: unknown) => {
      this.log.warn('VIDEO', 'Screen viewers who left did not retire', { error: error instanceof Error ? error.message : String(error) });
    });
  }
}
