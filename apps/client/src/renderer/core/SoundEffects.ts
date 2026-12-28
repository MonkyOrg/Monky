import micUnmuteUrl from '@monky/client-core/assets/sounds/Desmutando_Mic.wav';
import micMuteUrl from '@monky/client-core/assets/sounds/Mutando_Mic.wav';
import deafenUrl from '@monky/client-core/assets/sounds/Mutar_Auto-Falante.wav';
import undeafenUrl from '@monky/client-core/assets/sounds/Desmutar_Auto-Falante.wav';
import joinVoiceUrl from '@monky/client-core/assets/sounds/Entrando_Na_Call.wav';
import leaveVoiceUrl from '@monky/client-core/assets/sounds/Saindo_Da_Call.wav';
import { APP_SOUND_KEYS, isAppSoundKey, type AppSoundKey } from '@monky/shared';
import { CUE_FLOOR, SYNTH_CUES, cueRings, type SynthCue } from '@monky/client-core';
import { settingsStore } from '../stores/settingsStore';
export { getSoundLabels } from './soundLabels';
import { effectiveAudioOutput, registerAudioOutputConsumer, routeToOutput } from './audioOutputRouting';
import { CUE_VOLUME } from './serverSoundCache';

export const SOUND_EFFECT_TYPES = APP_SOUND_KEYS;
export type SoundEffectType = AppSoundKey;

/** The sound of the chosen server's pack for a cue, loaded and ready, or null (serverSoundPack). */
export type PackSoundResolver = (key: SoundEffectType) => HTMLAudioElement | null;

export function isSoundEffectType(value: unknown): value is SoundEffectType {
  return isAppSoundKey(value);
}

const DEFAULT_URLS: Partial<Record<SoundEffectType, string>> = {
  mic_unmute: micUnmuteUrl,
  mic_mute: micMuteUrl,
  deafen: deafenUrl,
  undeafen: undeafenUrl,
  join_voice: joinVoiceUrl,
  leave_voice: leaveVoiceUrl,
};

export class SoundEffectManager {
  private audioMap: Partial<Record<SoundEffectType, HTMLAudioElement>> = {};
  /** The element each cue last started, whichever source it came from, so stopping a cue reaches it. */
  private playing: Partial<Record<SoundEffectType, HTMLAudioElement>> = {};
  private packSound: PackSoundResolver = () => null;
  private toneCtx: AudioContext | null = null;
  private playRequests: Partial<Record<SoundEffectType, number>> = {};
  // Handle for the repeating reconnection cue (#553): a window.setInterval id
  // while a voice call is reconnecting, or null when it is not.
  private reconnectLoopTimer: number | null = null;
  private loaded = false;

  constructor() {
    registerAudioOutputConsumer(() => this.followOutput());
  }

  /**
   * Preloads every cue so the first one plays at once. Importing the module
   * has no side effects: only the main window calls this (R-MEDIA-3), and a
   * cue played before it loads them on demand.
   */
  public init(): void {
    if (!this.loaded) this.loadAll();
  }

  /** Where the sounds of servers' packs come from; until set, none plays. */
  public setPackResolver(resolver: PackSoundResolver | null): void {
    this.packSound = resolver ?? (() => null);
  }

  /** Whether `key` plays the person's own sound rather than a server's or the app's. */
  public hasCustomSound(key: SoundEffectType): boolean {
    return Boolean(settingsStore.customSounds[key]);
  }

  public loadAll(): void {
    this.loaded = true;
    const customSounds = settingsStore.customSounds || {};
    for (const key of SOUND_EFFECT_TYPES) this.reloadSound(key, customSounds[key]);
  }

  public reloadSound(key: SoundEffectType, url?: string): void {
    this.stopCachedSound(key);
    const previous = this.audioMap[key];
    if (previous) previous.src = '';
    delete this.audioMap[key];
    if (url !== undefined && (typeof url !== 'string' || !url.trim())) {
      console.warn(`[SoundEffects] Invalid custom sound for ${key}; restoring the default.`);
      url = undefined;
    }
    const finalUrl = url || DEFAULT_URLS[key];
    if (finalUrl) this.preload(key, finalUrl);
  }

