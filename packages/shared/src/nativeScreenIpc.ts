import { z } from 'zod';
import { MessageType } from './protocol.js';
import {
  nativeScreenFailureSchema, nativeScreenRenditionSchema, nativeScreenSignalSchema, nativeScreenCaptureModeSchema,
  nativeScreenSourcesSchema, nativeScreenVideoProfileSchema, screenShareIdSchema, screenShareQualitySchema,
  screenEncodingModeSchema, screenEncodingStrategySchema, screenCodecPreferenceSchema, screenCodecSchema,
  screenFormatSchema, type ScreenFormat, screenCaptureGpuPrioritySchema,
  SCREEN_SHARE_LIMITS, type NativeScreenSource, type ScreenEncodingAvailability,
} from './screenSharing.js';

const reference = z.string().min(1).max(128).refine(value => !value.includes('\0')
  && new TextEncoder().encode(value).byteLength <= 128);
const uuid = z.string().uuid();
const callScope = z.object({ callId: uuid });

export const nativeScreenIceServersSchema = z.array(z.object({
  urls: z.array(z.string().min(1).max(2048).regex(/^(?:stun|stuns|turn|turns):[^\s\0]+$/)).min(1).max(4),
  username: z.string().max(512).optional(),
  credential: z.string().max(512).optional(),
}).strict()).max(8);

export const nativeScreenAudioPreferencesSchema = z.object({
  sinkId: z.string().max(512).refine(value => !value.includes('\0')),
  muted: z.boolean(), volume: z.number().finite().min(0).max(2),
}).strict();
export type NativeScreenAudioPreferences = z.infer<typeof nativeScreenAudioPreferencesSchema>;
export const nativeScreenAudioBitrateSchema = z.number().int().min(6).max(510);

function isBoundedJson(value: unknown): boolean {
  const pending = [{ value, depth: 0 }];
  let nodes = 0, bytes = 0;
  while (pending.length) {
    const item = pending.pop();
    if (!item || ++nodes > 8192 || item.depth > 24) return false;
    const current = item.value;
    if (current === null || typeof current === 'boolean') continue;
    if (typeof current === 'number') { if (!Number.isFinite(current)) return false; continue; }
    if (typeof current === 'string') {
      bytes += new TextEncoder().encode(current).byteLength;
      if (bytes > 1024 * 1024) return false;
      continue;
    }
    if (typeof current !== 'object') return false;
    if (!Array.isArray(current) && ![Object.prototype, null].includes(Object.getPrototypeOf(current))) return false;
    const keys = Object.keys(current);
    if (keys.length > 2048 || keys.some(key => key.length > 256)) return false;
    for (const entry of Object.values(current)) pending.push({ value: entry, depth: item.depth + 1 });
  }
  return true;
}
const json = z.unknown().refine(isBoundedJson, 'Native screen IPC requires bounded JSON data.');

export const nativeScreenRpcMethodSchema = z.enum([
  MessageType.SFU_GET_ROUTER_RTP_CAPABILITIES, MessageType.SFU_CREATE_WEBRTC_TRANSPORT,
  MessageType.SFU_CONNECT_WEBRTC_TRANSPORT, MessageType.SFU_PRODUCE, MessageType.SFU_CONSUME,
  MessageType.SFU_PRODUCER_SET_PAUSED, MessageType.SFU_CONSUMER_SET_PAUSED,
  MessageType.SFU_PRODUCER_CLOSED, MessageType.SFU_CONSUMER_CLOSED, MessageType.SFU_CLOSE_WEBRTC_TRANSPORT,
  MessageType.SFU_GET_PRODUCERS,
]);
export type NativeScreenRpcMethod = z.infer<typeof nativeScreenRpcMethodSchema>;

export const nativeScreenProducerSchema = z.object({
  channelId: reference, producerId: reference, producerSessionId: reference,
  kind: z.enum(['audio', 'video']),
  appData: z.object({
    mediaType: z.enum(['screen_video', 'screen_audio']), shareId: screenShareIdSchema,
    nativeScreen: nativeScreenRenditionSchema,
  }).strict(),
}).strict().refine(value => value.kind === (value.appData.mediaType === 'screen_video' ? 'video' : 'audio'));
export type NativeScreenProducer = z.infer<typeof nativeScreenProducerSchema>;

