import { Device, type types as SfuTypes } from 'mediasoup-client';
import {
  MessageType, nativeScreenProducerSchema, screenShareProfileKey,
  type NativeScreenCall, type NativeScreenProducer, type NativeScreenRpcMethod, type NativeScreenSource,
  type NativeScreenVideoProfile, type SfuConsumedPayload, type SfuProducerClosedPayload,
  type SfuProducersListPayload, type SfuRouterRtpCapabilitiesPayload, type SfuWebRtcTransportCreatedPayload,
} from '@monky/shared';
import {
  BrowserScreenCodecError, aliasH264MainProfile, av1ReceiveLevel, browserReceivesH264Main, h264MainAlias,
  h264MaxReceiveLevel, restoreH264MainProfile, supportsBrowserAv1Level, type H264MainAlias,
} from './browserScreenCodecs';

export type BrowserScreenRpc = <T>(method: NativeScreenRpcMethod, payload: Record<string, unknown>) => Promise<T>;
type RouterResponse = Omit<SfuRouterRtpCapabilitiesPayload, 'rtpCapabilities'> & { rtpCapabilities: SfuTypes.RtpCapabilities };
type TransportResponse = Omit<SfuWebRtcTransportCreatedPayload, 'transportOptions'> & { transportOptions: SfuTypes.TransportOptions };
type ConsumerResponse = Omit<SfuConsumedPayload, 'rtpParameters' | 'appData'> & {
  rtpParameters: SfuTypes.RtpParameters; appData: NativeScreenProducer['appData'];
};
type Producer = { value: NativeScreenProducer; consumer: SfuTypes.Consumer | null; started: boolean };

export interface BrowserScreenSfuOptions {
  call: NativeScreenCall;
  publisherSessionId: string;
  source: NativeScreenSource;
  profile: Readonly<NativeScreenVideoProfile>;
  muted: boolean;
  /** This platform's H.264 decoder plays Main under its Constrained Baseline receiver (`h264MainAlias`). */
  mainUnderBaseline?: boolean;
  rpc: BrowserScreenRpc;
  onTrack: (track: MediaStreamTrack, receiver?: RTCRtpReceiver) => void;
  onError: (error: unknown) => void;
}

