import { appEvents } from './EventBus';
import { settingsChanged, settingsStore } from '../stores/settingsStore';
import { voiceStore } from '../stores/voiceStore';
import { soundEffects } from './SoundEffects';
import { clientLog } from './ClientLogService';
import { createNoiseSuppressor, destroyNoiseSuppressor, type NoiseSuppressorNode } from './NoiseSuppression';
import { createMicrophoneChain, type MicrophoneChain, type PreparedSuppression } from './voiceCapture/microphoneChain';
import { microphoneConstraints, type NoiseSuppressionMode } from '../utils/audioPreferences';
import { captureDefaultMicrophone, captureMicrophone } from './mediaDeviceRecovery';
import { isVoiceActive, speechLevel } from '../audio/voiceActivity';

/** Who reported the push-to-talk key held: the focused window, or the global hook that sees it anywhere. */
type PttSource = 'window' | 'global';

/**
 * How often voice activity reads the level. Voice activity also opens transmission, so a
 * short period keeps the first syllable from being clipped while detection catches up.
 */
const VAD_POLL_MS = 20;
/** Silence before voice activity stops transmitting: the tail keeps word endings and short pauses. */
const VOICE_RELEASE_MS = 250;
const VOICE_RELEASE_POLLS = Math.ceil(VOICE_RELEASE_MS / VAD_POLL_MS);

export class AudioProcessor {
  private rawMicStream: MediaStream | null = null;
  private localStream: MediaStream | null = null;
  // The input volume applies only to the transmitted voice: the analyser reads the level before it.
  private chain: MicrophoneChain | null = null;
  private noiseSuppressionGeneration = 0;
  private noiseSuppressionChanging = false;
  private noiseProcessorFailed = false;

  private vadInterval: ReturnType<typeof setInterval> | null = null;
  private isSpeaking: boolean = false;
  private isMuted: boolean = voiceStore.getEffectiveMuted();
  private isDeafened: boolean = voiceStore.getEffectiveDeafened();

  private isPttActive: boolean = false;
  /** Every source still holding the key: the release tail starts when the last one lets go. */
  private pttSources = new Set<PttSource>();
  private inputMode = settingsStore.inputMode;
  private pttReleaseTimeout: ReturnType<typeof setTimeout> | null = null;
  private unbindPttEvents: Array<() => void> = [];
  private unbindMicrophoneEvents: Array<() => void> = [];
  private captureGeneration = 0;
  private pendingDeviceSwitch: AbortController | null = null;
  private deviceSwitchTask: Promise<void> | null = null;
  private graphReady = false;
  private microphonePublicationPending = false;
  private initialized = false;
  /** The saved microphone the person was last told is missing. */
  private announcedFallback: string | null = null;

  private get audioContext(): AudioContext | null {
    return this.chain?.context ?? null;
  }

  private get isPttPressed(): boolean {
    return this.pttSources.size > 0;
  }

  private get analyser(): AnalyserNode | null {
    return this.chain?.analyser ?? null;
  }

  /**
   * Starts push-to-talk and the microphone gate's listeners. Importing the
   * module has no side effects: only the main window calls this (R-MEDIA-3).
   */
  public init(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.initPtt();
  }