export const nativeScreenCallSchema = callScope.extend({
  sessionId: reference, channelId: reference, mode: z.enum(['p2p', 'sfu']), iceServers: nativeScreenIceServersSchema,
}).strict();
export type NativeScreenCall = z.infer<typeof nativeScreenCallSchema>;
export const nativeScreenParticipantSchema = z.object({
  sessionId: reference, nativeScreenShares: nativeScreenSourcesSchema,
}).strict();
export type NativeScreenParticipant = z.infer<typeof nativeScreenParticipantSchema>;
export const nativeScreenCaptureKindSchema = z.enum(['window', 'monitor', 'game']);
export type NativeScreenCaptureKind = z.infer<typeof nativeScreenCaptureKindSchema>;

/** A window or screen listed by the desktop's own source picker. */
const desktopScreenSourceIdSchema = z.string()
  .regex(/^(?:window:[1-9][0-9]{0,15}:(?:[0-9]{1,10}|[a-f0-9]{64})|screen:[0-9]{1,16}:[0-9]{1,10}|native-monitor:[a-f0-9]{64})$/);

/**
 * A capture the browser's own dialog (getDisplayMedia) handed to the web version (#858). The tab keeps the
 * stream; the command names it by this handle in place of a desktop source.
 */
export const BROWSER_SCREEN_CAPTURE_PREFIX = 'browser-capture:';
export const browserScreenCaptureIdSchema = z.string()
  .regex(new RegExp(`^${BROWSER_SCREEN_CAPTURE_PREFIX}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`));

/** The screen commands, with the sources the platform answering them can capture. */
const screenCommandSchema = (sourceId: z.ZodString) => z.discriminatedUnion('action', [
  z.object({ action: z.literal('capabilities') }).strict(),
  z.object({
    action: z.literal('probe-encoding'), video: nativeScreenVideoProfileSchema,
    probeId: uuid, encodingMode: screenEncodingModeSchema, codec: screenCodecPreferenceSchema,
    encodingStrategy: screenEncodingStrategySchema.default('automatic'),
  }).strict(),
  z.object({ action: z.literal('cancel-encoding-probe'), probeId: uuid }).strict(),
  nativeScreenCallSchema.extend({ action: z.literal('join') }).strict(),
  callScope.extend({ action: z.literal('leave') }).strict(),
  callScope.extend({ action: z.literal('leave-local') }).strict(),
  callScope.extend({
    action: z.literal('participants'), participants: z.array(nativeScreenParticipantSchema).max(1024)
      .refine(values => new Set(values.map(value => value.sessionId)).size === values.length),
  }).strict(),
  callScope.extend({
    action: z.literal('source-add'), shareId: screenShareIdSchema,
    desktopSourceId: sourceId,
    captureKind: nativeScreenCaptureKindSchema.optional(),
    preserveAspectRatio: z.boolean().default(true),
    /** Audible sources this one takes the audio from; each gives it up before this capture starts (#253). */
    replacesAudioShareIds: z.array(screenShareIdSchema).min(1).max(SCREEN_SHARE_LIMITS.maximum)
      .refine(ids => new Set(ids).size === ids.length).optional(),
    replacesSourceInstanceId: uuid.optional(),
    video: nativeScreenVideoProfileSchema, audio: z.boolean(), audioBitrateKbps: nativeScreenAudioBitrateSchema,
    encodingMode: screenEncodingModeSchema.optional(), codec: screenCodecPreferenceSchema.optional(),
    encodingStrategy: screenEncodingStrategySchema.default('automatic'),
    /** The H.264 profile the screen is shared in; absent means Main. It has no effect on an AV1 screen (#890). */
    screenFormat: screenFormatSchema.optional(),
    /** Windows only: the capture process's GPU scheduling priority. */
    gpuPriority: screenCaptureGpuPrioritySchema.default('default'),
  }).strict(),
  callScope.extend({ action: z.literal('source-remove'), shareId: screenShareIdSchema }).strict(),
  callScope.extend({
    action: z.literal('preview-start'), shareId: screenShareIdSchema, sourceInstanceId: uuid, presentationId: uuid,
  }).strict(),
  callScope.extend({
    action: z.literal('preview-preferences'), pauseWhenUnfocused: z.boolean(),
  }).strict(),
  callScope.extend({
    action: z.literal('watch'), publisherSessionId: reference, shareId: screenShareIdSchema,
    quality: screenShareQualitySchema, presentationId: uuid, audio: nativeScreenAudioPreferencesSchema,
  }).strict(),
  callScope.extend({
    action: z.literal('watch-audio'), publisherSessionId: reference, shareId: screenShareIdSchema, presentationId: uuid,
    muted: z.boolean(), volume: z.number().finite().min(0).max(2),
    sinkId: nativeScreenAudioPreferencesSchema.shape.sinkId.optional(),
  }).strict(),
  callScope.extend({
    action: z.literal('stop'), publisherSessionId: reference, shareId: screenShareIdSchema, presentationId: uuid,
  }).strict(),
  callScope.extend({ action: z.literal('signal'), signal: nativeScreenSignalSchema }).strict(),
  callScope.extend({ action: z.literal('producer'), producer: nativeScreenProducerSchema }).strict(),
  callScope.extend({ action: z.literal('producer-remove'), producerId: reference }).strict(),
  callScope.extend({ action: z.literal('stats') }).strict(),
  callScope.extend({
    action: z.literal('diagnostics'), publisherSessionId: reference, shareId: screenShareIdSchema,
    sourceInstanceId: uuid, presentationId: uuid.optional(),
  }).strict(),
]).superRefine((command, context) => {
  if ((command.action === 'source-add' || command.action === 'probe-encoding') && command.encodingStrategy === 'manual'
    && (!command.encodingMode || !command.codec || command.codec === 'auto'))
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Manual encoding requires an exact encoding mode and H264 or AV1 codec.' });
});
export const nativeScreenCommandSchema = screenCommandSchema(desktopScreenSourceIdSchema);
/** The same commands answered by the web version, whose only sources are browser captures (#858). */
export const browserScreenCommandSchema = screenCommandSchema(browserScreenCaptureIdSchema);
export type NativeScreenCommand = z.input<typeof nativeScreenCommandSchema>;

