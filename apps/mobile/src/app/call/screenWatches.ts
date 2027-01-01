import { Platform } from 'react-native';
import {
  MessageType, nativeScreenProducerSchema, nativeScreenSignalAckSchema, nativeScreenSignalSchema, screenViewersResultSchema,
  type NativeScreenCall, type NativeScreenFailure, type NativeScreenRpcMethod, type NativeScreenSignalPayload,
  type NativeScreenSource, type ScreenShareQuality,
} from '@monky/shared';
import { BrowserScreenSubscription, browserScreenFailureReason, screenCallConfig, type CoreLogger } from '@monky/client-core';
import { videoCodecs } from '../../platform/media';
import { setTrackVolume } from './volumes';
import type { MobileSession } from '../monky';

/**
 * What a phone asks of a screen until the person picks another quality: 720p at 60 FPS, enough for its
 * own screen and kinder to mobile data. A smaller screen is sent at its own size.
 */
export const PHONE_SCREEN_QUALITY: ScreenShareQuality = '720p60';

/**
 * Android's H.264 decoder (MediaCodec) plays Main under the Constrained Baseline receiver the phone's WebRTC
 * lists (`h264MainAlias`), so the desktop's screens play there. The iPhone lists Constrained High, which covers Main.
 */
export const MAIN_UNDER_BASELINE = Platform.OS === 'android';

export type ScreenWatchState =
  | { state: 'connecting' }
  | { state: 'playing'; stream: MediaStream }
  | { state: 'unavailable'; reason: NativeScreenFailure };

interface Watch {
  readonly key: string;
  readonly publisherSessionId: string;
  readonly source: NativeScreenSource;
  readonly subscription: BrowserScreenSubscription;
  status: ScreenWatchState;
  tracks: MediaStreamTrack[];
}

const keyOf = (publisherSessionId: string, shareId: string) => `${publisherSessionId}\n${shareId}`;

/**
 * The screens this phone watches in its call (#830), as the web version
 * watches them: the same subscription, over this call's connection. A Watch
 * outlives a re-admission or a change of voice mode, which start it again, and
 * ends when its screen does.
 */
export class MobileScreenWatches {
  private config: NativeScreenCall | null = null;
  /** The screens the person chose to watch, by publisher and share. */
  private readonly wanted = new Set<string>();
  private readonly watches = new Map<string, Watch>();
  /** The last outcome of a screen no longer watched, so its tile can say why. */
  private readonly outcomes = new Map<string, ScreenWatchState>();
  /** The quality picked for a screen, by publisher and share. */
  private readonly qualities = new Map<string, ScreenShareQuality>();
  private muted = false;
  private readonly unbind: () => void;

  constructor(
    private readonly session: MobileSession,
    private readonly channelId: () => string,
    private readonly changed: () => void,
    private readonly log: CoreLogger,
    /** How loud a person's screens play, 1 as they came. */
    private readonly gain: (publisherSessionId: string) => number,
  ) {
    const { events, bus } = session;
    const stops = [
      events.on(`message.${MessageType.NATIVE_SCREEN_SIGNAL}`, payload => this.signal(payload)),
      events.on(`message.${MessageType.SFU_NEW_PRODUCER}`, payload => {
        const producer = nativeScreenProducerSchema.safeParse(payload);
        if (!producer.success || producer.data.channelId !== this.config?.channelId) return;
        for (const watch of this.watches.values()) {
          watch.subscription.addProducer(producer.data).catch(error => this.failed(watch, error));
        }
      }),
      events.on(`message.${MessageType.SFU_PRODUCER_CLOSED}`, payload => {
        if (payload.channelId !== this.config?.channelId) return;
        for (const watch of this.watches.values()) {
          watch.subscription.removeProducer(payload.producerId).catch(error => this.failed(watch, error));
        }
      }),
      bus.on('participants.updated', () => this.sync()),
    ];
    this.unbind = () => stops.forEach(stop => stop());
  }

  /** The call is admitted (again), on `mode`: every screen still wanted is watched over it. */
  public start(sessionId: string, mode: 'p2p' | 'sfu'): void {
    this.retireAll(true);
    this.config = screenCallConfig({
      callId: crypto.randomUUID(), sessionId, channelId: this.channelId(), mode, iceServers: this.session.iceServers ?? [],
    });
    this.sync();
  }

  /** The call's media stopped (a re-admission or a lost connection): the Watches wait for the next start. */
  public suspend(): void {
    this.config = null;
    this.retireAll(this.session.client.getStatus() === 'CONNECTED');
  }

