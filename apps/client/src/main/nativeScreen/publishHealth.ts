import type {
  NativeScreenCaptureHealth, NativeScreenSenderHealth,
} from '@monky/screen-share';

/**
 * How a native screen share actually leaves this computer, from the counters the Windows capture host and
 * the encoded sender report every two seconds. Each cause leaves its own trace:
 * - the GPU busy with something else (a game): libobs renders canvas frames too late (`render-lag`);
 * - the encoder or the CPU falling behind: frames skipped before encoding (`encoder-lag`);
 * - fewer frames leaving than configured, whatever the cause (`low-fps`);
 * - viewers frozen until a keyframe: frames thrown away while waiting for one (`keyframe-wait`), and the
 *   RTC engine asking for recovery because frames reached it too late (`recovery`).
 * What the network allows (the congestion control's allocation) is logged next to them.
 *
 * Like the voice monitor, a bad reading has to repeat before it is logged and a good one before the share
 * is called recovered; a summary is logged every few minutes and when the pipeline closes.
 */

export type PublishQualityReason = 'render-lag' | 'encoder-lag' | 'low-fps' | 'keyframe-wait' | 'recovery';

export interface PublishQualityMetrics {
  /** Canvas frames rendered too late, in %. */
  readonly renderLagPct: number | null;
  /** Frames skipped before encoding, in %. */
  readonly encoderSkipPct: number | null;
  readonly encodedFps: number | null;
  /** Encoded frames thrown away while viewers waited for a keyframe, in %. */
  readonly keyframeWaitPct: number | null;
  readonly recoveries: number;
  readonly keyframeRequests: number;
  readonly allocationKbps: number | null;
  readonly settingsKbps: number;
}

export interface PublishHealthSample {
  readonly health: NativeScreenCaptureHealth;
  readonly sender: NativeScreenSenderHealth;
  readonly video: { readonly fps: number; readonly maxBitrateKbps: number };
}

export type PublishQualityLog = (message: string, data: Record<string, string | number | boolean | null | readonly string[]>,
  level: 'INFO' | 'WARN') => void;

/** Below this many frames in an interval, its ratios mean nothing. */
const MIN_FRAMES = 10;
const MIN_INTERVAL_MS = 500;
const LIMITS = { renderLagPct: 5, encoderSkipPct: 5, encodedFpsRatio: 0.8, keyframeWaitPct: 5 } as const;

type Worst = Omit<PublishQualityMetrics, 'settingsKbps' | 'keyframeRequests'>;

interface Episode { readonly since: number; readonly reasons: Set<PublishQualityReason>; worst: Worst }
interface Period {
  readonly since: number;
  samples: number;
  degradedSamples: number;
  episodes: number;
  readonly reasons: Map<PublishQualityReason, number>;
  worst: Worst | null;
}

const round = (value: number): number => Math.round(value * 10) / 10;
const ratio = (part: number, whole: number): number | null => whole >= MIN_FRAMES ? round(part / whole * 100) : null;

function worse(a: number | null, b: number | null, pick: (x: number, y: number) => number): number | null {
  if (a === null) return b;
  return b === null ? a : pick(a, b);
}

function mergeWorst(a: Worst | null, b: PublishQualityMetrics): Worst {
  return {
    renderLagPct: worse(a?.renderLagPct ?? null, b.renderLagPct, Math.max),
    encoderSkipPct: worse(a?.encoderSkipPct ?? null, b.encoderSkipPct, Math.max),
    encodedFps: worse(a?.encodedFps ?? null, b.encodedFps, Math.min),
    keyframeWaitPct: worse(a?.keyframeWaitPct ?? null, b.keyframeWaitPct, Math.max),
    recoveries: Math.max(a?.recoveries ?? 0, b.recoveries),
    allocationKbps: worse(a?.allocationKbps ?? null, b.allocationKbps, Math.min),
  };
}

/** What is wrong with one interval of a share configured for `targetFps`. */
export function publishQualityReasons(metrics: PublishQualityMetrics, targetFps: number): PublishQualityReason[] {
  const reasons: PublishQualityReason[] = [];
  const atLeast = (value: number | null, limit: number) => value !== null && value >= limit;
  if (atLeast(metrics.renderLagPct, LIMITS.renderLagPct)) reasons.push('render-lag');
  if (atLeast(metrics.encoderSkipPct, LIMITS.encoderSkipPct)) reasons.push('encoder-lag');
  if (metrics.encodedFps !== null && metrics.encodedFps < targetFps * LIMITS.encodedFpsRatio) reasons.push('low-fps');
  if (atLeast(metrics.keyframeWaitPct, LIMITS.keyframeWaitPct)) reasons.push('keyframe-wait');
  if (metrics.recoveries > 0) reasons.push('recovery');
  return reasons;
}

function flatten(worst: Worst | null): Record<string, number | null> {
  return worst ? { ...worst } : {};
}

export class PublishQualityMonitor {
  static DEGRADED_AFTER = 2;
  static RECOVERED_AFTER = 3;
  static SUMMARY_INTERVAL_MS = 10 * 60_000;

  private previous: { readonly at: number; readonly sample: PublishHealthSample } | null = null;
  private badStreak = 0;
  private goodStreak = 0;
  private streakWorst: Worst | null = null;
  private episode: Episode | null = null;
  private period: Period | null = null;
  private targetFps = 0;