export interface NativeScreenCapabilities {
  capture: boolean;
  captureAudio: boolean;
  receive: boolean;
  /** Allows explicit source selection, not capture: Main must probe that selection before announcing it. */
  requiresSelectionProbe?: boolean;
  /** Selectable implementations; file presence alone does not establish hardware availability. */
  captureKinds?: readonly NativeScreenCaptureKind[];
  backend: 'libobs-amf' | 'libobs-nvenc' | 'libobs-software' | 'videotoolbox-hardware' | 'videotoolbox-software' | 'libaom-software' | null;
  reason: 'platform' | 'runtime' | 'encoder' | null;
  /** What a browser publisher can encode, the compatible format first. Absent on the desktop. */
  browserFormats?: readonly ScreenFormat[];
}

const metric = z.number().finite().nonnegative();
const counter = metric.int().max(Number.MAX_SAFE_INTEGER);
const statsText = z.string().max(2048);
// WebRTC codec report IDs can include the negotiated FMTP parameters.
const statsReference = statsText.min(1).refine(value => !value.includes('\0')
  && new TextEncoder().encode(value).byteLength <= 2048);
export const nativeScreenRtpReportTypeSchema = z.enum([
  'outbound-rtp', 'inbound-rtp', 'codec', 'media-source', 'transport', 'candidate-pair',
]);
// Only fields consumed by video diagnostics cross IPC; addresses and credentials do not.
export const nativeScreenRtpReportSchema = z.object({
  id: statsReference, type: nativeScreenRtpReportTypeSchema, timestamp: metric,
  kind: z.enum(['audio', 'video']).optional(), mediaType: z.enum(['audio', 'video']).optional(),
  active: z.boolean().optional(), powerEfficientEncoder: z.boolean().optional(),
  codecId: statsReference.optional(), mediaSourceId: statsReference.optional(), transportId: statsReference.optional(),
  selectedCandidatePairId: statsReference.optional(), trackIdentifier: reference.optional(), rid: reference.optional(),
  mimeType: statsText.optional(), sdpFmtpLine: statsText.optional(), encoderImplementation: statsText.optional(),
  decoderImplementation: statsText.optional(), qualityLimitationReason: z.enum(['none', 'cpu', 'bandwidth', 'other']).optional(),
  frameWidth: counter.optional(), frameHeight: counter.optional(), width: counter.optional(), height: counter.optional(),
  framesPerSecond: metric.optional(), bytesSent: counter.optional(), bytesReceived: counter.optional(),
  frames: counter.optional(), framesEncoded: counter.optional(), framesSent: counter.optional(),
  framesReceived: counter.optional(), framesDecoded: counter.optional(), framesDropped: counter.optional(),
  keyFramesEncoded: counter.optional(), packetsReceived: counter.optional(), packetsLost: z.number().int().safe().optional(),
  totalEncodeTime: metric.optional(), totalDecodeTime: metric.optional(), targetBitrate: metric.optional(),
  jitter: metric.optional(), jitterBufferDelay: metric.optional(), jitterBufferEmittedCount: counter.optional(),
  currentRoundTripTime: metric.optional(), availableOutgoingBitrate: metric.optional(),
});
export type NativeScreenRtpReport = z.infer<typeof nativeScreenRtpReportSchema>;