  public dispose(): void {
    this.suspend();
    this.wanted.clear();
    this.outcomes.clear();
    this.qualities.clear();
    this.unbind();
  }

  public isWatching(publisherSessionId: string, shareId: string): boolean {
    return this.wanted.has(keyOf(publisherSessionId, shareId));
  }

  public status(publisherSessionId: string, shareId: string): ScreenWatchState | undefined {
    const key = keyOf(publisherSessionId, shareId);
    return this.watches.get(key)?.status ?? this.outcomes.get(key);
  }

  public watch(publisherSessionId: string, shareId: string): void {
    const key = keyOf(publisherSessionId, shareId);
    this.outcomes.delete(key);
    this.wanted.add(key);
    this.sync();
    this.changed();
  }

  public stop(publisherSessionId: string, shareId: string): void {
    const key = keyOf(publisherSessionId, shareId);
    this.wanted.delete(key);
    this.outcomes.delete(key);
    const watch = this.watches.get(key);
    if (watch) this.retire(watch, true);
    this.changed();
  }

  public quality(publisherSessionId: string, shareId: string): ScreenShareQuality {
    return this.qualities.get(keyOf(publisherSessionId, shareId)) ?? PHONE_SCREEN_QUALITY;
  }

  /** Another quality is another subscription: the screen connects again with it. */
  public setQuality(publisherSessionId: string, shareId: string, quality: ScreenShareQuality): void {
    if (this.quality(publisherSessionId, shareId) === quality) return;
    const key = keyOf(publisherSessionId, shareId);
    this.qualities.set(key, quality);
    const watch = this.watches.get(key);
    if (watch) this.retire(watch, true);
    this.sync();
  }

  /** The sessions watching a screen of the room now; it fails when the screen was replaced meanwhile. */
  public async viewers(publisherSessionId: string, shareId: string): Promise<string[]> {
    const channelId = this.channelId();
    const instance = () => this.session.stores.participants.get(publisherSessionId)?.voiceState?.nativeScreenShares
      ?.find(source => source.shareId === shareId)?.instanceId ?? null;
    const sourceInstanceId = instance();
    const result = screenViewersResultSchema.parse(await this.session.client.sendRequest<unknown>(
      MessageType.SCREEN_VIEWERS_GET, { channelId, publisherSessionId, shareId, sourceInstanceId },
    ));
    if (instance() !== sourceInstanceId || result.channelId !== channelId || result.publisherSessionId !== publisherSessionId
      || result.shareId !== shareId || result.sourceInstanceId !== sourceInstanceId) {
      throw new Error('Screen viewers response belongs to another source.');
    }
    return result.viewerSessionIds;
  }

  /** A volume changed: every screen plays at its publisher's. */
  public applyVolumes(): void {
    for (const watch of this.watches.values()) {
      for (const track of watch.tracks) setTrackVolume(track, this.gain(watch.publisherSessionId));
    }
  }

  /** Screen audio follows the call's sound: silent while deafened. */
  public setMuted(muted: boolean): void {
    this.muted = muted;
    for (const watch of this.watches.values()) {
      watch.subscription.setMuted(muted).catch(error => this.failed(watch, error));
    }
  }

  /** The screens the room shows now, by publisher. */
  private sources(): Map<string, NativeScreenSource> {
    const sources = new Map<string, NativeScreenSource>();
    for (const participant of this.session.stores.participants.getInVoiceChannel(this.channelId())) {
      const publisher = participant.user.sessionId ?? participant.user.id;
      for (const source of participant.voiceState?.nativeScreenShares ?? []) sources.set(keyOf(publisher, source.shareId), source);
    }
    return sources;
  }

  /** Brings the Watches in line with what is wanted and what the room still shares. */
  private sync(): void {
    const sources = this.sources();
    for (const watch of [...this.watches.values()]) {
      const source = sources.get(watch.key);
      // A screen published again under a new instance is watched again.
      if (!source || source.instanceId !== watch.source.instanceId || !this.wanted.has(watch.key)) this.retire(watch, true);
    }
    for (const key of [...this.wanted]) {
      const source = sources.get(key);
      if (!source) {
        // The screen ended: nothing is left to watch.
        this.wanted.delete(key);
        this.qualities.delete(key);
        continue;
      }
      if (!this.watches.has(key) && this.config) this.open(key, source);
    }
    this.changed();
  }

