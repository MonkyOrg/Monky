import VoiceCaptureWorker from './voiceCapture.worker?worker';
import { VOICE_SAMPLE_RATE } from './audioFrames';
import type { VoiceCaptureRequest, VoiceCaptureResponse } from './voiceCaptureProtocol';
import {
  createNoiseSuppressor, destroyNoiseSuppressor, loadNoiseSuppressorAssets, type NoiseSuppressorNode,
} from '../NoiseSuppression';
import type { NoiseSuppressionMode, WorkletNoiseSuppressionMode } from '../../utils/audioPreferences';
import { loadSpeechAssets } from '../../audio/speechAssets';
import { SmartVoiceGate } from '../../audio/SmartVoiceGate';

declare const MediaStreamTrackProcessor: {
  new(options: { track: MediaStreamTrack }): { readable: ReadableStream<AudioData> };
} | undefined;

declare const MediaStreamTrackGenerator: {
  new(options: { kind: 'audio' }): MediaStreamTrack & { readonly writable: WritableStream<AudioData> };
} | undefined;

/** A noise-suppression engine loaded and ready, not yet carrying the voice. */
export interface PreparedSuppression {
  commit(): void;
  cancel(): void;
}

/**
 * Microphone processing: noise suppression, input volume and the level meter.
 * `output` is the stable track sent to calls; `analyser` reads the voice before the volume.
 */
export interface MicrophoneChain {
  readonly pipeline: 'worker' | 'webaudio';
  readonly context: AudioContext;
  readonly analyser: AnalyserNode;
  readonly output: MediaStream;
  /** The engine processing the voice, or null for browser suppression or none. */
  readonly suppression: WorkletNoiseSuppressionMode | null;
  readonly speechActive: boolean;
  setSpeechDetection(enabled: boolean): Promise<void>;
  start(mode: NoiseSuppressionMode): Promise<void>;
  setInput(stream: MediaStream): void;
  prepareSuppression(mode: NoiseSuppressionMode): Promise<PreparedSuppression>;
  setVolume(volume: number): void;
  /** Voice activity: whether `output` carries the voice or silence. The analyser always hears the voice. */
  setGate(open: boolean): void;
  destroy(): void;
}

interface ChainOptions {
  volume: number;
  /** Whether the voice is transmitted from the start. */
  gate: boolean;
  onFailure: () => void;
  speechDetection?: boolean;
}

function engineMode(mode: NoiseSuppressionMode): WorkletNoiseSuppressionMode | null {
  return mode === 'browser' || mode === 'off' ? null : mode;
}

function cancelled(): DOMException {
  return new DOMException('Microphone processing was cancelled', 'AbortError');
}

function audioTrack(stream: MediaStream): MediaStreamTrack {
  const track = stream.getAudioTracks()[0];
  if (!track) throw new Error('Microphone stream has no audio track');
  return track;
}

function createMeter(): { context: AudioContext; analyser: AnalyserNode } {
  const context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE });
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.25;
  return { context, analyser };
}

function settleOnce(action: () => void): () => void {
  let settled = false;
  return () => {
    if (settled) return;
    settled = true;
    action();
  };
}

/**
 * Processes the voice in a worker paced by the microphone itself. An
 * AudioContext follows the output device's clock instead: when that clock runs
 * slow, Web Audio drops microphone samples and the voice arrives late,
 * robotic and cut. Only the level meter still uses an AudioContext.
 */
class WorkerMicrophoneChain implements MicrophoneChain {
  public readonly pipeline = 'worker';
  public readonly context: AudioContext;
  public readonly analyser: AnalyserNode;
  public readonly output: MediaStream;
  public suppression: WorkletNoiseSuppressionMode | null = null;
  private readonly worker: Worker;
  private readonly transmitted: MediaStreamTrack;
  private readonly level: MediaStreamTrack;
  private readonly levelSource: MediaStreamAudioSourceNode;
  private readonly pending = new Map<number, { resolve: () => void; reject: (error: unknown) => void }>();
  private nextPreparation = 0;
  private gateOpen: boolean;
  private destroyed = false;
  public speechActive = false;
  private speechGeneration = 0;
  private pendingSpeechPreparation: number | null = null;
  private activityEpoch = 0;
  private latestSpeechRequest = 0;

