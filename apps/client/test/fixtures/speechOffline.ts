import SpeechWorker from '../../src/renderer/audio/speechDetection.worker?worker';
import { loadSpeechAssets } from '../../src/renderer/audio/speechAssets';
import type { SpeechPortMessage, SpeechWorkerRequest, SpeechWorkerResponse } from '../../src/renderer/audio/speechProtocol';

declare global {
  interface Window { speechOfflineReady: Promise<number>; }
}

window.speechOfflineReady = (async () => {
  const worker = new SpeechWorker();
  const channel = new MessageChannel();
  try {
    const assets = await loadSpeechAssets();
    await new Promise<void>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<SpeechWorkerResponse>) => {
        if (event.data.type === 'ready') resolve();
        else reject(new Error(event.data.message));
      };
      worker.onerror = event => reject(new Error(event.message));
      worker.postMessage({ type: 'init', assets } satisfies SpeechWorkerRequest);
    });
    const probability = new Promise<number>((resolve, reject) => {
      channel.port1.onmessage = (event: MessageEvent<SpeechPortMessage>) => {
        if (event.data.type === 'failed') reject(new Error(event.data.message));
        if (event.data.type === 'score') resolve(event.data.probability);
      };
    });
    worker.postMessage({ type: 'connect', port: channel.port2 } satisfies SpeechWorkerRequest, [channel.port2]);
    channel.port1.postMessage({ type: 'frame', samples: new Float32Array(512), end: 1536, epoch: 0 } satisfies SpeechPortMessage);
    return await probability;
  } finally {
    channel.port1.close();
    worker.terminate();
  }
})();
