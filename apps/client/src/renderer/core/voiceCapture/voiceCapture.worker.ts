import {
  LinearResampler, SampleQueue, SampleTimeline, VOICE_BLOCK_SIZE, VOICE_CHUNK_SIZE, VOICE_SAMPLE_RATE, applyTransmitGain, downmix,
} from './audioFrames';
import type { SuppressionAssets, VoiceCaptureRequest, VoiceCaptureResponse } from './voiceCaptureProtocol';
import { SpeechFrames, SpeechGate } from '../../audio/speechGate';
import type { SileroSpeechDetector } from '../../audio/SileroSpeechDetector';
import type { SpeechAssets } from '../../audio/speechAssets';

declare const self: {
  addEventListener(type: 'message', listener: (event: MessageEvent<VoiceCaptureRequest>) => void): void;
  addEventListener(type: 'unhandledrejection', listener: (event: PromiseRejectionEvent) => void): void;
  postMessage(message: VoiceCaptureResponse): void;
  close(): void;
};

interface EngineOptions {
  processorOptions: { maxChannels: number; wasmBinary: ArrayBuffer };
}

/** The noise-suppression engines' AudioWorkletProcessor, as this worker drives it. */
interface EngineProcessor {
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  destroy(): void;
}

type EngineConstructor = new (options: EngineOptions) => EngineProcessor;

/**
 * The engines are AudioWorklet scripts. This scope provides what they use, so
 * the same scripts run here, paced by the microphone instead of by the
 * output device's audio clock.
 */
const engines = new Map<string, EngineConstructor>();
class WorkletProcessorScope {
  public readonly port = new MessageChannel().port1;
}
Object.assign(globalThis, {
  sampleRate: VOICE_SAMPLE_RATE,
  AudioWorkletProcessor: WorkletProcessorScope,
  registerProcessor: (name: string, processor: EngineConstructor) => engines.set(name, processor),
});

// Engines initialize their WebAssembly asynchronously and report failure only as an unhandled rejection.
const initializing = new Set<(reason: unknown) => void>();
self.addEventListener('unhandledrejection', (event) => {
  if (initializing.size === 0) return;
  event.preventDefault();
  for (const reject of initializing) reject(event.reason);
});

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Resolves once the engine assigned its WebAssembly processor, which it does after construction. */
function engineReady(engine: EngineProcessor): Promise<void> {
  return new Promise((resolve, reject) => {
    let processor: unknown;
    const settle = (error?: unknown) => {
      initializing.delete(fail);
      if (error === undefined) resolve();
      else reject(error);
    };
    const fail = (reason: unknown) => settle(reason ?? new Error('Noise suppression failed to start'));
    initializing.add(fail);
    Object.defineProperty(engine, 'processor', {
      configurable: true,
      get: () => processor,
      set: (value: unknown) => {
        processor = value;
        if (value) settle();
      },
    });
  });
}

class VoiceCaptureWorker {
  private reader: ReadableStreamDefaultReader<AudioData> | null = null;
  private output: WritableStreamDefaultWriter<AudioData> | null = null;
  private level: WritableStreamDefaultWriter<AudioData> | null = null;
  private levelBusy = false;
  private gain = 1;
  /** Where the voice gate is heading (1 transmits, 0 sends silence) and where the last chunk left it. */
  private gate = 1;
  private gateLevel = 1;
  private engine: EngineProcessor | null = null;
  private readonly prepared = new Map<number, EngineProcessor | null>();
  private readonly discarded = new Set<number>();
  private failed = false;
  private disposed = false;
  private speech: SileroSpeechDetector | null = null;
  private speechRequest = 0;
  private speechStarting = false;
  private speechActive = false;
  private epoch = 0;
  private activityEpoch = 0;
  private handling: Promise<void> = Promise.resolve();
  private readonly speechGate = new SpeechGate();
  private readonly speechFrames = new SpeechFrames();
  private raw = new SampleQueue();
  private resampler = new LinearResampler();
  private input = new SampleQueue();
  private processed = new SampleQueue();
  private readonly timeline = new SampleTimeline();
  private readonly block = new Float32Array(VOICE_BLOCK_SIZE);
  private readonly result = new Float32Array(VOICE_BLOCK_SIZE);

