const RATE = 48000;
export const SPEECH_BUFFER_MS = 160;
export const SPEECH_THRESHOLD = 0.5;
const PRE_ROLL = RATE * 0.128;
const RELEASE = RATE * 0.25;

/** A bounded, sample-clocked lookback. Permission changes discard it, rather than replaying old speech. */
export class SpeechGate {
  private readonly buffer = new Float32Array(RATE * SPEECH_BUFFER_MS / 1000);
  private position = 0;
  private samples = 0;
  private start = Infinity;
  private end = -Infinity;
  private holding = false;
  public active = false;

  public observe(probability: number, frameEnd: number): void {
    if (probability >= SPEECH_THRESHOLD || (this.holding && probability >= 0.35)) {
      const start = frameEnd - PRE_ROLL;
      this.start = start <= this.end ? Math.min(this.start, start) : start;
      this.end = frameEnd + RELEASE;
      this.holding = true;
    } else if (frameEnd >= this.end) {
      this.holding = false;
    }
  }

  public process(input: Float32Array): void {
    this.active = false;
    for (let i = 0; i < input.length; i++) {
      const previous = this.buffer[this.position];
      this.buffer[this.position] = input[i];
      const time = this.samples++ - this.buffer.length;
      input[i] = time >= this.start && time < this.end ? previous : 0;
      this.active ||= Math.abs(input[i]) > 10 ** (-127 / 20);
      this.position = (this.position + 1) % this.buffer.length;
    }
  }

  public reset(): void {
    this.buffer.fill(0);
    this.position = this.samples = 0;
    this.start = Infinity;
    this.end = -Infinity;
    this.holding = this.active = false;
  }
}

/** Silero's causal 48 -> 16 kHz input, keeping phase across render quanta and capture chunks. */
export class SpeechFrames {
  // Low-pass before decimation: high-frequency noise must not alias into Silero's speech band.
  private static readonly filter = (() => {
    const taps = Float32Array.from({ length: 61 }, (_, i) => {
      const x = (i - 30) / 3;
      return (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) / 3
        * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / 60));
    });
    const sum = taps.reduce((sum, tap) => sum + tap, 0);
    return taps.map(tap => tap / sum);
  })();
  private readonly history = new Float32Array(61);
  private position = 0;
  private readonly frame = new Float32Array(512);
  private size = 0;
  private phase = 0;
  private samples = 0;

  public push(input: Float32Array): Array<{ samples: Float32Array; end: number }> {
    const ready: Array<{ samples: Float32Array; end: number }> = [];
    for (const sample of input) {
      this.samples++;
      this.history[this.position] = sample;
      this.position = (this.position + 1) % this.history.length;
      if (++this.phase !== 3) continue;
      let filtered = 0;
      for (let i = 0; i < this.history.length; i++) {
        filtered += this.history[(this.position + i) % this.history.length] * SpeechFrames.filter[i];
      }
      this.frame[this.size++] = filtered;
      this.phase = 0;
      if (this.size === this.frame.length) {
        ready.push({ samples: this.frame.slice(), end: this.samples });
        this.size = 0;
      }
    }
    return ready;
  }

  public reset(): void {
    this.size = this.phase = this.samples = this.position = 0;
    this.history.fill(0);
    this.frame.fill(0);
  }
}