  private stopCachedSound(key: SoundEffectType): void {
    this.playRequests[key] = (this.playRequests[key] ?? 0) + 1;
    const audio = this.playing[key];
    delete this.playing[key];
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
  }

  private preload(key: SoundEffectType, url: string): void {
    try {
      const audio = new Audio(url);
      audio.volume = CUE_VOLUME;
      void this.applySink(audio).catch((error: unknown) => console.warn('[SoundEffects] Could not preload the selected output:', error));
      this.audioMap[key] = audio;
    } catch (e) {
      console.warn(`[SoundEffects] Error preloading sound ${key}:`, e);
    }
  }

  /**
   * Routes an audio element to the general output selected in the app so that
   * sound effects respect the user's choice instead of the OS default.
   */
  private applySink(audio: HTMLAudioElement): Promise<void> {
    return routeToOutput(audio, effectiveAudioOutput('general'));
  }

  /** Moves every preloaded cue and the tone context to the general output. */
  private async followOutput(): Promise<void> {
    for (const audio of new Set([...Object.values(this.audioMap), ...Object.values(this.playing)])) {
      if (audio) await this.applySink(audio);
    }
    if (this.toneCtx) await routeToOutput(this.toneCtx, effectiveAudioOutput('general'));
  }

  /**
   * Lazily creates the shared tone AudioContext and routes it to the speaker
   * selected in the app.
   */
  private ensureToneCtx(): AudioContext {
    if (!this.toneCtx) {
      this.toneCtx = new AudioContext({ sinkId: { type: 'none' } });
    }
    return this.toneCtx!;
  }

  /**
   * Runs `schedule` with the tone context guaranteed to be running. Chromium can
   * park an AudioContext in the "suspended" state — e.g. while Monky sits in the
   * background behind the window being shared or a fullscreen game. A suspended
   * context advances no clock, so scheduling oscillators at `currentTime` would
   * place them in the past and silently drop the cue (this is why the
   * screen-share stop sound went missing when the shared window was closed).
   * `resume()` is async, so we must await it and only then read the clock (#560).
   */
  private withRunningToneCtx(schedule: (ctx: AudioContext, now: number) => void): void {
    const ctx = this.ensureToneCtx();
    void routeToOutput(ctx, effectiveAudioOutput('general'))
      .then(async () => {
        if (ctx.state === 'suspended') await ctx.resume();
        if (ctx.state !== 'closed') schedule(ctx, ctx.currentTime);
      })
      .catch((error: unknown) => console.warn('[SoundEffects] Could not play the tone on the selected output:', error));
  }

  /**
   * Synthesizes a subtle, pleasant PTT key press/release cue.
   */
  public playPttTone(activate: boolean): void {
    if (!settingsStore.pttSoundCue) return;
    this.play(activate ? 'ptt_press' : 'ptt_release');
  }

  /**
   * Plays one of the cues the app synthesizes (`SYNTH_CUES`, shared with the
   * phone) through the Web Audio API, so no extra binary assets are needed.
   */
  private playSynth(cue: SynthCue): void {
    try {
      this.withRunningToneCtx((ctx, now) => {
        const envelope = (start: number): GainNode => {
          const gain = ctx.createGain();
          gain.gain.setValueAtTime(CUE_FLOOR, start);
          gain.gain.exponentialRampToValueAtTime(cue.envelope.peak, start + cue.envelope.attack);
          gain.gain.exponentialRampToValueAtTime(CUE_FLOOR, start + cue.envelope.release);
          gain.connect(ctx.destination);
          return gain;
        };
        for (const ring of cueRings(cue)) {
          const shared = cue.envelopePerVoice ? null : envelope(now + ring);
          for (const voice of cue.voices) {
            const start = now + ring + voice.at;
            const gain = shared ?? envelope(start);
            for (const [multiple, level] of cue.partials) {
              const partial = ctx.createGain();
              partial.gain.value = level;
              partial.connect(gain);
              const osc = ctx.createOscillator();
              osc.type = 'sine';
              osc.frequency.setValueAtTime(voice.freq * multiple, start);
              osc.connect(partial);
              osc.start(start);
              osc.stop(start + voice.length);
            }
          }
        }
      });
    } catch (e) {
      console.debug('[SoundEffects] Cue synthesis failed:', e);
    }
  }

