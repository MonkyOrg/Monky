import { createAudioPlayer, type AudioPlayer, type AudioSource } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { renderCueWav, type SynthCueKey } from '@monky/client-core';
import type { AppSoundKey } from '@monky/shared';
import { mobileLog } from '../platform/log';
import { customSoundUri } from './customSounds';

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

/** A sound of the chosen server's pack for a cue, on this phone and checked, with what its volume is multiplied by. */
export interface PackCue {
  uri: string;
  gain: number;
}

/** What a cue plays and how loud; `id` tells when the source changed and the player must change with it. */
interface CueSource {
  id: string;
  source: AudioSource;
  volume: number;
}

let packCue: (key: AppSoundKey) => PackCue | null = () => null;

/** Where the sounds of servers' packs come from (serverSoundPack); until set, none plays. */
export function setPackCueResolver(resolver: ((key: AppSoundKey) => PackCue | null) | null): void {
  packCue = resolver ?? (() => null);
}

function appSource(key: AppSoundKey): CueSource {
  const recorded = RECORDED[key];
  if (recorded !== undefined) return { id: `app:${key}`, source: recorded, volume: 1 };
  return { id: `app:${key}`, source: isSynthesized(key) ? { uri: synthesized(key) } : null, volume: 1 };
}

/** The person's own sound first, then the chosen server pack's, then the app's, as on the desktop. */
function cueSource(key: AppSoundKey): CueSource {
  const custom = customSoundUri(key);
  if (custom) return { id: custom, source: { uri: custom }, volume: 1 };
  const pack = packCue(key);
  if (pack) return { id: pack.uri, source: { uri: pack.uri }, volume: pack.gain };
  return appSource(key);
}

const players = new Map<AppSoundKey, { id: string; player: AudioPlayer }>();

function start(key: AppSoundKey, wanted: CueSource): void {
  try {
    let entry = players.get(key);
    if (!entry || entry.id !== wanted.id) {
      entry?.player.remove();
      entry = { id: wanted.id, player: createAudioPlayer(wanted.source) };
      players.set(key, entry);
    } else {
      void entry.player.seekTo(0);
    }
    entry.player.volume = wanted.volume;
    entry.player.play();
  } catch (error) {
    mobileLog.warn('AUDIO', `Could not play the ${key} cue`, { error: error instanceof Error ? error.message : String(error) });
  }
}

/** Plays one of the app's cues from the start, from whichever source applies; a cue that cannot play is only logged. */
export function playCue(key: AppSoundKey): void {
  start(key, cueSource(key));
}

/** The app's own sound for a cue, whatever replaces it for this person: what a server's pack leaves untouched. */
export function playAppCue(key: AppSoundKey): void {
  playPreview(appSource(key).source, 1);
}

export function stopCue(key: AppSoundKey): void {
  players.get(key)?.player.pause();
}

let preview: AudioPlayer | null = null;

/** Plays a sound once, apart from every cue, replacing the previous preview: a server's sound heard in its settings. */
export function playPreview(source: AudioSource, volume: number): void {
  try {
    preview?.remove();
    preview = createAudioPlayer(source);
    preview.volume = volume;
    preview.play();
  } catch (error) {
    preview = null;
    mobileLog.warn('AUDIO', 'Could not play a preview', { error: error instanceof Error ? error.message : String(error) });
  }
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