export const nativeScreenDecoderObservationSchema = z.object({
  sessionId: counter.positive(), completedCallbacks: counter, observedAtSteadyUs: counter,
  snapshotCopyMs: metric, clock: z.literal('process-steady-clock'), counterScope: z.literal('decoder-worker-lifetime'),
}).strict().refine(value => value.snapshotCopyMs * 1000 <= value.observedAtSteadyUs);
export type NativeScreenDecoderObservation = z.infer<typeof nativeScreenDecoderObservationSchema>;

export const nativeScreenEndpointDiagnosticsSchema = z.object({
  pipelineId: uuid, profile: nativeScreenVideoProfileSchema, readErrors: counter,
  rtp: z.array(z.object({
    id: reference, reports: z.array(nativeScreenRtpReportSchema).max(512),
  }).strict()).max(64),
  decoders: z.array(nativeScreenDecoderObservationSchema).max(64),
}).strict();
export type NativeScreenEndpointDiagnostics = z.infer<typeof nativeScreenEndpointDiagnosticsSchema>;

export type NativeScreenCommandResult =
  | { kind: 'ok' }
  | { kind: 'diagnostics-retired' }
  | { kind: 'retired-with-errors'; remoteAcknowledged: boolean; error: string }
  | { kind: 'capabilities'; capabilities: NativeScreenCapabilities }
  | { kind: 'encoding'; availability: ScreenEncodingAvailability }
  /** Armed source metadata, not evidence of active capture or native READY. */
  | { kind: 'source'; source: NativeScreenSource; encoding?: ScreenEncodingAvailability }
  | { kind: 'subscription'; subscriptionId: string; presentationId: string }
  | { kind: 'diagnostics'; sourceInstanceId: string; presentationId: string | null; viewers: number | null;
    endpoints: readonly NativeScreenEndpointDiagnostics[] }
  | { kind: 'stats'; publishers: readonly unknown[]; subscriptions: readonly unknown[] };

const request = callScope.extend({ requestId: uuid });
export const nativeScreenPreviewStateSchema = z.enum(['waiting', 'playing', 'paused', 'unavailable']);
export type NativeScreenPreviewState = z.infer<typeof nativeScreenPreviewStateSchema>;
/** Browser engines whose windows stop painting while other windows fully cover them. */
export const browserOcclusionEngineSchema = z.enum(['chromium', 'firefox']);
export type BrowserOcclusionEngine = z.infer<typeof browserOcclusionEngineSchema>;
export const nativeScreenEventSchema = z.discriminatedUnion('type', [
  request.extend({ type: z.literal('signal'), signal: nativeScreenSignalSchema }).strict(),
  request.extend({ type: z.literal('rpc'), method: nativeScreenRpcMethodSchema, payload: z.record(json).refine(isBoundedJson) }).strict(),
  request.extend({ type: z.literal('presentation-stop'), presentationId: uuid }).strict(),
  callScope.extend({
    type: z.literal('preview-state'), publisherSessionId: reference, shareId: screenShareIdSchema,
    sourceInstanceId: uuid, state: nativeScreenPreviewStateSchema,
  }).strict(),
  callScope.extend({
    type: z.literal('capture-fallback'), publisherSessionId: reference, shareId: screenShareIdSchema, sourceInstanceId: uuid,
  }).strict(),
  callScope.extend({
    type: z.literal('source-occlusion'), publisherSessionId: reference, shareId: screenShareIdSchema,
    sourceInstanceId: uuid, occluded: z.boolean(), engine: browserOcclusionEngineSchema,
  }).strict(),
  /** The selected window is minimized or hidden: the OS draws nothing, so capture pauses until it returns. */
  callScope.extend({
    type: z.literal('source-visibility'), publisherSessionId: reference, shareId: screenShareIdSchema,
    sourceInstanceId: uuid, hidden: z.boolean(),
  }).strict(),
  callScope.extend({
    type: z.literal('capture-mode'), publisherSessionId: reference, shareId: screenShareIdSchema,
    sourceInstanceId: uuid, presentationId: uuid, mode: nativeScreenCaptureModeSchema,
  }).strict(),
  callScope.extend({
    type: z.literal('state'), publisherSessionId: reference, shareId: screenShareIdSchema,
    sourceInstanceId: uuid,
    presentationId: uuid.optional(), state: z.enum(['connecting', 'playing', 'closed', 'unavailable']),
    reason: nativeScreenFailureSchema.optional(),
  }).strict(),
  callScope.extend({
    type: z.literal('error'), publisherSessionId: reference, shareId: screenShareIdSchema.optional(),
    sourceInstanceId: uuid.optional(),
    presentationId: uuid.optional(), reason: nativeScreenFailureSchema, message: z.string().min(1).max(4096),
    code: z.literal('ERR_SCREEN_CAPTURE_GAME_UNAVAILABLE').optional(),
    // The failures whose explanation is more useful than the one of `reason`.
    category: z.literal('encoder').optional(),
  }).strict(),
]);
export type NativeScreenEvent = z.infer<typeof nativeScreenEventSchema>;
export const nativeScreenReplySchema = z.discriminatedUnion('ok', [
  request.extend({ ok: z.literal(true), value: json }).strict(),
  request.extend({ ok: z.literal(false), error: z.string().min(1).max(4096) }).strict(),
]);
export type NativeScreenReply = z.infer<typeof nativeScreenReplySchema>;
export const nativeScreenPresentationSchema = z.object({
  presentationId: uuid, elementId: uuid,
}).strict();
export type NativeScreenPresentation = z.infer<typeof nativeScreenPresentationSchema>;
export interface NativeScreenPresentationSample {
  framesSubmitted: number;
  bridgeBusyDrops: number;
  presentedFrames: number | null;
  playbackStarted: boolean;
}

