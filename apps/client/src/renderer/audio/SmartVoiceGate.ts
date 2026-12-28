import SpeechWorker from './speechDetection.worker?worker';
import workletUrl from './speechGate.worklet?worker&url';
import { loadSpeechAssets } from './speechAssets';
import type { SpeechWorkerRequest, SpeechWorkerResponse, SpeechWorkletControl, SpeechWorkletResponse } from './speechProtocol';

/** A raw-input detector plus processed-output gate for the Web Audio fallback. */
export class SmartVoiceGate {
  public active = false;
  private destroyed = false;
  private failed = false;
  private epoch = 0;
  private constructor(public readonly node: AudioWorkletNode, private readonly worker: Worker) {}

  public static async validate(): Promise<void> {
    const worker = new SpeechWorker();
    try {
      await this.startWorker(worker);
    } finally {
      worker.terminate();
    }
  }

  private static async startWorker(worker: Worker): Promise<void> {
    const assets = await loadSpeechAssets();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Speech detector startup timed out')), 15000);
      const ready = (error?: Error): void => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      worker.onmessage = (event: MessageEvent<SpeechWorkerResponse>) => {
        if (event.data.type === 'ready') ready();
        else ready(new Error(event.data.message));
      };
      worker.onerror = (event) => {
        event.preventDefault();
        ready(new Error(event.message || 'Speech detector failed to start'));
      };
      worker.onmessageerror = () => ready(new Error('Speech detector initialization message failed'));
      worker.postMessage({ type: 'init', assets } satisfies SpeechWorkerRequest);
    });
  }

  public static async create(context: AudioContext, onFailure: () => void): Promise<SmartVoiceGate> {
    const worker = new SpeechWorker();
    try {
      await context.audioWorklet.addModule(workletUrl);
      await this.startWorker(worker);
      const node = new AudioWorkletNode(context, 'monky-speech-gate', {
        numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
      });
      const gate = new SmartVoiceGate(node, worker);
      const channel = new MessageChannel();
      node.port.postMessage({ type: 'connect', port: channel.port1 } satisfies SpeechWorkletControl, [channel.port1]);
      worker.postMessage({ type: 'connect', port: channel.port2 } satisfies SpeechWorkerRequest, [channel.port2]);
      const fail = (message: string): void => {
        if (gate.destroyed || gate.failed) return;
        gate.failed = true;
        console.warn('[SpeechDetection]', message);
        gate.setPermission(false);
        onFailure();
      };
      node.port.onmessage = (event: MessageEvent<SpeechWorkletResponse>) => {
        if (event.data.type === 'activity') {
          if (event.data.epoch === gate.epoch) gate.active = event.data.active;
        }
        else fail(event.data.message);
      };
      worker.onmessage = (event: MessageEvent<SpeechWorkerResponse>) => {
        if (event.data.type === 'failed') fail(event.data.message);
      };
      worker.onerror = event => { event.preventDefault(); fail(event.message); };
      worker.onmessageerror = () => fail('Speech detector message failed');
      node.onprocessorerror = () => fail('Speech gate processing failed');
      return gate;
    } catch (error) {
      worker.terminate();
      throw error;
    }
  }

  public setPermission(open: boolean): void {
    this.active = false;
    this.node.port.postMessage({ type: 'permission', open, epoch: ++this.epoch } satisfies SpeechWorkletControl);
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.active = false;
    this.worker.terminate();
    this.node.port.postMessage({ type: 'dispose' } satisfies SpeechWorkletControl);
    this.node.port.onmessage = null;
    this.node.disconnect();
  }
}