  public receive(request: VoiceCaptureRequest): void {
    if (this.disposed) return;
    switch (request.type) {
      case 'init':
        this.output = request.output.getWriter();
        this.level = request.level.getWriter();
        this.gain = request.gain;
        this.gate = this.gateLevel = request.gate ? 1 : 0;
        this.setInput(request.readable);
        return;
      case 'input':
        this.activityEpoch = request.epoch;
        this.setInput(request.readable);
        return;
      case 'prepare':
        void this.prepare(request.id, request.assets);
        return;
      case 'commit':
        this.commit(request.id);
        return;
      case 'discard':
        this.discard(request.id);
        return;
      case 'gain':
        this.gain = request.value;
        return;
      case 'speech':
        this.activityEpoch = request.epoch;
        void this.setSpeech(request.id, request.assets);
        return;
      case 'gate':
        this.activityEpoch = request.epoch;
        this.gate = request.open ? 1 : 0;
        this.resetSpeech();
        return;
      case 'dispose':
        this.dispose();
    }
  }

  private setInput(readable: ReadableStream<AudioData>): void {
    this.input = new SampleQueue();
    this.processed = new SampleQueue();
    this.resampler = new LinearResampler();
    this.resetSpeech();
    const previous = this.reader;
    const reader = readable.getReader();
    this.reader = reader;
    if (previous) void previous.cancel().catch(() => undefined);
    void this.pump(reader);
  }

