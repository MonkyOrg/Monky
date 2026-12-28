/**
 * Voice activity on the phone. The desktop analyses its microphone in an audio
 * graph; the phone has none, so it reads WebRTC's own measure of what the
 * microphone hears: the `media-source` stats of the call's sender, taken before
 * the track is muted. Speaking then lights the person's ring and, with an open
 * microphone, opens what is sent, as the desktop's gate does.
 *
 * The threshold follows the room: speech stands well above the quietest moment
 * of the last seconds (the floor), and above a minimum so silence never counts.
 */

/** How often the level is read: often enough not to cut the first syllable, rare enough for the bridge. */
export const VOICE_POLL_MS = 50;
/** The quietest level that may count as speech (-40 dBFS): the call's gain control raises speech far above it. */
export const MIN_SPEECH_LEVEL = 0.01;
/** Speech is at least this many times louder than the room's floor (12 dB). */
export const SPEECH_OVER_FLOOR = 4;
/** The floor is the quietest level of this last span: every pause between words reaches it. */
export const FLOOR_WINDOW_MS = 4000;
/** Silence before the voice is considered over: word endings and short pauses stay in. */
export const VOICE_RELEASE_MS = 300;

/** What WebRTC has accumulated for the microphone: squared level × seconds, and seconds. */
export interface EnergyReading {
  energy: number;
  duration: number;
}

/** The microphone's accumulated energy in a sender's stats, or null when they don't carry it. */
export function microphoneEnergy(reports: Iterable<unknown>): EnergyReading | null {
  for (const report of reports) {
    if (typeof report !== 'object' || report === null) continue;
    if (Reflect.get(report, 'type') !== 'media-source' || Reflect.get(report, 'kind') !== 'audio') continue;
    const energy: unknown = Reflect.get(report, 'totalAudioEnergy');
    const duration: unknown = Reflect.get(report, 'totalSamplesDuration');
    if (typeof energy === 'number' && typeof duration === 'number' && Number.isFinite(energy) && Number.isFinite(duration)) {
      return { energy, duration };
    }
  }
  return null;
}

/** The level heard between two readings (0 to 1), or null when they don't span any time. */
export function levelBetween(previous: EnergyReading, next: EnergyReading): number | null {
  const duration = next.duration - previous.duration;
  const energy = next.energy - previous.energy;
  if (!(duration > 0) || !(energy >= 0)) return null;
  return Math.sqrt(energy / duration);
}

/** Decides, level after level, whether the person is speaking. */
export class VoiceActivityDetector {
  private levels: Array<{ at: number; level: number }> = [];
  private lastVoice = Number.NEGATIVE_INFINITY;
  private active = false;

  public update(level: number, now: number): boolean {
    this.levels.push({ at: now, level });
    while (this.levels.length > 1 && this.levels[0].at <= now - FLOOR_WINDOW_MS) this.levels.shift();
    let floor = level;
    for (const entry of this.levels) if (entry.level < floor) floor = entry.level;
    if (level > Math.max(MIN_SPEECH_LEVEL, floor * SPEECH_OVER_FLOOR)) {
      this.lastVoice = now;
      this.active = true;
    } else if (now - this.lastVoice >= VOICE_RELEASE_MS) {
      this.active = false;
    }
    return this.active;
  }

  public reset(): void {
    this.levels = [];
    this.lastVoice = Number.NEGATIVE_INFINITY;
    this.active = false;
  }
}