  public constructor(raw: MediaStream, private readonly options: ChainOptions) {
    if (typeof MediaStreamTrackProcessor !== 'function' || typeof MediaStreamTrackGenerator !== 'function') {
      throw new Error('Worker microphone processing is unavailable');
    }
    this.gateOpen = options.gate;
    const transmitted = new MediaStreamTrackGenerator({ kind: 'audio' });
    const level = new MediaStreamTrackGenerator({ kind: 'audio' });
    let worker: Worker | null = null;
    try {
      const { readable } = new MediaStreamTrackProcessor({ track: audioTrack(raw) });
      worker = new VoiceCaptureWorker();
      const init: VoiceCaptureRequest = {
        type: 'init', readable, output: transmitted.writable, level: level.writable, gain: options.volume / 100, gate: options.gate,
      };
      worker.postMessage(init, [readable, transmitted.writable, level.writable]);
    } catch (error) {
      worker?.terminate();
      transmitted.stop();
      level.stop();
      throw error;
    }
    this.worker = worker;
    this.worker.onmessage = (event: MessageEvent<VoiceCaptureResponse>) => this.receive(event.data);
    this.worker.onerror = (event) => {
      event.preventDefault();
      this.crash(new Error(event.message || 'Microphone processing worker failed'));
    };
    this.worker.onmessageerror = () => this.crash(new Error('Microphone processing message failed'));
    this.transmitted = transmitted;
    this.level = level;
    this.output = new MediaStream([transmitted]);
    ({ context: this.context, analyser: this.analyser } = createMeter());
    this.levelSource = this.context.createMediaStreamSource(new MediaStream([level]));
    this.levelSource.connect(this.analyser);
  }

  public async start(mode: NoiseSuppressionMode): Promise<void> {
    // The meter must not hold back transmission when the output device is slow or stuck.
    void this.context.resume().catch(() => undefined);
    (await this.prepareSuppression(mode)).commit();
    if (this.options.speechDetection) await this.setSpeechDetection(true);
  }

