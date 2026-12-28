import type { SpeechAssets } from './speechAssets';

export type SpeechWorkerRequest =
  | { type: 'init'; assets: SpeechAssets }
  | { type: 'connect'; port: MessagePort };
export type SpeechWorkerResponse = { type: 'ready' } | { type: 'failed'; message: string };
export type SpeechPortMessage =
  | { type: 'frame'; samples: Float32Array; end: number; epoch: number }
  | { type: 'score'; probability: number; end: number; epoch: number }
  | { type: 'failed'; message: string };
export type SpeechWorkletControl =
  | { type: 'dispose' }
  | { type: 'connect'; port: MessagePort }
  | { type: 'permission'; open: boolean; epoch: number };
export type SpeechWorkletResponse = { type: 'activity'; active: boolean; epoch: number } | { type: 'failed'; message: string };
