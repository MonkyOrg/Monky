import { readNumber, readString, records, type StatsRecord } from './rtcStats';
import type { CallStatsSample } from './voiceQuality';

export interface VoicePlaybackSnapshot {
  readonly peerSessionId: string;
  readonly trackId: string | null;
  readonly trackState: string | null;
  readonly trackMuted: boolean | null;
  readonly trackEnabled: boolean | null;
  readonly elementConnected: boolean;
  readonly decoderMuted: boolean | null;
  readonly paused: boolean | null;
  readonly readyState: number | null;
  readonly playbackTime: number | null;
  readonly contextState: string | null;
  readonly output: 'default' | 'selected' | 'silent' | 'unavailable';
  readonly gain: number | null;
  readonly deafened: boolean;
  readonly senderMuted: boolean;
  readonly preGainLevel: number | null;
  readonly preGainSampleAgeMs: number | null;
}

interface ReceptionHistory {
  readonly since: number;
  trackId: string | null;
  counters: StatsRecord | null;
  playbackTime: number | null;
  playbackProgressAt: number;
  lastPacketsAt: number | null;
  signature: string | null;
  loggedAt: number | null;
}

const COUNTERS = ['packetsReceived', 'bytesReceived', 'totalSamplesReceived', 'concealedSamples', 'totalAudioEnergy'] as const;

/** Uses the call's existing stats and VAD readings; never polls or creates audio nodes. */
export class VoiceReceptionMonitor {
  static STARTUP_GRACE_MS = 6000;
  /** One batched entry per minute at most, regardless of roster size or state flapping. */
  static MIN_LOG_INTERVAL_MS = 60_000;
  static SUMMARY_INTERVAL_MS = 10 * 60_000;
  static INACTIVE_AFTER_MS = 30_000;

  private readonly peers = new Map<string, ReceptionHistory>();
  private lastLogAt = -Infinity;

  constructor(
    private readonly log: (data: Record<string, unknown>) => void,
    private readonly context: () => Record<string, unknown>,
    private readonly now: () => number = () => Date.now(),
  ) {}

  sample(sample: CallStatsSample, playback: readonly VoicePlaybackSnapshot[]): void {
    if (!playback.length) {
      this.peers.clear();
      return;
    }
    const now = this.now();
    const inbound = new Map<string, StatsRecord>();
    for (const { stats, senderOf } of sample.links) {
      for (const record of records(stats, 'inbound-rtp')) {
        if (record.kind !== 'audio' && record.mediaType !== 'audio') continue;
        const trackId = readString(record, 'trackIdentifier');
        const peer = trackId ? senderOf(trackId) : null;
        if (peer && trackId) inbound.set(`${peer}\u0000${trackId}`, record);
      }
    }

    const present = new Set<string>();
    const changed: Array<Record<string, unknown>> = [];
    const committed: Array<{ history: ReceptionHistory; signature: string }> = [];
    const canLog = now - this.lastLogAt >= VoiceReceptionMonitor.MIN_LOG_INTERVAL_MS;
    for (const state of playback) {
      const peer = state.peerSessionId;
      present.add(peer);
      let history = this.peers.get(peer);
      if (!history) {
        history = { since: now, trackId: state.trackId, counters: null, playbackTime: null, playbackProgressAt: now,
          lastPacketsAt: null, signature: null, loggedAt: null };
        this.peers.set(peer, history);
      }
      if (history.trackId !== state.trackId) {
        history.trackId = state.trackId;
        history.counters = null;
        history.playbackTime = null;
        history.playbackProgressAt = now;
        history.lastPacketsAt = null;
      }
      const record = state.trackId ? inbound.get(`${peer}\u0000${state.trackId}`) ?? null : null;
      const previous = history.counters;
      const sameCounter = record && previous && readString(record, 'id') === readString(previous, 'id');
      const delta: Record<string, number | null> = {};
      for (const key of COUNTERS) {
        const current = record && readNumber(record, key);
        const before = sameCounter && previous ? readNumber(previous, key) : null;
        delta[key] = current !== null && before !== null && current >= before ? current - before : null;
      }
      const packets = record ? readNumber(record, 'packetsReceived') : null;
      if (!sameCounter || (packets !== null && previous
        && packets < (readNumber(previous, 'packetsReceived') ?? 0))) history.lastPacketsAt = null;
      if ((delta.packetsReceived ?? 0) > 0) history.lastPacketsAt = now;
      const lastPacketAgeMs = history.lastPacketsAt === null ? null : now - history.lastPacketsAt;
      const inboundInactive = lastPacketAgeMs === null ? null : lastPacketAgeMs >= VoiceReceptionMonitor.INACTIVE_AFTER_MS;
      const playbackAdvanced = state.playbackTime !== null && history.playbackTime !== null
        ? state.playbackTime > history.playbackTime : null;
      if (playbackAdvanced || history.playbackTime === null) history.playbackProgressAt = now;
      const playbackStalled = state.playbackTime === null ? null
        : now - history.playbackProgressAt >= VoiceReceptionMonitor.INACTIVE_AFTER_MS;
      // Packet counters and speech levels are evidence, not state transitions: DTX and
      // the listener's silent decoder can report zero during a perfectly healthy call.
      const signature = JSON.stringify([
        state.trackId, state.trackState, state.trackMuted, state.trackEnabled,
        state.elementConnected, state.decoderMuted, state.paused, state.readyState, state.contextState, state.output,
        state.gain, state.deafened, state.senderMuted, record !== null, packets !== null && packets > 0,
        inboundInactive, playbackStalled,
      ]);
      if (canLog && now - history.since >= VoiceReceptionMonitor.STARTUP_GRACE_MS
        && (signature !== history.signature || (history.loggedAt !== null
          && now - history.loggedAt >= VoiceReceptionMonitor.SUMMARY_INTERVAL_MS))) {
        changed.push({
          ...state,
          reason: history.signature === null ? 'initial' : signature !== history.signature ? 'changed' : 'summary',
          rtp: {
            available: record !== null, packetsReceived: packets,
            intervalMs: record && previous && sameCounter
              ? this.difference(record, previous, 'timestamp') : null,
            delta,
            lastPacketAgeMs, inactive: inboundInactive,
          },
          playbackAdvanced, playbackStalled,
        });
        committed.push({ history, signature });
      }
      // Keep only the counters we need, not the browser's entire stats report.
      history.counters = record ? Object.fromEntries(
        ['id', 'timestamp', ...COUNTERS].map(key => [key, record[key]]),
      ) : null;
      history.playbackTime = state.playbackTime;
    }
    for (const peer of this.peers.keys()) if (!present.has(peer)) this.peers.delete(peer);
    if (!changed.length) return;
    this.log({ ...this.context(), peers: changed });
    this.lastLogAt = now;
    for (const { history, signature } of committed) {
      history.signature = signature;
      history.loggedAt = now;
    }
  }

  reset(): void {
    this.peers.clear();
    this.lastLogAt = -Infinity;
  }

  private difference(current: StatsRecord, previous: StatsRecord, key: string): number | null {
    const value = readNumber(current, key);
    const before = readNumber(previous, key);
    return value !== null && before !== null && value >= before ? value - before : null;
  }
}
