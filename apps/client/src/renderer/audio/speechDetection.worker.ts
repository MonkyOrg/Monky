import { SileroSpeechDetector } from './SileroSpeechDetector';
import type { SpeechWorkerRequest, SpeechWorkerResponse, SpeechPortMessage } from './speechProtocol';

declare const self: {
  onmessage: (event: MessageEvent<SpeechWorkerRequest>) => void;
  postMessage(message: SpeechWorkerResponse): void;
};
let detector: SileroSpeechDetector | null = null;
let port: MessagePort | null = null;
let epoch = -1;
let busy = false;
let failed = false;
const queue: Array<Extract<SpeechPortMessage, { type: 'frame' }>> = [];

function fail(error: unknown): void {
  failed = true;
  queue.length = 0;
  const message = error instanceof Error ? error.message : String(error);
  port?.postMessage({ type: 'failed', message } satisfies SpeechPortMessage);
  self.postMessage({ type: 'failed', message });
}

async function pump(): Promise<void> {
  if (busy || !detector || failed) return;
  busy = true;
  try {
    while (queue.length && !failed) {
      const frame = queue.shift()!;
      if (epoch !== frame.epoch) {
        epoch = frame.epoch;
        detector.reset();
      }
      const probability = await detector.probability(frame.samples);
      if (probability !== null) port?.postMessage({
        type: 'score', probability, end: frame.end, epoch: frame.epoch,
      } satisfies SpeechPortMessage);
    }
  } catch (error) {
    fail(error);
  } finally {
    busy = false;
  }
}

self.onmessage = (event) => {
  const request = event.data;
  if (request.type === 'init') {
    void SileroSpeechDetector.create(request.assets).then(model => {
      detector = model;
      self.postMessage({ type: 'ready' });
    }, fail);
  } else {
    port = request.port;
    port.onmessage = (event: MessageEvent<SpeechPortMessage>) => {
      if (event.data.type !== 'frame' || failed) return;
      if (queue.length >= 8) {
        fail(new Error('Speech detection could not keep up with the microphone'));
        return;
      }
      queue.push(event.data);
      void pump();
    };
    port.onmessageerror = () => fail(new Error('Speech detection audio transfer failed'));
  }
};
