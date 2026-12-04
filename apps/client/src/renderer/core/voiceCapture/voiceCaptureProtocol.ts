import type { WorkletNoiseSuppressionMode } from '../../utils/audioPreferences';
import type { SpeechAssets } from '../../audio/speechAssets';

/** Assets of one noise-suppression engine, loaded by the window and run inside the worker. */
export interface SuppressionAssets {
  mode: WorkletNoiseSuppressionMode;
  scriptUrl: string;
  wasmBinary: ArrayBuffer;
}

export type VoiceCaptureRequest =
  // `output` carries the transmitted voice; `level` the same voice before the volume, for the meter.
  // `gate` is whether the voice is transmitted at start (voice activity closes it in silence).
  | { type: 'init'; readable: ReadableStream<AudioData>; output: WritableStream<AudioData>; level: WritableStream<AudioData>; gain: number; gate: boolean }
  | { type: 'input'; readable: ReadableStream<AudioData>; epoch: number }
  // `assets: null` prepares direct passthrough (browser suppression or none).
  | { type: 'prepare'; id: number; assets: SuppressionAssets | null }
  | { type: 'commit'; id: number }
  | { type: 'discard'; id: number }
  | { type: 'gain'; value: number }
  | { type: 'speech'; id: number; assets: SpeechAssets | null; epoch: number }
  | { type: 'gate'; open: boolean; epoch: number }
  | { type: 'dispose' };

export type VoiceCaptureResponse =
  | { type: 'speech-activity'; active: boolean; epoch: number }
  | { type: 'prepared'; id: number }
  | { type: 'prepare-failed'; id: number; message: string }
  | { type: 'failed'; message: string; speechRequest: number };
