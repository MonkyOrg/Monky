import { createAudioPlayer } from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';
import { RECENT_SOUND_EXTENSIONS, recentSoundMimeTypeSchema } from '@monky/shared';
import MonkySound from '../../../modules/monky-sound';
import { mobileLog } from '../../platform/log';
import { preferenceEvents, preferences } from '../preferences';
import { SoundboardPlayer, type ScratchFile, type SoundboardPlayback } from './player';

export type { SoundboardPlayback } from './player';

/** Where clips received as base64, and clips through the limiter, wait while they play; each goes when its clip ends. */
const PLAYING = new Directory(Paths.cache, 'soundboard-playing');

function warn(message: string, error: unknown): void {
  mobileLog.warn('AUDIO', message, { error: error instanceof Error ? error.message : String(error) });
}

function scratch(extension: string): File {
  if (!PLAYING.exists) PLAYING.create({ intermediates: true });
  return new File(PLAYING, `${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`);
}

function removable(file: File): ScratchFile {
  return {
    uri: file.uri,
    remove: () => {
      try {
        if (file.exists) file.delete();
      } catch (error) {
        warn('A soundboard clip could not be deleted', error);
      }
    },
  };
}

class PhoneSoundboardPlayer extends SoundboardPlayer {
  /** Plays a clip that arrived as base64, written aside in the cache until it ends. */
  public playBytes(clip: SoundboardPlayback & { base64: string; mimeType?: string }): void {
    const mimeType = recentSoundMimeTypeSchema.safeParse(clip.mimeType ?? 'audio/mpeg');
    let file: File;
    try {
      file = scratch(RECENT_SOUND_EXTENSIONS[mimeType.success ? mimeType.data : 'audio/mpeg']);
      file.writeSync(clip.base64, { encoding: 'base64' });
    } catch (error) {
      warn('A soundboard clip could not be written', error);
      return;
    }
    this.play({ ...clip, uri: file.uri, release: removable(file).remove });
  }
}

export const soundboardPlayer = new PhoneSoundboardPlayer({
  open(uri, ended) {
    const player = createAudioPlayer({ uri });
    const subscription = player.addListener('playbackStatusUpdate', status => { if (status.didJustFinish) ended(); });
    return {
      get volume() { return player.volume; },
      set volume(volume: number) { player.volume = volume; },
      get currentTime() { return player.currentTime; },
      play: () => player.play(),
      remove: () => {
        subscription.remove();
        player.remove();
      },
    };
  },
  limit: (input, output, level) => MonkySound.limit(input, output, level),
  scratch: () => removable(scratch('wav')),
  settings() {
    const { soundboardMuted, soundboardVolume, soundboardLimiterEnabled, soundboardLoudnessLimit } = preferences();
    return {
      volume: soundboardMuted ? 0 : Math.max(0, Math.min(1, soundboardVolume / 100)),
      limit: soundboardLimiterEnabled ? soundboardLoudnessLimit : null,
    };
  },
  warn,
});

preferenceEvents.on('changed', () => soundboardPlayer.applyVolume());

// Clips an earlier run left when it stopped mid-play.
try {
  if (PLAYING.exists) PLAYING.delete();
} catch (error) {
  warn('Old soundboard clips could not be cleared', error);
}
