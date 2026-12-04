import { SpeechFrames, SpeechGate } from './speechGate';
import type { SpeechPortMessage, SpeechWorkletControl, SpeechWorkletResponse } from './speechProtocol';

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof SmartSpeechGate): void;

class SmartSpeechGate extends AudioWorkletProcessor {
  private readonly gate = new SpeechGate();
  private readonly frames = new SpeechFrames();
  private detector: MessagePort | null = null;
  private permission = false;
  private epoch = 0;
  private clock = 0;
  private lastScore = 0;
  private active = false;
  private failed = false;
  private disposed = false;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<SpeechWorkletControl>) => {
      const request = event.data;
      if (request.type === 'connect') {
        this.detector = request.port;
        this.detector.onmessage = (event: MessageEvent<SpeechPortMessage>) => {
          const score = event.data;
          if (score.type === 'failed') this.fail(score.message);
          else if (score.type === 'score' && score.epoch === this.epoch) {
            this.lastScore = score.end;
            this.gate.observe(score.probability, score.end);
          }
        };
      } else if (request.type === 'permission') {
        this.permission = request.open;
        this.epoch = request.epoch;
        this.clock = this.lastScore = 0;
        this.frames.reset();
        this.gate.reset();
      } else {
        this.disposed = true;
        this.detector?.close();
        this.port.onmessage = null;
        this.port.close();
      }
    };
  }

  private fail(message: string): void {
    if (this.failed) return;
    this.failed = true;
    this.gate.reset();
    this.port.postMessage({ type: 'failed', message } satisfies SpeechWorkletResponse);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.disposed) return false;
    const output = outputs[0][0];
    const processed = inputs[0]?.[0];
    const raw = inputs[1]?.[0];
    if (!this.permission || this.failed || !raw || !processed) {
      output.fill(0);
    } else {
      this.clock += raw.length;
      for (const frame of this.frames.push(raw)) {
        this.detector?.postMessage({
          type: 'frame', ...frame, epoch: this.epoch,
        } satisfies SpeechPortMessage, [frame.samples.buffer]);
      }
      // A stalled detector must close the gate, never leave the last speech decision latched open.
      if (this.clock - this.lastScore > 48000 * 0.25) this.fail('Speech detection stopped responding');
      output.set(processed);
      this.gate.process(output);
      if (this.failed) output.fill(0);
    }
    const active = this.permission && !this.failed && this.gate.active;
    if (active !== this.active) {
      this.active = active;
      this.port.postMessage({ type: 'activity', active, epoch: this.epoch } satisfies SpeechWorkletResponse);
    }
    return true;
  }
}
registerProcessor('monky-speech-gate', SmartSpeechGate);