export const nativeScreenPreviewInfoSchema = callScope.extend({
  shareId: screenShareIdSchema, sourceInstanceId: uuid, presentationId: uuid,
}).strict();
export type NativeScreenPreviewInfo = z.infer<typeof nativeScreenPreviewInfoSchema>;
const textureBase64 = z.string().min(4).max(16384)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);
const textureDimension = z.number().int().positive().max(16384).multipleOf(2);
export function isNativeScreenPresentationId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
}
export const nativeScreenTexturePortInfoSchema = z.object({
  metadata: z.object({
    frameId: z.number().int().positive().safe(),
    timestampUs: z.number().int().min(-1).safe(),
    presentationId: z.string().refine(isNativeScreenPresentationId),
  }).strict(),
  transfer: z.object({
    pixelFormat: z.literal('nv12'),
    codedSize: z.object({ width: textureDimension, height: textureDimension }).strict(),
    visibleRect: z.object({
      x: z.number().int().nonnegative().max(16384).multipleOf(2),
      y: z.number().int().nonnegative().max(16384).multipleOf(2),
      width: textureDimension, height: textureDimension,
    }).strict(),
    timestamp: z.number().int().min(-1).safe(),
    transfer: textureBase64,
    syncToken: textureBase64.refine(value => value.length <= 128),
  }).strict(),
}).strict().refine(({ metadata, transfer }) => metadata.timestampUs === transfer.timestamp
  && transfer.visibleRect.x + transfer.visibleRect.width <= transfer.codedSize.width
  && transfer.visibleRect.y + transfer.visibleRect.height <= transfer.codedSize.height);
export type NativeScreenTexturePortInfo = z.infer<typeof nativeScreenTexturePortInfoSchema>;
export const nativeScreenTextureChannelInfoSchema = z.object({
  channelId: z.string().uuid(),
}).strict();
export type NativeScreenTextureChannelInfo = z.infer<typeof nativeScreenTextureChannelInfoSchema>;
const textureSequence = z.number().int().positive().safe();
export const nativeScreenTextureMessageSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('frame'), sequence: textureSequence, info: nativeScreenTexturePortInfoSchema }).strict(),
  z.object({ kind: z.literal('close') }).strict(),
]);
export const nativeScreenTextureReceiptSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('imported'), sequence: textureSequence,
    syncToken: textureBase64.refine(value => value.length <= 128) }).strict(),
  z.object({ kind: z.literal('retired'), sequence: textureSequence }).strict(),
  z.object({ kind: z.literal('error'), sequence: textureSequence, message: z.string().min(1).max(512) }).strict(),
  z.object({ kind: z.literal('drain') }).strict(),
  z.object({ kind: z.literal('closed') }).strict(),
]);
export const nativeScreenPreviewPacketSchema = z.object({
  type: z.literal('packet'), sequence: z.number().int().positive().safe(),
  pipelineId: uuid, video: nativeScreenVideoProfileSchema,
  codec: screenCodecSchema.optional(),
  timestampUs: z.number().int().positive().safe(), keyframe: z.boolean(),
  data: z.instanceof(Uint8Array).refine(value => value.byteLength > 0 && value.byteLength <= 4 * 1024 * 1024
    && value.buffer instanceof ArrayBuffer),
}).strict();
export const nativeScreenPreviewReceiptSchema = z.object({
  sequence: z.number().int().positive().safe(), rendered: z.boolean(), needsKeyframe: z.boolean(),
}).strict();