  private async pump(reader: ReadableStreamDefaultReader<AudioData>): Promise<void> {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        if (this.reader !== reader || this.disposed) {
          value.close();
          return;
        }
        const handle = this.handling.then(() => {
          if (this.reader !== reader || this.disposed) value.close();
          else return this.handle(value);
        });
        this.handling = handle.catch(() => undefined);
        await handle;
      }
    } catch (error) {
      if (this.reader === reader && !this.disposed) this.fail(error);
    }
  }

  private async handle(frame: AudioData): Promise<void> {
    const frames = frame.numberOfFrames;
    const rate = frame.sampleRate;
    const capturedUntil = frame.timestamp + frames * 1e6 / rate;
    let samples: Float32Array;
    try {
      const planes: Float32Array[] = [];
      for (let plane = 0; plane < frame.numberOfChannels; plane++) {
        const data = new Float32Array(frames);
        frame.copyTo(data, { planeIndex: plane, format: 'f32-planar' });
        planes.push(data);
      }
      samples = downmix(planes, frames);
    } finally {
      frame.close();
    }
    const epoch = this.epoch;
    const normalized = this.resampler.process(samples, rate);
    this.input.push(normalized);
    if (this.speech) this.raw.push(normalized);
    while (this.input.take(this.block)) {
      if (this.failed) continue;
      try {
        this.result.fill(0);
        if (this.engine) this.engine.process([[this.block]], [[this.result]]);
        else this.result.set(this.block);
      } catch (error) {
        this.fail(error);
        continue;
      }
      this.processed.push(this.result);
    }
    if (!this.output) return;
    for (;;) {
      const voice = new Float32Array(VOICE_CHUNK_SIZE);
      if (!this.processed.take(voice)) return;
      const pending = voice.length + this.processed.length + this.input.length;
      const stamp = this.timeline.stamp(capturedUntil - pending * 1e6 / VOICE_SAMPLE_RATE, voice.length);
      this.writeLevel(voice, stamp);
      if (this.speech) {
        const raw = new Float32Array(VOICE_CHUNK_SIZE);
        if (this.raw.take(raw)) {
          for (const frame of this.speechFrames.push(raw)) {
            const detector: SileroSpeechDetector = this.speech;
            const timeout = setTimeout(() => this.fail(new Error('Speech detection stopped responding')), 250);
            let probability: number | null;
            try {
              probability = await detector.probability(frame.samples);
            } catch (error) {
              if (epoch === this.epoch && detector === this.speech) throw error;
              probability = null;
            } finally {
              clearTimeout(timeout);
            }
            if (epoch === this.epoch && detector === this.speech && probability !== null) {
              this.speechGate.observe(probability, frame.end);
            }
          }
        }
        if (epoch === this.epoch && this.gate !== 0) this.speechGate.process(voice);
        else voice.fill(0);
        this.setSpeechActivity(this.gate !== 0 && epoch === this.epoch && this.speechGate.active);
      }
      if (this.speechStarting || epoch !== this.epoch) voice.fill(0);
      applyTransmitGain(voice, this.gain, this.gateLevel, this.gate);
      this.gateLevel = this.gate;
      await this.output.write(audioData(voice, stamp));
    }
  }

  private resetSpeech(): void {
    this.epoch++;
    if (this.speech) {
      this.input = new SampleQueue();
      this.processed = new SampleQueue();
    }
    this.speechGate.reset();
    this.speechFrames.reset();
    this.speech?.reset();
    this.raw = new SampleQueue();
    this.setSpeechActivity(false);
  }

  private setSpeechActivity(active: boolean): void {
    if (active === this.speechActive) return;
    this.speechActive = active;
    self.postMessage({ type: 'speech-activity', active, epoch: this.activityEpoch });
  }

  private async setSpeech(id: number, assets: SpeechAssets | null): Promise<void> {
    this.speechRequest = id;
    this.speechStarting = assets !== null;
    const previous = this.speech;
    this.resetSpeech();
    this.speech = null;
    try {
      await previous?.dispose();
      const detector = assets ? await (await import('../../audio/SileroSpeechDetector')).SileroSpeechDetector.create(assets) : null;
      if (this.disposed || this.speechRequest !== id) {
        await detector?.dispose();
        return;
      }
      this.speech = detector;
      this.resetSpeech();
      this.speechStarting = false;
      this.failed = false;
      self.postMessage({ type: 'prepared', id });
    } catch (error) {
      if (!this.disposed && this.speechRequest === id) {
        self.postMessage({ type: 'prepare-failed', id, message: message(error) });
        this.fail(error);
      }
    }
  }

  /** The meter never holds back transmission: a chunk is dropped while the previous one is still being written. */
  private writeLevel(voice: Float32Array<ArrayBuffer>, timestamp: number): void {
    if (!this.level || this.levelBusy) return;
    this.levelBusy = true;
    this.level.write(audioData(voice.slice(), timestamp))
      .catch(() => undefined)
      .finally(() => { this.levelBusy = false; });
  }

  private async prepare(id: number, assets: SuppressionAssets | null): Promise<void> {
    let engine: EngineProcessor | null = null;
    try {
      if (assets) {
        await import(/* @vite-ignore */ assets.scriptUrl);
        const Engine = engines.get(`@sapphi-red/web-noise-suppressor/${assets.mode}`);
        if (!Engine) throw new Error(`Noise suppression engine ${assets.mode} did not register`);
        engine = new Engine({ processorOptions: { maxChannels: 1, wasmBinary: assets.wasmBinary } });
        await engineReady(engine);
      }
      if (this.disposed || this.discarded.delete(id)) {
        engine?.destroy();
        return;
      }
      this.prepared.set(id, engine);
      self.postMessage({ type: 'prepared', id });
    } catch (error) {
      engine?.destroy();
      this.discarded.delete(id);
      if (!this.disposed) self.postMessage({ type: 'prepare-failed', id, message: message(error) });
    }
  }

  private commit(id: number): void {
    if (!this.prepared.has(id)) return;
    const next = this.prepared.get(id) ?? null;
    this.prepared.delete(id);
    this.engine?.destroy();
    this.engine = next;
    this.failed = false;
  }

  private discard(id: number): void {
    if (!this.prepared.has(id)) {
      this.discarded.add(id);
      return;
    }
    this.prepared.get(id)?.destroy();
    this.prepared.delete(id);
  }

  private fail(error: unknown): void {
    if (this.failed) return;
    this.failed = true;
    this.resetSpeech();
    self.postMessage({ type: 'failed', message: message(error), speechRequest: this.speechRequest });
  }

  private dispose(): void {
    this.disposed = true;
    const reader = this.reader;
    this.reader = null;
    if (reader) void reader.cancel().catch(() => undefined);
    for (const writer of [this.output, this.level]) void writer?.close().catch(() => undefined);
    this.output = null;
    this.level = null;
    this.engine?.destroy();
    this.engine = null;
    this.speech?.reset();
    for (const engine of this.prepared.values()) engine?.destroy();
    this.prepared.clear();
    self.close();
  }
}

function audioData(data: Float32Array<ArrayBuffer>, timestamp: number): AudioData {
  return new AudioData({
    format: 'f32-planar', sampleRate: VOICE_SAMPLE_RATE, numberOfFrames: data.length, numberOfChannels: 1, timestamp, data,
  });
}

const worker = new VoiceCaptureWorker();
self.addEventListener('message', (event) => worker.receive(event.data));