  public async startMicrophone(deviceId?: string): Promise<MediaStream> {
    this.stopMicrophone();
    const generation = this.captureGeneration;

    const targetDeviceId = deviceId ?? settingsStore.selectedMicrophoneId;
    clientLog.info('AUDIO', 'Starting microphone', { deviceId: targetDeviceId || 'default' });

    let rawStream: MediaStream;
    try {
      rawStream = await captureMicrophone(targetDeviceId, settingsStore.noiseSuppressionMode);
      if (this.announcedFallback === targetDeviceId) this.announcedFallback = null;
    } catch (err: unknown) {
      if (generation !== this.captureGeneration) throw new DOMException('Microphone startup was cancelled', 'AbortError');
      if (targetDeviceId) {
        // OverconstrainedError has an empty message: what failed is in its name and constraint.
        const constraint = typeof err === 'object' && err !== null && 'constraint' in err
          && typeof err.constraint === 'string' ? err.constraint : undefined;
        clientLog.warn('AUDIO', 'Could not open specific mic, falling back to default', {
          name: err instanceof Error ? err.name : undefined,
          error: err instanceof Error ? err.message : String(err),
          constraint,
        });
        console.warn('[AudioProcessor] Could not open specific mic, falling back to default mic:', err);
        rawStream = await captureDefaultMicrophone(settingsStore.noiseSuppressionMode);
        // Said once per missing choice, so the call does not silently use another microphone.
        if (generation === this.captureGeneration && this.announcedFallback !== targetDeviceId) {
          this.announcedFallback = targetDeviceId;
          appEvents.emit('voice.microphone_fallback');
        }
      } else {
        throw err;
      }
    }
    if (generation !== this.captureGeneration) {
      rawStream.getTracks().forEach((track) => track.stop());
      throw new DOMException('Microphone startup was cancelled', 'AbortError');
    }
    this.rawMicStream = rawStream;
    rawStream.getAudioTracks().forEach((track) => { track.enabled = false; });

    try {
      await this.setupAudioGraph(rawStream);
    } catch (error) {
      if (generation === this.captureGeneration) this.releaseMicrophoneResources();
      throw error;
    }
    if (this.rawMicStream !== rawStream) {
      throw new DOMException('Microphone startup was cancelled', 'AbortError');
    }
    this.isMuted = voiceStore.getEffectiveMuted();
    this.isDeafened = voiceStore.getEffectiveDeafened();
    this.bindMicrophoneTracks();
    this.graphReady = true;
    this.applyTrackEnabled();
    return this.localStream || this.rawMicStream;
  }

  private bindMicrophoneTracks(): void {
    this.unbindMicrophoneEvents.forEach((unbind) => unbind());
    this.unbindMicrophoneEvents = [];
    const physical = new Set(this.rawMicStream?.getAudioTracks() ?? []);
    const tracks = new Set([...physical, ...(this.localStream?.getAudioTracks() ?? [])]);
    for (const track of tracks) {
      const onEnded = () => {
        this.resetPttState();
        this.applyTrackEnabled();
        // stop() never fires `ended`: this is the device going away (unplugged, disabled by the system).
        if (physical.has(track) && voiceStore.currentVoiceChannelId) {
          clientLog.warn('AUDIO', 'The microphone ended during the call');
          appEvents.emit('audio.microphone_lost');
        }
      };
      track.addEventListener('ended', onEnded);
      this.unbindMicrophoneEvents.push(() => track.removeEventListener('ended', onEnded));
    }
  }