  /**
   * Starts a recurring reconnection cue that keeps playing for the whole
   * duration of a voice reconnection (#553). Idempotent: calling it again while
   * already looping is a no-op, so repeated 'sfu.reconnecting' events don't
   * stack timers.
   */
  public startReconnectingLoop(): void {
    if (this.reconnectLoopTimer !== null) return;
    this.play('reconnecting');
    this.reconnectLoopTimer = window.setInterval(() => {
      const current = this.playing.reconnecting;
      if (!current || current.paused || current.ended) this.play('reconnecting');
    }, 5000);
  }

  /** Stops the recurring reconnection cue, if one is running. */
  public stopReconnectingLoop(): void {
    if (this.reconnectLoopTimer !== null) {
      clearInterval(this.reconnectLoopTimer);
      this.reconnectLoopTimer = null;
      this.stopCachedSound('reconnecting');
    }
  }

  /** Plays a cue: the person's own sound first, then the chosen server pack's, then the app's. */
  public play(key: SoundEffectType): void {
    try {
      this.init();
      const audio = (this.hasCustomSound(key) ? this.audioMap[key] : undefined)
        ?? this.packSound(key) ?? this.audioMap[key];
      if (audio) {
        const request = (this.playRequests[key] ?? 0) + 1;
        this.playRequests[key] = request;
        const previous = this.playing[key];
        if (previous && previous !== audio) previous.pause();
        this.playing[key] = audio;
        audio.currentTime = 0;
        // Apply the selected speaker BEFORE playing so the sound doesn't briefly
        // (or entirely) come out of the OS default device (#46).
        void this.applySink(audio)
          .then(() => {
            if (this.playRequests[key] === request) return audio.play();
          })
          .catch((error: unknown) => {
            if (this.playRequests[key] === request) {
              console.warn(`[SoundEffects] Could not play ${key} on the selected output:`, error);
            }
          });
        return;
      }
      this.playSynthesized(key);
    } catch (e) {
      console.warn(`[SoundEffects] Error playing sound ${key}:`, e);
    }
  }

  /** The app's own sound for a cue, whatever replaces it for this person: what a server's pack leaves untouched. */
  public playDefault(key: SoundEffectType): void {
    const url = DEFAULT_URLS[key];
    if (url) void this.playOnce(url);
    else this.playSynthesized(key);
  }

  /** Plays a sound once on the app's output, apart from every cue: a preview. Null when it could not start. */
  public async playOnce(src: string, volume = CUE_VOLUME): Promise<HTMLAudioElement | null> {
    const audio = new Audio(src);
    audio.volume = volume;
    try {
      await this.applySink(audio);
      await audio.play();
      return audio;
    } catch (error: unknown) {
      console.warn('[SoundEffects] Could not play a preview:', error);
      return null;
    }
  }

  private playSynthesized(key: SoundEffectType): void {
    switch (key) {
      case 'screen_share_start':
      case 'screen_share_stop':
      case 'chat_message':
      case 'ptt_press':
      case 'ptt_release':
      case 'reconnecting':
      case 'attention':
        this.playSynth(SYNTH_CUES[key]);
        return;
      case 'mic_mute':
      case 'mic_unmute':
      case 'deafen':
      case 'undeafen':
      case 'join_voice':
      case 'leave_voice':
        console.warn(`[SoundEffects] Default audio is unavailable for ${key}.`);
        return;
      default: {
        const unknownSound: never = key;
        throw new Error(`Unknown sound effect: ${unknownSound}`);
      }
    }
  }
}

export const soundEffects = new SoundEffectManager();
