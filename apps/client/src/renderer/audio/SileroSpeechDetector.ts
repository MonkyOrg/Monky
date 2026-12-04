import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import type { SpeechAssets } from './speechAssets';

/** One local, recurrent Silero session per microphone. No microphone data leaves this worker. */
export class SileroSpeechDetector {
  private readonly context = new Float32Array(64);
  private readonly state = new Float32Array(256);
  private generation = 0;
  private disposed = false;
  private inFlight: Promise<InferenceSession.ReturnType> | null = null;

  private constructor(private readonly session: InferenceSession) {}

  public static async create(assets: SpeechAssets): Promise<SileroSpeechDetector> {
    env.wasm.numThreads = 1;
    env.wasm.proxy = false;
    env.wasm.wasmPaths = { wasm: assets.wasm, mjs: assets.mjs };
    const session = await InferenceSession.create(assets.model, { executionProviders: ['wasm'] });
    if (!['input', 'state', 'sr'].every(name => session.inputNames.includes(name))
      || !['output', 'stateN'].every(name => session.outputNames.includes(name))) {
      await session.release();
      throw new Error('Unexpected speech detection model contract');
    }
    return new SileroSpeechDetector(session);
  }

  public async probability(frame: Float32Array): Promise<number | null> {
    if (this.disposed) throw new Error('Speech detector was disposed');
    if (frame.length !== 512) throw new Error('Speech detector requires a 32 ms frame at 16 kHz');
    const generation = this.generation;
    const input = new Float32Array(576);
    input.set(this.context);
    input.set(frame, 64);
    const feeds = {
      input: new Tensor('float32', input, [1, 576]),
      state: new Tensor('float32', this.state.slice(), [2, 1, 128]),
      sr: new Tensor('int64', new BigInt64Array([16000n]), []),
    };
    let results: InferenceSession.ReturnType | undefined;
    try {
      this.inFlight = this.session.run(feeds);
      results = await this.inFlight;
      if (generation !== this.generation || this.disposed) return null;
      const probability = results.output?.data[0];
      const state = results.stateN?.data;
      if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1
        || !(state instanceof Float32Array) || state.length !== this.state.length) {
        throw new Error('Invalid speech detection result');
      }
      this.context.set(frame.subarray(448));
      this.state.set(state);
      return probability;
    } finally {
      this.inFlight = null;
      Object.values(feeds).forEach(tensor => tensor.dispose());
      if (results) Object.values(results).forEach(tensor => tensor.dispose());
    }
  }

  public reset(): void {
    this.generation++;
    this.state.fill(0);
    this.context.fill(0);
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
    await this.inFlight?.catch(error => console.warn('[SpeechDetection] Pending inference failed during disposal:', error));
    await this.session.release();
  }
}