  public async switchMicrophone(
    deviceId: string,
    replaceTrack: (track: MediaStreamTrack, signal: AbortSignal) => Promise<void | (() => Promise<void>)>,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.noiseSuppressionChanging) throw new Error('Noise suppression is being changed');
    this.pendingDeviceSwitch?.abort();
    const preceding = this.deviceSwitchTask;
    const controller = new AbortController();
    this.pendingDeviceSwitch = controller;
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const channelId = voiceStore.currentVoiceChannelId;
    const sessionKey = voiceStore.voiceSessionKey;
    const ensureCurrent = () => {
      if (signal?.aborted || controller.signal.aborted ||
          voiceStore.currentVoiceChannelId !== channelId || voiceStore.voiceSessionKey !== sessionKey) {
        throw new DOMException('Microphone switch was cancelled', 'AbortError');
      }
    };
    const task = (async () => {
      // Finish rollback before another selection can publish or build a graph.
      if (preceding) await preceding.catch(() => {});
      ensureCurrent();
      if (!this.graphReady) {
        // A switch may supersede initial capture or asynchronous RNNoise setup.
        this.captureGeneration++;
        this.releaseMicrophoneResources();
      }
      await this.performMicrophoneSwitch(deviceId, replaceTrack, controller.signal, ensureCurrent);
    })();
    this.deviceSwitchTask = task;
    try {
      await task;
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (this.pendingDeviceSwitch === controller) this.pendingDeviceSwitch = null;
      if (this.deviceSwitchTask === task) this.deviceSwitchTask = null;
    }
  }

  private async performMicrophoneSwitch(
    deviceId: string,
    replaceTrack: (track: MediaStreamTrack, signal: AbortSignal) => Promise<void | (() => Promise<void>)>,
    signal: AbortSignal,
    ensureCurrent: () => void,
  ): Promise<void> {
    const previous = this.rawMicStream;
    const generation = this.captureGeneration;
    let next: MediaStream | null = null;
    try {
      ensureCurrent();
      next = await this.captureSelectedMicrophone(deviceId, signal);
      next.getTracks().forEach((track) => { track.enabled = false; });
      ensureCurrent();
      const track = next.getAudioTracks()[0];
      if (!track || track.readyState !== 'live') throw new Error('Selected microphone has no live audio track');
      if (!previous) {
        this.rawMicStream = next;
        this.microphonePublicationPending = true;
        await this.setupAudioGraph(next, ensureCurrent);
        ensureCurrent();
        const processedTrack = this.localStream?.getAudioTracks()[0];
        if (!processedTrack || processedTrack.readyState !== 'live') throw new Error('Microphone graph has no live audio track');
        const rollback = await replaceTrack(processedTrack, signal);
        try {
          ensureCurrent();
        } catch (error) {
          await rollback?.();
          throw error;
        }
        this.microphonePublicationPending = false;
        this.graphReady = true;
      } else if (this.chain && this.localStream !== previous) {
        // Keep the outgoing processed track stable for both P2P and SFU calls.
        this.chain.setInput(next);
      } else {
        await replaceTrack(track, signal);
        try {
          ensureCurrent();
        } catch (error) {
          const previousTrack = previous.getAudioTracks()[0];
          if (this.rawMicStream === previous && previousTrack?.readyState === 'live') {
            await replaceTrack(previousTrack, new AbortController().signal);
          }
          throw error;
        }
        this.localStream = next;
      }
      this.rawMicStream = next;
      this.bindMicrophoneTracks();
      this.isMuted = voiceStore.getEffectiveMuted();
      this.isDeafened = voiceStore.getEffectiveDeafened();
      this.applyTrackEnabled();
      previous?.getTracks().forEach((oldTrack) => oldTrack.stop());
      next = null;
    } finally {
      if (next) {
        next.getTracks().forEach((track) => track.stop());
        if (!previous && generation === this.captureGeneration) this.releaseMicrophoneResources();
      }
    }
  }

  private captureSelectedMicrophone(deviceId: string, signal: AbortSignal): Promise<MediaStream> {
    return new Promise((resolve, reject) => {
      const cancel = () => reject(new DOMException('Microphone capture was cancelled', 'AbortError'));
      if (signal.aborted) { cancel(); return; }
      signal.addEventListener('abort', cancel, { once: true });
      const mode = settingsStore.noiseSuppressionMode;
      void (deviceId ? navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints(deviceId, mode), video: false })
        : captureDefaultMicrophone(mode)).then((stream) => {
        signal.removeEventListener('abort', cancel);
        if (signal.aborted) stream.getTracks().forEach((track) => track.stop());
        else resolve(stream);
      }, (error: unknown) => {
        signal.removeEventListener('abort', cancel);
        reject(error);
      });
    });
  }

  private async setupAudioGraph(rawStream: MediaStream, ensureActive?: () => void): Promise<void> {
    const generation = this.captureGeneration;
    const ensureCurrent = () => {
      ensureActive?.();
      if (generation !== this.captureGeneration || this.rawMicStream !== rawStream) {
        throw new DOMException('Microphone startup was cancelled', 'AbortError');
      }
    };
    this.chain?.destroy();
    this.speechDetection = settingsStore.speechDetectionEnabled && settingsStore.inputMode === 'voice_activity';
    const chain: MicrophoneChain = createMicrophoneChain(rawStream, {
      volume: settingsStore.inputVolume,
      gate: this.transmitsVoice(),
      speechDetection: this.speechDetection,
      onFailure: () => this.handleProcessingFailure(chain),
    });
    this.chain = chain;
    const mode = settingsStore.noiseSuppressionMode;
    try {
      await chain.start(mode);
    } catch (error) {
      ensureCurrent();
      throw error;
    }
    ensureCurrent();
    this.noiseProcessorFailed = false;
    this.localStream = chain.output;
    this.applyTrackEnabled();
    this.startVadLoop();
    clientLog.info('AUDIO', 'Microphone processing initialized', { mode, pipeline: chain.pipeline });
  }

  private handleProcessingFailure(chain: MicrophoneChain): void {
    if (this.chain !== chain) return;
    this.noiseProcessorFailed = true;
    this.graphReady = false;
    this.applyTrackEnabled();
    clientLog.error('AUDIO', 'Noise suppression processor failed; microphone transmission stopped');
    appEvents.emit('audio.processing_error');
  }

  private initPtt(): void {
    if (window.api?.onPttStateChanged) {
      const unbind = window.api.onPttStateChanged((active) => this.handlePttState(active, 'global'));
      this.unbindPttEvents.push(unbind);
    }

    const unbindSettings = appEvents.on('settings.updated', (update) => {
      if (this.chain && settingsChanged(update, 'inputMode', 'speechDetectionEnabled')) {
        void this.setSpeechDetection(settingsStore.speechDetectionEnabled).catch(error => {
          if (error instanceof DOMException && error.name === 'AbortError') return;
          clientLog.error('AUDIO', 'Speech detection could not be changed', { error: String(error) });
          if (this.chain) this.handleProcessingFailure(this.chain);
        });
      }
      // Only the input mode and the key reach the global hook: a volume slider or a mute must not.
      if (!settingsChanged(update, 'inputMode', 'pttKey')) return;
      this.syncPttConfig();
      this.applyTrackEnabled();
    });
    this.unbindPttEvents.push(unbindSettings);
    this.unbindPttEvents.push(appEvents.on('master_volume.changed', ({ direction, volume }) => {
      if (direction === 'input') this.chain?.setVolume(volume);
    }));

    let channelId = voiceStore.currentVoiceChannelId;
    let sessionKey = voiceStore.voiceSessionKey;
    this.unbindPttEvents.push(appEvents.on('voice.channel_changed', () => {
      if (channelId === voiceStore.currentVoiceChannelId && sessionKey === voiceStore.voiceSessionKey) return;
      channelId = voiceStore.currentVoiceChannelId;
      sessionKey = voiceStore.voiceSessionKey;
      this.resetPttState();
      this.setSpeaking(false);
      this.chain?.setGate(false);
      this.applyTrackEnabled();
    }));

    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (settingsStore.inputMode !== 'push_to_talk') return;
      if (!settingsStore.pttKey || settingsStore.pttKey.keyType !== 'keyboard') return;
      const target = e.target as HTMLElement | null;
      const isInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (isInput && !['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) {
        return;
      }
      if (e.code === settingsStore.pttKey.code || e.key === settingsStore.pttKey.code) {
        this.handlePttState(true, 'window');
      }
    };

    const handleWindowKeyUp = (e: KeyboardEvent) => {
      if (settingsStore.inputMode !== 'push_to_talk') return;
      if (!settingsStore.pttKey || settingsStore.pttKey.keyType !== 'keyboard') return;
      if (e.code === settingsStore.pttKey.code || e.key === settingsStore.pttKey.code) {
        this.handlePttState(false, 'window');
      }
    };

    const handleWindowMouseDown = (e: MouseEvent) => {
      if (settingsStore.inputMode !== 'push_to_talk') return;
      if (!settingsStore.pttKey || settingsStore.pttKey.keyType !== 'mouse') return;
      let button = e.button + 1;
      if (e.button === 1) button = 3;
      else if (e.button === 2) button = 2;
      if (settingsStore.pttKey.mouseButton === button) {
        this.handlePttState(true, 'window');
      }
    };

    const handleWindowMouseUp = (e: MouseEvent) => {
      if (settingsStore.inputMode !== 'push_to_talk') return;
      if (!settingsStore.pttKey || settingsStore.pttKey.keyType !== 'mouse') return;
      let button = e.button + 1;
      if (e.button === 1) button = 3;
      else if (e.button === 2) button = 2;
      if (settingsStore.pttKey.mouseButton === button) {
        this.handlePttState(false, 'window');
      }
    };

    // A key released after the window lost focus never reaches it: only the global hook,
    // when it runs, can still report that release.
    const handleWindowBlur = () => this.handlePttState(false, 'window');

    window.addEventListener('keydown', handleWindowKeyDown, true);
    window.addEventListener('keyup', handleWindowKeyUp, true);
    window.addEventListener('mousedown', handleWindowMouseDown, true);
    window.addEventListener('mouseup', handleWindowMouseUp, true);
    window.addEventListener('blur', handleWindowBlur);

    this.unbindPttEvents.push(() => {
      window.removeEventListener('keydown', handleWindowKeyDown, true);
      window.removeEventListener('keyup', handleWindowKeyUp, true);
      window.removeEventListener('mousedown', handleWindowMouseDown, true);
      window.removeEventListener('mouseup', handleWindowMouseUp, true);
      window.removeEventListener('blur', handleWindowBlur);
    });

    this.syncPttConfig();
  }

  public syncPttConfig(): void {
    if (!window.api?.setPttConfig) return;
    window.api.setPttConfig({
      enabled: settingsStore.inputMode === 'push_to_talk',
      key: settingsStore.pttKey,
    }).catch((err) => {
      console.warn('[AudioProcessor] Failed to set PTT config:', err);
    });
  }

  public handlePttState(active: boolean, source: PttSource = 'global'): void {
    if (settingsStore.inputMode !== 'push_to_talk'
      || !this.isMicrophonePermitted()) {
      this.resetPttState();
      this.applyTrackEnabled();
      return;
    }

    if (active) {
      this.pttSources.add(source);
      if (this.pttReleaseTimeout) {
        clearTimeout(this.pttReleaseTimeout);
        this.pttReleaseTimeout = null;
      }
      const newlyActive = !this.isPttActive;
      this.isPttActive = true;
      this.applyTrackEnabled();
      this.setSpeaking(true);
      if (newlyActive && voiceStore.microphoneOpen) soundEffects.playPttTone(true);
    } else {
      // Native and focused-window handlers can report the same release, and a
      // source that never saw the press (or already let go) reports nothing new.
      // Only the last holder's release starts the tail; duplicates must not extend it.
      if (this.pttSources.delete(source) && !this.isPttPressed) {
        this.applyTrackEnabled();
        const delay = Math.max(0, settingsStore.pttReleaseDelay || 0);
        this.pttReleaseTimeout = setTimeout(() => {
          const wasOpen = voiceStore.microphoneOpen;
          this.isPttActive = false;
          this.pttReleaseTimeout = null;
          if (settingsStore.inputMode === 'push_to_talk') {
            this.applyTrackEnabled();
            this.setSpeaking(false);
            if (wasOpen) soundEffects.playPttTone(false);
          }
        }, delay);
      }
    }
  }

  private resetPttState(): void {
    if (this.pttReleaseTimeout) clearTimeout(this.pttReleaseTimeout);
    this.pttReleaseTimeout = null;
    this.pttSources.clear();
    this.isPttActive = false;
    if (this.inputMode === 'push_to_talk') this.setSpeaking(false);
  }

  private isMicrophonePermitted(): boolean {
    return voiceStore.currentVoiceChannelId !== null
      && !this.isMuted && !this.isDeafened && !voiceStore.getEffectiveMuted();
  }

  private canActivateMicrophone(): boolean {
    return this.isMicrophonePermitted() && this.graphReady && !this.microphonePublicationPending
      && [this.rawMicStream, this.localStream || this.rawMicStream].every((stream) =>
        stream?.getAudioTracks().some((track) => track.readyState === 'live'));
  }

  private publishMicrophoneState(): void {
    const hasEnabledTrack = (stream: MediaStream | null): boolean =>
      stream?.getAudioTracks().some((track) => track.readyState === 'live' && track.enabled) ?? false;
    // A Web Audio destination can stay live after the physical input ends.
    const ready = this.canActivateMicrophone();
    const open = ready && hasEnabledTrack(this.rawMicStream) && hasEnabledTrack(this.localStream || this.rawMicStream);
    // An in-call key may stay held during device recovery, but no activity is published before capture is ready.
    voiceStore.setMicrophoneState(open, ready && this.isPttPressed);
    if (!open) this.setSpeaking(false);
  }

  public applyTrackEnabled(forceState?: boolean): void {
    const isPtt = settingsStore.inputMode === 'push_to_talk';
    const canActivate = this.canActivateMicrophone();
    if (this.inputMode !== settingsStore.inputMode || !this.isMicrophonePermitted()) {
      this.resetPttState();
      this.inputMode = settingsStore.inputMode;
    }
    let enabled: boolean;

    if (!canActivate) {
      enabled = false;
    } else if (typeof forceState === 'boolean') {
      enabled = forceState;
    } else if (isPtt) {
      enabled = this.isPttActive;
    } else {
      enabled = true;
    }

    if (this.rawMicStream) {
      this.rawMicStream.getAudioTracks().forEach((track) => {
        track.enabled = enabled;
      });
    }
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach((track) => {
        track.enabled = enabled;
      });
    }
    this.publishMicrophoneState();
    // A change of input mode moves the gate even when speaking did not change.
    this.chain?.setGate(enabled && this.transmitsVoice());
  }

  private speechDetection = false;
  private speechDetectionGeneration = 0;

  public async setSpeechDetection(enabled: boolean, signal?: AbortSignal): Promise<void> {
    const desired = enabled && settingsStore.inputMode === 'voice_activity';
    const generation = ++this.speechDetectionGeneration;
    const chain = this.chain;
    const raw = this.rawMicStream;
    const mode = settingsStore.inputMode;
    const captureGeneration = this.captureGeneration;
    const isCurrent = (): boolean => generation === this.speechDetectionGeneration && this.chain === chain
      && raw === this.rawMicStream && mode === settingsStore.inputMode && captureGeneration === this.captureGeneration;
    const ensureCurrent = () => {
      if (signal?.aborted || !isCurrent()) {
        throw new DOMException('Speech detection selection was cancelled', 'AbortError');
      }
    };
    ensureCurrent();
    if (!chain) {
      if (enabled) await (await import('../audio/SmartVoiceGate')).SmartVoiceGate.validate();
      ensureCurrent();
      return;
    }
    if (this.speechDetection === desired && !this.noiseProcessorFailed) return;
    if (this.pendingDeviceSwitch || (!this.graphReady && !this.noiseProcessorFailed)) {
      throw new Error('Microphone capture is changing');
    }
    const previousReady = this.graphReady;
    const previousFailed = this.noiseProcessorFailed;
    this.graphReady = false;
    this.applyTrackEnabled();
    try {
      await chain.setSpeechDetection(desired);
      ensureCurrent();
      this.speechDetection = desired;
      this.noiseProcessorFailed = false;
      this.graphReady = true;
      this.applyTrackEnabled();
    } catch (error) {
      if (signal?.aborted && isCurrent()) {
        try {
          await chain.setSpeechDetection(this.speechDetection);
          if (isCurrent()) {
            this.graphReady = previousReady;
            this.noiseProcessorFailed = previousFailed;
            this.applyTrackEnabled();
          }
        } catch (restoreError) {
          if (isCurrent()) this.handleProcessingFailure(chain);
          throw restoreError;
        }
        throw error;
      }
      ensureCurrent();
      this.handleProcessingFailure(chain);
      throw error;
    }
  }

  public async setNoiseSuppression(mode: NoiseSuppressionMode, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new DOMException('Noise suppression selection was cancelled', 'AbortError');
    if (this.noiseSuppressionChanging) throw new Error('Noise suppression is already being changed');
    const generation = ++this.noiseSuppressionGeneration;
    const chain = this.chain;
    const raw = this.rawMicStream;
    if (!raw) {
      const probe = new AudioContext({ sampleRate: 48000 });
      let node: NoiseSuppressorNode | null = null;
      try {
        node = await createNoiseSuppressor(probe, mode);
        if (signal?.aborted || generation !== this.noiseSuppressionGeneration || this.rawMicStream) {
          throw new DOMException('Noise suppression selection was cancelled', 'AbortError');
        }
      } finally {
        destroyNoiseSuppressor(node);
        await probe.close();
      }
      return;
    }
    if ((!this.graphReady && !this.noiseProcessorFailed) || !chain || this.pendingDeviceSwitch) {
      throw new Error('Microphone capture is changing; try again when it is ready');
    }
    const ensureCurrent = () => {
      if (signal?.aborted || generation !== this.noiseSuppressionGeneration ||
          this.chain !== chain || this.rawMicStream !== raw) {
        throw new DOMException('Noise suppression selection was cancelled', 'AbortError');
      }
    };
    const previousBrowserSuppression = settingsStore.noiseSuppressionMode === 'browser';
    this.noiseSuppressionChanging = true;
    let next: PreparedSuppression | null = null;
    let constraintsChanged = false;
    try {
      next = await chain.prepareSuppression(mode);
      ensureCurrent();
      const track = raw.getAudioTracks()[0];
      if (!track || track.readyState !== 'live') throw new Error('Microphone is no longer available');
      await track.applyConstraints({ ...track.getConstraints(), noiseSuppression: mode === 'browser' });
      constraintsChanged = true;
      ensureCurrent();
      next.commit();
      this.noiseProcessorFailed = false;
      this.graphReady = true;
      this.applyTrackEnabled();
      clientLog.info('AUDIO', 'Noise suppression changed', { mode });
    } catch (error) {
      next?.cancel();
      if (this.rawMicStream === raw && this.chain === chain && constraintsChanged) {
        const track = raw.getAudioTracks()[0];
        if (track?.readyState === 'live') {
          await track.applyConstraints({ ...track.getConstraints(), noiseSuppression: previousBrowserSuppression });
        }
      }
      ensureCurrent();
      throw error;
    } finally {
      this.noiseSuppressionChanging = false;
    }
  }

  private startVadLoop(): void {
    if (this.vadInterval) {
      clearInterval(this.vadInterval);
      this.vadInterval = null;
    }

    if (!this.analyser) return;

    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    let silenceCounter = 0;

    this.vadInterval = setInterval(() => {
      const isPtt = settingsStore.inputMode === 'push_to_talk';
      if (!this.analyser || !this.canActivateMicrophone() || !voiceStore.microphoneOpen) {
        silenceCounter = 0;
        if (this.isSpeaking) {
          this.setSpeaking(false);
        }
        return;
      }

      if (this.audioContext && this.audioContext.state === 'suspended') {
        this.audioContext.resume().catch(() => {});
      }

      this.analyser.getByteFrequencyData(dataArray);

      // In PTT mode, speaking state is controlled by PTT key activation
      if (isPtt) {
        if (this.isPttActive && !this.isSpeaking && !this.isMuted && !this.isDeafened) {
          this.setSpeaking(true);
        } else if (!this.isPttActive && this.isSpeaking) {
          this.setSpeaking(false);
        }
        return;
      }

      if (this.speechDetection) {
        silenceCounter = 0;
        this.setSpeaking(this.chain?.speechActive ?? false);
        return;
      }

      if (isVoiceActive(speechLevel(dataArray), settingsStore.vadSensitivity)) {
        silenceCounter = 0;
        if (!this.isSpeaking) {
          this.setSpeaking(true);
        }
      } else {
        silenceCounter++;
        // Speaking also gates what is sent: a short tail of silence keeps word endings and pauses.
        if (silenceCounter >= VOICE_RELEASE_POLLS && this.isSpeaking) {
          this.setSpeaking(false);
        }
      }
    }, VAD_POLL_MS);
  }

  /** Voice activity transmits only while speaking; push-to-talk opens and closes the tracks themselves. */
  private transmitsVoice(): boolean {
    return settingsStore.inputMode !== 'voice_activity' || this.speechDetection || this.isSpeaking;
  }

  private setSpeaking(speaking: boolean): void {
    const active = speaking && this.canActivateMicrophone() && voiceStore.microphoneOpen
      && (settingsStore.inputMode !== 'push_to_talk' || this.isPttActive);
    if (this.isSpeaking !== active) {
      this.isSpeaking = active;
      appEvents.emit('local.speaking', active);
    }
    this.chain?.setGate(this.canActivateMicrophone() && voiceStore.microphoneOpen && this.transmitsVoice());
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;
    this.applyTrackEnabled();
    if (muted && this.isSpeaking) {
      this.setSpeaking(false);
    }
    appEvents.emit('local.muted', muted);
  }

  public setDeafened(deafened: boolean): void {
    this.isDeafened = deafened;
    // When deafened, also mute microphone
    if (deafened && !this.isMuted) {
      this.setMuted(true);
    } else {
      this.applyTrackEnabled();
    }
    appEvents.emit('local.deafened', deafened);
  }

  public getLocalAudioStream(): MediaStream | null {
    return this.localStream || this.rawMicStream;
  }

  public getRawMicrophoneStream(): MediaStream | null {
    return this.rawMicStream;
  }

  /** The call's capture exists but its physical microphone ended (unplugged, disabled by the system). */
  public hasLostMicrophone(): boolean {
    return this.rawMicStream !== null
      && !this.rawMicStream.getAudioTracks().some((track) => track.readyState === 'live');
  }

  /**
   * Returns the live call's input level, or -1 while transmission is disabled.
   * Microphone settings use a separate local-only preview graph.
   */
  public getInputLevel(): number {
    if (!this.analyser || !this.canActivateMicrophone() || !voiceStore.microphoneOpen) return -1;
    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(dataArray);
    return speechLevel(dataArray).average;
  }

  public stopMicrophone(): void {
    this.captureGeneration++;
    this.pendingDeviceSwitch?.abort();
    this.pendingDeviceSwitch = null;
    clientLog.info('AUDIO', 'Stopping microphone');
    this.resetPttState();
    this.releaseMicrophoneResources();
  }

  private releaseMicrophoneResources(): void {
    this.graphReady = false;
    this.microphonePublicationPending = false;
    this.unbindMicrophoneEvents.forEach((unbind) => unbind());
    this.unbindMicrophoneEvents = [];
    this.releaseAudioGraph();
    if (this.rawMicStream) {
      this.rawMicStream.getTracks().forEach((t) => t.stop());
      this.rawMicStream = null;
    }
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    if (this.isSpeaking) {
      this.setSpeaking(false);
    }
    this.publishMicrophoneState();
  }

  private releaseAudioGraph(): void {
    this.noiseSuppressionGeneration++;
    this.noiseProcessorFailed = false;
    if (this.vadInterval) {
      clearInterval(this.vadInterval);
      this.vadInterval = null;
    }
    this.chain?.destroy();
    this.chain = null;
  }

  public destroy(): void {
    this.stopMicrophone();
    if (this.pttReleaseTimeout) {
      clearTimeout(this.pttReleaseTimeout);
      this.pttReleaseTimeout = null;
    }
    this.unbindPttEvents.forEach((unbind) => unbind());
    this.unbindPttEvents = [];
    this.initialized = false;
  }
}

export const audioProcessor = new AudioProcessor();