  constructor(private readonly log: PublishQualityLog, private readonly now: () => number = () => Date.now()) {}

  /** Reads one report, logs what changed, and returns what the interval since the last one measured. */
  sample(sample: PublishHealthSample): PublishQualityMetrics | null {
    const now = this.now();
    const previous = this.previous;
    this.previous = { at: now, sample };
    this.targetFps = sample.video.fps;
    if (!previous) return null;
    const metrics = this.measure(previous.sample, sample, now - previous.at);
    if (!metrics) return null;
    const period = this.period ??= { since: now, samples: 0, degradedSamples: 0, episodes: 0, reasons: new Map(), worst: null };
    period.samples++;
    period.worst = mergeWorst(period.worst, metrics);
    const reasons = publishQualityReasons(metrics, sample.video.fps);
    if (reasons.length) {
      period.degradedSamples++;
      for (const reason of reasons) period.reasons.set(reason, (period.reasons.get(reason) ?? 0) + 1);
      this.badStreak++;
      this.goodStreak = 0;
      this.streakWorst = mergeWorst(this.streakWorst, metrics);
      if (this.episode) {
        for (const reason of reasons) this.episode.reasons.add(reason);
        this.episode.worst = mergeWorst(this.episode.worst, metrics);
      } else if (this.badStreak >= PublishQualityMonitor.DEGRADED_AFTER) {
        this.episode = { since: now, reasons: new Set(reasons), worst: this.streakWorst };
        period.episodes++;
        this.log('publish-quality degraded', { reasons, ...metrics, targetFps: sample.video.fps,
          maxBitrateKbps: sample.video.maxBitrateKbps }, 'WARN');
      }
    } else {
      this.goodStreak++;
      this.badStreak = 0;
      this.streakWorst = null;
      if (this.episode && this.goodStreak >= PublishQualityMonitor.RECOVERED_AFTER) {
        this.log('publish-quality recovered', this.describeEpisode(this.episode, now), 'INFO');
        this.episode = null;
      }
    }
    if (now - period.since >= PublishQualityMonitor.SUMMARY_INTERVAL_MS) {
      this.logSummary(period, now);
      this.period = null;
    }
    return metrics;
  }

  /** The pipeline closed: logs what is open and forgets everything. Idempotent. */
  reset(): void {
    const now = this.now();
    if (this.episode) this.log('publish-quality still degraded when the pipeline closed',
      this.describeEpisode(this.episode, now), 'INFO');
    if (this.period?.samples) this.logSummary(this.period, now);
    this.previous = null;
    this.badStreak = 0;
    this.goodStreak = 0;
    this.streakWorst = null;
    this.episode = null;
    this.period = null;
  }

  private describeEpisode(episode: Episode, now: number): Record<string, number | null | readonly string[]> {
    return { durationMs: now - episode.since, reasons: [...episode.reasons], ...flatten(episode.worst) };
  }

  private logSummary(period: Period, now: number): void {
    this.log('publish-quality summary', {
      periodMs: now - period.since, samples: period.samples, degradedSamples: period.degradedSamples,
      episodes: period.episodes, targetFps: this.targetFps,
      reasons: [...period.reasons].map(([reason, count]) => `${reason}:${count}`), ...flatten(period.worst),
    }, 'INFO');
  }

  private measure(before: PublishHealthSample, after: PublishHealthSample, elapsedMs: number): PublishQualityMetrics | null {
    const rendered = after.health.obsTotalFrames - before.health.obsTotalFrames;
    const lagged = after.health.obsLaggedFrames - before.health.obsLaggedFrames;
    const delivered = after.health.encoderTotalFrames - before.health.encoderTotalFrames;
    const skipped = after.health.encoderSkippedFrames - before.health.encoderSkippedFrames;
    const encoded = after.health.outputPackets - before.health.outputPackets;
    const observed = after.sender.observed - before.sender.observed;
    const waited = after.sender.awaitingIdr - before.sender.awaitingIdr;
    const recoveries = after.sender.nativeRecoveryRequests - before.sender.nativeRecoveryRequests;
    const keyframeRequests = after.sender.keyframeRequests - before.sender.keyframeRequests;
    const pausedPackets = after.sender.sourcePausedPackets - before.sender.sourcePausedPackets;
    // A restarted host (Game Capture falling back) starts its counters over: that interval says nothing.
    if (Math.min(rendered, lagged, delivered, skipped, encoded, observed, waited, recoveries, keyframeRequests,
      pausedPackets) < 0 || elapsedMs < MIN_INTERVAL_MS) return null;
    // A hidden or minimized source sends nothing on purpose.
    if (after.sender.capturePaused || after.sender.paused || pausedPackets > 0) return null;
    return {
      renderLagPct: ratio(lagged, rendered),
      encoderSkipPct: ratio(skipped, delivered),
      encodedFps: rendered >= MIN_FRAMES ? round(encoded / (elapsedMs / 1000)) : null,
      keyframeWaitPct: ratio(waited, observed),
      recoveries,
      keyframeRequests,
      allocationKbps: after.sender.allocationKbps,
      settingsKbps: after.sender.settingsKbps,
    };
  }
}
