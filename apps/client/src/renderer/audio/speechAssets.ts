import modelUrl from './silero/silero_vad.onnx?url';
import licenseUrl from './silero/LICENSE?url';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import moduleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';

export interface SpeechAssets {
  model: ArrayBuffer;
  wasm: string;
  mjs: string;
  /** Shipped alongside the model, including in offline builds. */
  license: string;
}

let loaded: Promise<SpeechAssets> | null = null;
export function loadSpeechAssets(): Promise<SpeechAssets> {
  loaded ??= (async () => {
    const response = await fetch(modelUrl, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Speech detection model could not be loaded (${response.status})`);
    return {
      model: await response.arrayBuffer(),
      wasm: new URL(wasmUrl, location.href).href,
      mjs: new URL(moduleUrl, location.href).href,
      license: new URL(licenseUrl, location.href).href,
    };
  })().catch(error => {
    loaded = null;
    throw error;
  });
  return loaded;
}
