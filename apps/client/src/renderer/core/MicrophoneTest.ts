import { appEvents } from './EventBus';
import { bindMicrophonePlayback } from './MicrophoneLevelMeter';
import { effectiveAudioOutput, registerAudioOutputConsumer } from './audioOutputRouting';
import { settingsStore } from '../stores/settingsStore';
import { voiceStore } from '../stores/voiceStore';

type StopReason = 'device-changed' | 'disconnected';

export type MicrophoneTestState =
  | { status: 'stopped'; reason?: StopReason }
  | { status: 'starting' }
  | { status: 'playing' }
  | { status: 'error'; error: unknown };

/**
 * Not offered in a call: the call's echo canceller would take the playback for echo
 * and cut the person's voice from what the others hear.
 */
export function microphoneTestAvailable(): boolean {
  return voiceStore.currentVoiceChannelId === null;
}

/**
 * Explicit, local loopback only. The shared preview owns capture and never changes RTC tracks.
 * It plays on the voice output, where the call is heard, and stops rather than following a
 * change of device: moving a live loopback to other speakers could start feedback.
 * The person follows it by ear and on the settings' level meter; `host` (its button)
 * decides whether it may run: it stops when the host is hidden or removed.
 */
export class MicrophoneTest {
  private active = false;
  private destroyed = false;
  private generation = 0;
  private playback: HTMLAudioElement | null = null;
  private unbindPreview: (() => void) | null = null;
  private unbindOutput: (() => void) | null = null;
  private unbind: Array<() => void> = [];
  private inputId = '';
  private outputId = '';

  constructor(private readonly host: HTMLElement, private readonly onState: (state: MicrophoneTestState) => void) {
    const devicesChanged = () => this.stop('device-changed');
    const visibilityChanged = () => { if (document.hidden) this.stop(); };
    this.unbind = [
      appEvents.on('settings.updated', () => {
        if (this.active && this.inputId !== settingsStore.selectedMicrophoneId) this.stop('device-changed');
      }),
      appEvents.on('voice.channel_changed', () => this.stop('disconnected')),
      appEvents.on('network.disconnected', () => this.stop('disconnected')),
    ];
    navigator.mediaDevices?.addEventListener('devicechange', devicesChanged);
    document.addEventListener('visibilitychange', visibilityChanged);
    const onMutation = () => {
      if (!host.isConnected) this.destroy();
      else if (this.active && this.isHidden()) this.stop();
    };
    const observer = new MutationObserver(onMutation);
    observer.observe(document.body, { childList: true, subtree: true });
    const visibilityObserver = new MutationObserver(onMutation);
    for (let element: HTMLElement | null = host; element; element = element.parentElement) {
      visibilityObserver.observe(element, { attributes: true, attributeFilter: ['hidden', 'style', 'class'] });
    }
    this.unbind.push(
      () => navigator.mediaDevices?.removeEventListener('devicechange', devicesChanged),
      () => document.removeEventListener('visibilitychange', visibilityChanged),
      () => observer.disconnect(),
      () => visibilityObserver.disconnect(),
    );
  }

  private isHidden(): boolean {
    for (let element: HTMLElement | null = this.host; element; element = element.parentElement) {
      if (element.hidden || getComputedStyle(element).display === 'none') return true;
    }
    return false;
  }

  public toggle(): void {
    if (this.active) this.stop();
    else this.start();
  }

  public start(): void {
    if (this.active || this.destroyed || !this.host.isConnected || this.isHidden() || !microphoneTestAvailable()) return;
    this.active = true;
    this.inputId = settingsStore.selectedMicrophoneId;
    this.outputId = effectiveAudioOutput('voice');
    this.unbindOutput = registerAudioOutputConsumer(async () => {
      if (this.active && effectiveAudioOutput('voice') !== this.outputId) this.stop('device-changed');
    });
    this.onState({ status: 'starting' });
    try {
      const unbind = bindMicrophonePlayback(
        (stream) => { void this.setStream(stream); },
        (error) => { if (error && this.active) this.fail(error); },
      );
      // Binding to an already-ready stream can synchronously fail before bind returns.
      if (this.active) this.unbindPreview = unbind;
      else unbind();
    } catch (error) {
      this.fail(error);
    }
  }

  private releasePlayback(audio: HTMLAudioElement | null): void {
    if (!audio) return;
    audio.onerror = null;
    audio.pause();
    audio.srcObject = null;
    if (this.playback === audio) this.playback = null;
  }

  private async setStream(stream: MediaStream | null): Promise<void> {
    const generation = ++this.generation;
    this.releasePlayback(this.playback);
    if (!stream || !this.active) return;
    let audio: HTMLAudioElement | null = null;
    try {
      audio = new Audio();
      this.playback = audio;
      audio.autoplay = false;
      audio.volume = 0.25;
      audio.srcObject = stream;
      const currentAudio = audio;
      audio.onerror = () => {
        if (this.playback === currentAudio && this.active) this.fail(new Error(currentAudio.error?.message || 'Microphone playback failed'));
      };
      if (typeof audio.setSinkId !== 'function') throw new Error('Audio output selection unavailable');
      await audio.setSinkId(this.outputId);
      if (!this.active || generation !== this.generation) {
        this.releasePlayback(audio);
        return;
      }
      await audio.play();
      if (!this.active || generation !== this.generation) {
        this.releasePlayback(audio);
        return;
      }
      this.onState({ status: 'playing' });
    } catch (error) {
      this.releasePlayback(audio);
      if (this.active && generation === this.generation) this.fail(error);
    }
  }

  private fail(error: unknown): void {
    this.stop();
    this.onState({ status: 'error', error });
  }

  public stop(reason?: StopReason): void {
    const wasActive = this.active;
    this.active = false;
    this.generation++;
    this.releasePlayback(this.playback);
    this.unbindOutput?.();
    this.unbindOutput = null;
    this.unbindPreview?.();
    this.unbindPreview = null;
    if (wasActive) this.onState({ status: 'stopped', reason });
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stop();
    this.unbind.forEach((off) => off());
    this.unbind = [];
  }
}