  private open(key: string, source: NativeScreenSource): void {
    const config = this.config;
    if (!config) return;
    const publisherSessionId = key.slice(0, key.indexOf('\n'));
    const { client } = this.session;
    const quality = this.quality(publisherSessionId, source.shareId);
    const details = {
      shareId: source.shareId, codec: source.codec ?? 'h264', video: source.video, quality, mode: config.mode,
    };
    this.log.info('VIDEO', 'Screen watch requested', { ...details, receiveCodecs: videoCodecs('receive') });
    const watch: Watch = {
      key, publisherSessionId, source, status: { state: 'connecting' }, tracks: [],
      subscription: new BrowserScreenSubscription({
        call: config, publisherSessionId, source, quality, muted: this.muted,
        mainUnderBaseline: MAIN_UNDER_BASELINE,
        send: signal => this.send(signal),
        rpc: async <T>(method: NativeScreenRpcMethod, payload: Record<string, unknown>): Promise<T> => {
          const response = await client.relayRequest<T>(method, payload);
          if (response === undefined) throw new Error('The screen SFU returned no acknowledgement.');
          return response;
        },
        // The phone's WebRTC receiver lists only the codecs its decoders play, which the subscription checked already.
        decodes: async () => true,
        onTrack: track => {
          if (this.watches.get(key) !== watch) {
            track.stop();
            return;
          }
          watch.tracks.push(track);
          setTrackVolume(track, this.gain(publisherSessionId));
          // Screen audio plays with the call's audio on its own; the video becomes the tile's stream.
          if (track.kind !== 'video') return;
          const stream = new MediaStream([track]);
          watch.status = { state: 'playing', stream };
          watch.subscription.playing();
          this.log.info('VIDEO', 'Screen watch playing', details);
          this.session.stores.participants.setRemoteScreenStream(publisherSessionId, source.shareId, stream);
          this.changed();
        },
        onCaptureMode: () => {},
        onUnavailable: reason => {
          if (this.watches.get(key) !== watch) return;
          this.log.warn('VIDEO', 'Screen watch unavailable', { ...details, reason, receiveCodecs: videoCodecs('receive') });
          this.outcomes.set(key, { state: 'unavailable', reason });
          this.wanted.delete(key);
          this.retire(watch, false);
          this.changed();
        },
        onError: error => this.log.warn('VIDEO', 'Screen watch failed', { ...details, error: error instanceof Error ? error.message : String(error) }),
      }),
    };
    this.watches.set(key, watch);
    watch.subscription.start().catch(error => this.failed(watch, error));
  }

  private async send(signal: NativeScreenSignalPayload): Promise<void> {
    const ack = nativeScreenSignalAckSchema.parse(await this.session.client.sendRequest<unknown>(MessageType.NATIVE_SCREEN_SIGNAL, signal));
    if (ack.subscriptionId !== signal.subscriptionId) throw new Error('Screen signaling acknowledged another subscription.');
  }

  private signal(payload: unknown): void {
    const parsed = nativeScreenSignalSchema.safeParse(payload);
    if (!parsed.success || parsed.data.channelId !== this.config?.channelId || parsed.data.targetSessionId !== this.config.sessionId) return;
    const watch = this.watches.get(keyOf(parsed.data.publisherSessionId, parsed.data.shareId));
    if (!watch || watch.source.instanceId !== parsed.data.sourceInstanceId) return;
    watch.subscription.receive(parsed.data).catch(error => this.failed(watch, error));
  }

  private failed(watch: Watch, error: unknown): void {
    if (this.watches.get(watch.key) !== watch) return;
    this.log.warn('VIDEO', 'Screen watch failed', {
      shareId: watch.source.shareId, codec: watch.source.codec ?? 'h264', error: error instanceof Error ? error.message : String(error),
      receiveCodecs: videoCodecs('receive'),
    });
    this.outcomes.set(watch.key, { state: 'unavailable', reason: browserScreenFailureReason(error) });
    this.wanted.delete(watch.key);
    this.retire(watch, true);
    this.changed();
  }

  private retire(watch: Watch, notify: boolean): void {
    if (this.watches.get(watch.key) !== watch) return;
    this.watches.delete(watch.key);
    for (const track of watch.tracks) track.stop();
    this.session.stores.participants.removeRemoteScreenStream(watch.publisherSessionId, watch.source.shareId);
    watch.subscription.close(notify).catch(error => {
      this.log.warn('VIDEO', 'Screen watch did not close cleanly', { error: error instanceof Error ? error.message : String(error) });
    });
  }

  private retireAll(notify: boolean): void {
    for (const watch of [...this.watches.values()]) this.retire(watch, notify);
  }
}
