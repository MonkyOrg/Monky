import { createAudioPlayer, type AudioPlayer, type AudioSource } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { renderCueWav, type SynthCueKey } from '@monky/client-core';
import type { AppSoundKey } from '@monky/shared';
import { mobileLog } from '../platform/log';

/** The app's recorded cues, the same files the desktop plays. */
const RECORDED: Partial<Record<AppSoundKey, number>> = {
  mic_unmute: require('@monky/client-core/assets/sounds/Desmutando_Mic.wav'),
  mic_mute: require('@monky/client-core/assets/sounds/Mutando_Mic.wav'),
  deafen: require('@monky/client-core/assets/sounds/Mutar_Auto-Falante.wav'),
  undeafen: require('@monky/client-core/assets/sounds/Desmutar_Auto-Falante.wav'),
  join_voice: require('@monky/client-core/assets/sounds/Entrando_Na_Call.wav'),
  leave_voice: require('@monky/client-core/assets/sounds/Saindo_Da_Call.wav'),
};

/** Bumped when the synthesized notes change, so an old rendering in the cache is not reused. */
const SYNTH_VERSION = 1;

function isSynthesized(key: AppSoundKey): key is SynthCueKey {
  return !(key in RECORDED);
}

/** The other cues are the desktop's notes, rendered to a WAV in the cache the first time they play. */
function synthesized(key: SynthCueKey): string {
  const file = new File(Paths.cache, `monky-cue-${key}-${SYNTH_VERSION}.wav`);
  if (!file.exists) file.writeSync(renderCueWav(key));
  return file.uri;
}

function sourceOf(key: AppSoundKey): AudioSource {
  const recorded = RECORDED[key];
  if (recorded !== undefined) return recorded;
  return isSynthesized(key) ? { uri: synthesized(key) } : null;
}

const players = new Map<AppSoundKey, AudioPlayer>();

/** Plays one of the app's cues from the start; a cue that cannot play is only logged. */
export function playCue(key: AppSoundKey): void {
  try {
    let player = players.get(key);
    if (!player) {
      player = createAudioPlayer(sourceOf(key));
      players.set(key, player);
    } else {
      void player.seekTo(0);
    }
    player.play();
  } catch (error) {
    mobileLog.warn('AUDIO', `Could not play the ${key} cue`, { error: error instanceof Error ? error.message : String(error) });
  }
}

export function stopCue(key: AppSoundKey): void {
  players.get(key)?.pause();
}

/** How often the reconnection cue rings while a call is coming back (#553). */
const RECONNECT_EVERY_MS = 5000;
let reconnectLoop: ReturnType<typeof setInterval> | null = null;

/** Rings while the call reconnects; idempotent, so repeated reports do not stack timers. */
export function setReconnectingCue(reconnecting: boolean): void {
  if (reconnecting === (reconnectLoop !== null)) return;
  if (reconnecting) {
    playCue('reconnecting');
    reconnectLoop = setInterval(() => playCue('reconnecting'), RECONNECT_EVERY_MS);
    return;
  }
  if (reconnectLoop) clearInterval(reconnectLoop);
  reconnectLoop = null;
  stopCue('reconnecting');
}