export class BrowserScreenSfu {
  private readonly device = new Device();
  private readonly screenSessionId = crypto.randomUUID();
  private readonly producers = new Map<string, Producer>();
  private readonly serverConsumers = new Set<string>();
  /** Router H.264 Main payload types this browser loaded under its alias, with their Main profile. */
  private readonly mainAliases = new Map<number, string>();
  private mainAlias: H264MainAlias | null = null;
  private transport: SfuTypes.Transport | null = null;
  private serverTransportId: string | null = null;
  private opening: Promise<void> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private stopping = false;
  private muted: boolean;
  private closing: Promise<void> | null = null;
  private disconnectedTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: BrowserScreenSfuOptions) { this.muted = options.muted; }

  private current(): void {
    if (this.stopping) throw new DOMException('The browser SFU screen was retired.', 'AbortError');
  }

  private fail(error: unknown): void { if (!this.stopping) this.options.onError(error); }

  public start(): Promise<void> {
    if (this.opening) return this.opening;
    this.current();
    this.opening = this.open();
    return this.opening;
  }

  private async open(): Promise<void> {
    const { call, rpc } = this.options;
    const router = await rpc<RouterResponse>(MessageType.SFU_GET_ROUTER_RTP_CAPABILITIES, { channelId: call.channelId });
    this.current();
    if (router.channelId !== call.channelId) throw new Error('Screen router capabilities belong to another channel.');
    const routerCapabilities = structuredClone(router.rtpCapabilities);
    // A receiver that aliases Main matches the router's Main codecs under the name it lists.
    const alias = this.mainAlias = h264MainAlias(this.options.mainUnderBaseline);
    if (alias) for (const codec of routerCapabilities.codecs ?? []) {
      const profileLevelId = codec.parameters?.['profile-level-id'];
      const renamed = codec.mimeType.toLowerCase() === 'video/h264' ? aliasH264MainProfile(profileLevelId, alias) : null;
      if (!renamed || typeof profileLevelId !== 'string') continue;
      this.mainAliases.set(codec.preferredPayloadType, profileLevelId.slice(0, 4));
      codec.parameters = { ...codec.parameters, 'profile-level-id': renamed };
    }
    // Matched in the device's order, one local codec takes one router codec. Under Constrained Baseline the
    // phone's only H.264 receiver must take both the router's own Constrained Baseline and the renamed Main.
    await this.device.load({ routerRtpCapabilities: routerCapabilities, preferLocalCodecsOrder: alias !== '42e0' });
    this.current();
    const created = await rpc<TransportResponse>(MessageType.SFU_CREATE_WEBRTC_TRANSPORT, {
      channelId: call.channelId, direction: 'recv', purpose: 'screen', screenSessionId: this.screenSessionId,
    });
    if (typeof created.transportOptions?.id !== 'string' || !created.transportOptions.id)
      throw new Error('The screen server did not identify its new transport.');
    // Remember allocations before checking cancellation or metadata, so late replies can be retired.
    this.serverTransportId = created.transportOptions.id;
    this.current();
    if (created.channelId !== call.channelId || created.direction !== 'recv'
      || created.purpose !== 'screen' || created.screenSessionId !== this.screenSessionId)
      throw new Error('The screen transport changed its authorized scope.');
    const transport = this.transport = this.device.createRecvTransport(created.transportOptions);
    transport.on('connect', ({ dtlsParameters }, resolve, reject) => {
      if (this.stopping) { reject(new Error('The screen transport was retired.')); return; }
      void rpc<{ channelId: string; transportId: string }>(MessageType.SFU_CONNECT_WEBRTC_TRANSPORT, {
        channelId: call.channelId, transportId: transport.id, dtlsParameters,
      }).then(response => {
        this.current();
        if (response.channelId !== call.channelId || response.transportId !== transport.id)
          throw new Error('Screen DTLS acknowledged another transport.');
        resolve();
      }).catch(error => reject(error instanceof Error ? error : new Error(String(error))));
    });
    transport.on('connectionstatechange', state => {
      if (this.stopping) return;
      if (state === 'failed' || state === 'closed') this.fail(new Error('The browser screen SFU connection failed.'));
      if (state === 'disconnected' && !this.disconnectedTimer)
        this.disconnectedTimer = setTimeout(() => this.fail(new Error('The browser screen SFU did not reconnect.')), 10000);
      if (state === 'connected' && this.disconnectedTimer) {
        clearTimeout(this.disconnectedTimer);
        this.disconnectedTimer = null;
      }
    });
    const listed = await rpc<SfuProducersListPayload>(MessageType.SFU_GET_PRODUCERS, { channelId: call.channelId });
    this.current();
    if (listed.channelId !== call.channelId || !Array.isArray(listed.producers) || listed.producers.length > 2048)
      throw new Error('The screen producer list has an invalid scope or size.');
    for (const value of listed.producers) {
      const parsed = nativeScreenProducerSchema.safeParse(value);
      if (parsed.success) this.registerProducer(parsed.data);
    }
    await this.consumePending();
  }

  private registerProducer(value: NativeScreenProducer): void {
    const { source, profile, publisherSessionId, call } = this.options;
    const rendition = value.appData.nativeScreen;
    if (this.stopping || value.channelId !== call.channelId || value.producerSessionId !== publisherSessionId
      || value.appData.shareId !== source.shareId || rendition.sourceInstanceId !== source.instanceId
      || screenShareProfileKey(rendition.video) !== screenShareProfileKey(profile)) return;
    if (value.kind === 'audio' && !source.audio) throw new Error('The screen published undeclared audio.');
    if (this.producers.has(value.producerId)) return;
    if (this.producers.size >= 8) throw new Error('The screen exceeded its rendition limit.');
    this.producers.set(value.producerId, { value, consumer: null, started: false });
  }

  public addProducer(value: NativeScreenProducer): Promise<void> {
    this.registerProducer(nativeScreenProducerSchema.parse(value));
    return this.consumePending();
  }

  private consumePending(): Promise<void> {
    const work = this.queue.then(async () => {
      if (!this.transport || this.stopping) return;
      while (!this.stopping) {
        const next = [...this.producers.values()]
          .sort((left, right) => Number(left.value.kind === 'audio') - Number(right.value.kind === 'audio'))
          .find(entry => !entry.started && (entry.value.kind === 'video'
            || [...this.producers.values()].some(video => video.consumer && video.value.kind === 'video'
              && video.value.appData.nativeScreen.pipelineId === entry.value.appData.nativeScreen.pipelineId)));
        if (!next) return;
        next.started = true;
        await this.consume(next);
      }
    });
    this.queue = work.catch(error => this.fail(error));
    return work;
  }

  private async consume(entry: Producer): Promise<void> {
    const { rpc, call } = this.options;
    const transport = this.transport;
    if (!transport) throw new Error('No screen receive transport was created.');
    const producer = entry.value;
    const selected = () => !this.stopping && this.producers.get(producer.producerId) === entry;
    const capabilities = structuredClone(this.device.rtpCapabilities);
    const selectedMime = `video/${this.options.source.codec ?? 'h264'}`;
    // Like the P2P answer: the AV1 level the decoder probe admitted, not libwebrtc's default.
    for (const codec of capabilities.codecs ?? []) {
      const level = selectedMime === 'video/av1' && codec.mimeType.toLowerCase() === 'video/av1'
        ? av1ReceiveLevel(codec.parameters ?? {}, this.options.profile) : null;
      if (level !== null) codec.parameters = { ...codec.parameters, 'level-idx': level };
    }
    const selectedCodecs = capabilities.codecs?.filter(codec => codec.mimeType.toLowerCase() === selectedMime
      && (selectedMime !== 'video/av1' || supportsBrowserAv1Level(this.options.profile, codec.parameters ?? {})));
    if (selectedMime === 'video/av1' && !selectedCodecs?.length)
      throw new BrowserScreenCodecError('The SFU AV1 receive level is insufficient for the selected screen profile.');
    const selectedPayloads = new Set(selectedCodecs?.map(codec => codec.preferredPayloadType));
    capabilities.codecs = capabilities.codecs?.filter(codec => !codec.mimeType.toLowerCase().startsWith('video/')
      || selectedCodecs?.includes(codec)
      || (codec.mimeType.toLowerCase() === 'video/rtx' && typeof codec.parameters?.apt === 'number'
        && selectedPayloads.has(codec.parameters.apt)));
    for (const codec of capabilities.codecs ?? []) {
      const main = this.mainAliases.get(codec.preferredPayloadType);
      const restored = main ? restoreH264MainProfile(codec.parameters?.['profile-level-id'], main) : null;
      if (restored) codec.parameters = { ...codec.parameters, 'profile-level-id': restored };
      const maxReceiveLevel = selectedMime === 'video/h264' && codec.mimeType.toLowerCase() === 'video/h264'
        ? h264MaxReceiveLevel(codec.parameters?.['profile-level-id'], this.options.profile) : null;
      if (maxReceiveLevel) codec.parameters = { ...codec.parameters, 'max-recv-level': maxReceiveLevel };
    }
    // A screen nobody here can decode is refused when consuming: by the server (no common profile) or by
    // the browser's own description. Without an H.264 Main receiver that is the codec, not the network;
    // only a retirement (AbortError) stays what it is.
    const codecRefusal = (error: unknown): unknown => producer.kind === 'video' && !browserReceivesH264Main(this.options.mainUnderBaseline)
      && !(error instanceof Error && error.name === 'AbortError')
      ? new BrowserScreenCodecError(`This browser cannot consume the ${selectedMime} screen: ${String(error)}`) : error;
    const consumed = await rpc<ConsumerResponse | SfuProducerClosedPayload>(MessageType.SFU_CONSUME, {
      channelId: call.channelId, transportId: transport.id, producerId: producer.producerId,
      rtpCapabilities: capabilities,
    }).catch((error: unknown) => { throw codecRefusal(error); });
    if (!('id' in consumed)) {
      if (consumed.channelId !== call.channelId || consumed.producerId !== producer.producerId)
        throw new Error('Screen consumption ended another producer.');
      this.producers.delete(producer.producerId);
      return;
    }
    if (typeof consumed.id !== 'string' || !consumed.id) throw new Error('The server did not identify its screen consumer.');
    this.serverConsumers.add(consumed.id);
    if (!selected()) { await this.closeConsumer(consumed.id); return; }
    const metadata = nativeScreenProducerSchema.parse({
      channelId: consumed.channelId, producerId: consumed.producerId,
      producerSessionId: consumed.producerSessionId, kind: consumed.kind, appData: consumed.appData,
    });
    if (metadata.channelId !== call.channelId || metadata.producerId !== producer.producerId
      || metadata.producerSessionId !== producer.producerSessionId || metadata.kind !== producer.kind
      || metadata.appData.shareId !== producer.appData.shareId
      || metadata.appData.nativeScreen.pipelineId !== producer.appData.nativeScreen.pipelineId
      || metadata.appData.nativeScreen.sourceInstanceId !== producer.appData.nativeScreen.sourceInstanceId
      || screenShareProfileKey(metadata.appData.nativeScreen.video) !== screenShareProfileKey(producer.appData.nativeScreen.video))
      throw new Error('The screen consumer changed its publisher, source or rendition.');
    if (consumed.kind === 'video' && (!consumed.rtpParameters.codecs?.some(codec =>
      codec.mimeType.toLowerCase() === selectedMime) || consumed.rtpParameters.codecs.some(codec =>
      codec.mimeType.toLowerCase() !== selectedMime && codec.mimeType.toLowerCase() !== 'video/rtx')))
      throw new Error('The screen consumer codec differs from its advertised source.');
    if (consumed.kind === 'video' && selectedMime === 'video/av1'
      && consumed.rtpParameters.codecs.some(codec => codec.mimeType.toLowerCase() === selectedMime
        && !supportsBrowserAv1Level(this.options.profile, codec.parameters ?? {})))
      throw new BrowserScreenCodecError('The SFU AV1 consumer level is insufficient for the selected screen profile.');
    // The server consumes Main; this browser receives it under the alias it loaded.
    for (const codec of consumed.rtpParameters.codecs ?? []) {
      const alias = this.mainAlias && this.mainAliases.has(codec.payloadType)
        ? aliasH264MainProfile(codec.parameters?.['profile-level-id'], this.mainAlias) : null;
      if (alias) codec.parameters = { ...codec.parameters, 'profile-level-id': alias };
    }
    const consumer = await transport.consume({
      id: consumed.id, producerId: consumed.producerId, kind: consumed.kind,
      rtpParameters: consumed.rtpParameters, appData: metadata.appData,
      ...(consumed.kind === 'audio' ? { codecOptions: { opusStereo: true } } : {}),
    }).catch((error: unknown) => { throw codecRefusal(error); });
    if (!selected()) { consumer.close(); await this.closeConsumer(consumed.id); return; }
    entry.consumer = consumer;
    consumer.on('trackended', () => {
      if (selected()) this.fail(new Error('The screen consumer track ended unexpectedly.'));
    });
    this.options.onTrack(consumer.track, consumer.rtpReceiver);
    await this.pauseConsumer(consumer, producer.kind === 'audio' && this.muted);
  }

  private async pauseConsumer(consumer: SfuTypes.Consumer, paused: boolean): Promise<void> {
    if (paused) consumer.pause();
    const { call, rpc } = this.options;
    const response = await rpc<{ channelId: string; consumerId: string; paused: boolean }>(
      MessageType.SFU_CONSUMER_SET_PAUSED, { channelId: call.channelId, consumerId: consumer.id, paused });
    if (response.channelId !== call.channelId || response.consumerId !== consumer.id || response.paused !== paused)
      throw new Error('The screen pause acknowledgement changed its consumer or state.');
    if (!this.stopping && !consumer.closed && !paused) consumer.resume();
  }

  private async closeConsumer(consumerId: string): Promise<void> {
    const { call, rpc } = this.options;
    const response = await rpc<{ channelId: string; consumerId: string }>(MessageType.SFU_CONSUMER_CLOSED,
      { channelId: call.channelId, consumerId });
    if (response.channelId !== call.channelId || response.consumerId !== consumerId)
      throw new Error('Screen cleanup acknowledged another consumer.');
    this.serverConsumers.delete(consumerId);
  }

  public removeProducer(producerId: string): Promise<void> {
    const producer = this.producers.get(producerId);
    this.producers.delete(producerId);
    producer?.consumer?.close();
    return producer?.consumer ? this.closeConsumer(producer.consumer.id) : Promise.resolve();
  }

  public setMuted(muted: boolean): Promise<void> {
    if (this.muted === muted || this.stopping) return Promise.resolve();
    this.muted = muted;
    const work = this.queue.then(async () => {
      if (this.stopping) return;
      for (const entry of this.producers.values())
        if (entry.value.kind === 'audio' && entry.consumer) await this.pauseConsumer(entry.consumer, this.muted);
    });
    this.queue = work.catch(error => this.fail(error));
    return work;
  }

  public async stats(): Promise<RTCStatsReport | null> {
    const video = [...this.producers.values()].find(entry => entry.value.kind === 'video')?.consumer;
    return video && !video.closed ? video.getStats() : null;
  }

  public close(notify: boolean): Promise<void> {
    if (this.closing) return this.closing;
    this.stopping = true;
    if (this.disconnectedTimer) clearTimeout(this.disconnectedTimer);
    this.transport?.close();
    for (const entry of this.producers.values()) entry.consumer?.close();
    this.closing = (async () => {
      await Promise.allSettled([this.opening, this.queue]);
      this.transport?.close();
      for (const entry of this.producers.values()) entry.consumer?.close();
      if (notify && this.serverTransportId) {
        const { call, rpc } = this.options;
        const transportId = this.serverTransportId;
        const response = await rpc<{ channelId: string; transportId: string; purpose: string }>(
          MessageType.SFU_CLOSE_WEBRTC_TRANSPORT, { channelId: call.channelId, transportId, purpose: 'screen' });
        if (response.channelId !== call.channelId || response.transportId !== transportId || response.purpose !== 'screen')
          throw new Error('Screen cleanup acknowledged another transport.');
      }
      this.serverTransportId = null;
      this.serverConsumers.clear();
      this.producers.clear();
      if (this.transport && !this.transport.closed) throw new Error('The browser screen retained its SFU transport.');
    })();
    void this.closing.catch(() => { this.closing = null; });
    return this.closing;
  }
}