  public async setSpeechDetection(enabled: boolean): Promise<void> {
    const generation = ++this.speechGeneration;
    if (this.pendingSpeechPreparation !== null) {
      this.pending.get(this.pendingSpeechPreparation)?.reject(cancelled());
      this.pending.delete(this.pendingSpeechPreparation);
      this.pendingSpeechPreparation = null;
    }
    const assets = enabled ? await loadSpeechAssets() : null;
    if (this.destroyed || generation !== this.speechGeneration) throw cancelled();
    const id = ++this.nextPreparation;
    this.pendingSpeechPreparation = id;
    this.latestSpeechRequest = id;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        timeout = setTimeout(() => {
          this.pending.delete(id);
          const error = new Error('Speech detection configuration timed out');
          this.crash(error);
          reject(error);
        }, 15000);
        this.pending.set(id, { resolve, reject });
        try { this.send({ type: 'speech', id, assets, epoch: ++this.activityEpoch }); }
        catch (error) { this.pending.delete(id); reject(error); }
      });
    } finally {
      clearTimeout(timeout);
      if (this.pendingSpeechPreparation === id) this.pendingSpeechPreparation = null;
    }
    if (this.destroyed || generation !== this.speechGeneration) throw cancelled();
  }

  public setInput(stream: MediaStream): void {
    if (this.destroyed) throw cancelled();
    const { readable } = new MediaStreamTrackProcessor!({ track: audioTrack(stream) });
    this.speechActive = false;
    this.send({ type: 'input', readable, epoch: ++this.activityEpoch }, [readable]);
  }

  public async prepareSuppression(mode: NoiseSuppressionMode): Promise<PreparedSuppression> {
    if (this.destroyed) throw cancelled();
    const assets = await loadNoiseSuppressorAssets(mode);
    if (this.destroyed) throw cancelled();
    const id = ++this.nextPreparation;
    await new Promise<void>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.send({ type: 'prepare', id, assets });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
    return {
      commit: settleOnce(() => {
        if (this.destroyed) return;
        this.send({ type: 'commit', id });
        this.suppression = engineMode(mode);
      }),
      cancel: settleOnce(() => {
        if (!this.destroyed) this.send({ type: 'discard', id });
      }),
    };
  }

  public setVolume(volume: number): void {
    if (!this.destroyed) this.send({ type: 'gain', value: volume / 100 });
  }

  public setGate(open: boolean): void {
    if (this.destroyed || this.gateOpen === open) return;
    this.gateOpen = open;
    this.speechActive = false;
    this.send({ type: 'gate', open, epoch: ++this.activityEpoch });
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.rejectPending(cancelled());
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.onmessageerror = null;
    this.worker.terminate();
    this.transmitted.stop();
    this.level.stop();
    this.levelSource.disconnect();
    this.analyser.disconnect();
    if (this.context.state !== 'closed') this.context.close().catch(() => undefined);
  }

  private send(request: VoiceCaptureRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(request, transfer);
  }

  private receive(response: VoiceCaptureResponse): void {
    if (this.destroyed) return;
    switch (response.type) {
      case 'speech-activity':
        if (response.epoch === this.activityEpoch) this.speechActive = response.active;
        return;
      case 'prepared': {
        const pending = this.pending.get(response.id);
        this.pending.delete(response.id);
        pending?.resolve();
        return;
      }
      case 'prepare-failed': {
        const pending = this.pending.get(response.id);
        this.pending.delete(response.id);
        pending?.reject(new Error(response.message));
        return;
      }
      case 'failed':
        if (response.speechRequest !== this.latestSpeechRequest) return;
        this.rejectPending(new Error(response.message));
        console.warn('[MicrophoneChain] Voice processing failed:', response.message);
        this.options.onFailure();
    }
  }

  private crash(error: Error): void {
    if (this.destroyed) return;
    console.warn('[MicrophoneChain] Voice processing worker failed:', error);
    this.rejectPending(error);
    this.options.onFailure();
  }

  private rejectPending(error: unknown): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const { reject } of pending) reject(error);
  }
}

/** Web Audio processing, for browsers without MediaStreamTrackProcessor (the web version outside Chromium). */
class WebAudioMicrophoneChain implements MicrophoneChain {
  public readonly pipeline = 'webaudio';
  public readonly context: AudioContext;
  public readonly analyser: AnalyserNode;
  public readonly output: MediaStream;
  public suppression: WorkletNoiseSuppressionMode | null = null;
  private source: MediaStreamAudioSourceNode;
  private readonly gain: GainNode;
  private readonly gate: GainNode;
  private gateOpen: boolean;
  private readonly destination: MediaStreamAudioDestinationNode;
  private node: NoiseSuppressorNode | null = null;
  private destroyed = false;
  private readonly audioUnlock = new AbortController();
  private speech: SmartVoiceGate | null = null;
  private speechGeneration = 0;
  public get speechActive(): boolean { return this.speech?.active ?? false; }

  public constructor(raw: MediaStream, private readonly options: ChainOptions) {
    ({ context: this.context, analyser: this.analyser } = createMeter());
    this.destination = this.context.createMediaStreamDestination();
    this.gain = this.context.createGain();
    this.gain.gain.value = options.volume / 100;
    this.gateOpen = options.gate;
    this.gate = this.context.createGain();
    this.gate.gain.value = options.gate ? 1 : 0;
    this.gain.connect(this.gate);
    this.gate.connect(this.destination);
    this.source = this.context.createMediaStreamSource(raw);
    this.output = this.destination.stream;
  }

  public async start(mode: NoiseSuppressionMode): Promise<void> {
    this.resumeWithoutWaiting();
    (await this.prepareSuppression(mode)).commit();
    if (this.options.speechDetection) await this.setSpeechDetection(true);
  }

  public async setSpeechDetection(enabled: boolean): Promise<void> {
    const generation = ++this.speechGeneration;
    const next = enabled ? await SmartVoiceGate.create(this.context, this.options.onFailure) : null;
    if (this.destroyed || generation !== this.speechGeneration) {
      next?.destroy();
      throw cancelled();
    }
    this.gain.disconnect();
    this.source.disconnect();
    this.speech?.destroy();
    this.speech = next;
    if (next) {
      this.gain.connect(next.node, 0, 0);
      next.node.connect(this.gate);
      next.setPermission(this.gateOpen);
    } else this.gain.connect(this.gate);
    this.connectSource(this.source, this.node);
  }

  /**
   * iOS leaves resume() pending until the user touches the page, and a reconnect has no touch:
   * waiting for it held the whole call. The graph is built suspended and plays from the next touch or key.
   */
  private resumeWithoutWaiting(): void {
    const unlock = this.audioUnlock;
    const resume = (): void => {
      if (this.context.state !== 'suspended') {
        unlock.abort();
        return;
      }
      this.context.resume().then(() => unlock.abort(), () => undefined);
    };
    for (const type of ['pointerup', 'touchend', 'keydown'] as const) {
      window.addEventListener(type, resume, { capture: true, signal: unlock.signal });
    }
    resume();
  }

  public setInput(stream: MediaStream): void {
    if (this.destroyed) throw cancelled();
    const source = this.context.createMediaStreamSource(stream);
    this.connectSource(source, this.node);
    this.source.disconnect();
    this.source = source;
    if (this.speech) this.speech.setPermission(this.gateOpen);
  }

  public async prepareSuppression(mode: NoiseSuppressionMode): Promise<PreparedSuppression> {
    if (this.destroyed) throw cancelled();
    const node = await createNoiseSuppressor(this.context, mode);
    if (this.destroyed) {
      destroyNoiseSuppressor(node);
      throw cancelled();
    }
    return {
      commit: settleOnce(() => {
        if (this.destroyed) {
          destroyNoiseSuppressor(node);
          return;
        }
        if (node) {
          node.connect(this.gain);
          node.connect(this.analyser);
          node.onprocessorerror = () => {
            if (this.node === node && !this.destroyed) this.options.onFailure();
          };
        }
        this.source.disconnect();
        this.connectSource(this.source, node);
        destroyNoiseSuppressor(this.node);
        this.node = node;
        this.suppression = engineMode(mode);
      }),
      cancel: settleOnce(() => destroyNoiseSuppressor(node)),
    };
  }

  public setVolume(volume: number): void {
    this.gain.gain.value = volume / 100;
  }

  public setGate(open: boolean): void {
    if (this.destroyed || this.gateOpen === open) return;
    this.gateOpen = open;
    this.speech?.setPermission(open);
    // A few milliseconds of ramp, so the gate never clicks.
    this.gate.gain.setTargetAtTime(open ? 1 : 0, this.context.currentTime, 0.003);
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.audioUnlock.abort();
    this.speech?.destroy();
    this.speech = null;
    destroyNoiseSuppressor(this.node);
    this.node = null;
    for (const node of [this.source, this.analyser, this.gain, this.gate, this.destination]) {
      try {
        node.disconnect();
      } catch {}
    }
    this.output.getTracks().forEach((track) => track.stop());
    if (this.context.state !== 'closed') this.context.close().catch(() => undefined);
  }

  private connectSource(source: MediaStreamAudioSourceNode, node: NoiseSuppressorNode | null): void {
    if (this.speech) source.connect(this.speech.node, 0, 1);
    if (node) {
      source.connect(node);
      return;
    }
    source.connect(this.gain);
    source.connect(this.analyser);
  }
}

function supportsWorkerProcessing(): boolean {
  return typeof MediaStreamTrackProcessor === 'function' && typeof MediaStreamTrackGenerator === 'function'
    && typeof AudioData === 'function' && typeof Worker === 'function';
}

export function createMicrophoneChain(raw: MediaStream, options: ChainOptions): MicrophoneChain {
  if (supportsWorkerProcessing()) {
    try {
      return new WorkerMicrophoneChain(raw, options);
    } catch (error) {
      console.warn('[MicrophoneChain] Worker processing unavailable; using Web Audio.', error);
    }
  }
  return new WebAudioMicrophoneChain(raw, options);
}
