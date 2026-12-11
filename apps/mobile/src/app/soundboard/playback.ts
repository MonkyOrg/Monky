import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';
import { RECENT_SOUND_EXTENSIONS, recentSoundMimeTypeSchema } from '@monky/shared';
import { EventBus } from '@monky/client-core';
import { mobileLog } from '../../platform/log';
import { preferenceEvents, preferences } from '../preferences';

/** Where clips received as base64 wait while they play; each file goes when its clip ends. */
const PLAYING = new Directory(Paths.cache, 'soundboard-playing');

/** One clip sounding on this phone: someone's in the call, or a preview only this person hears. */
export interface SoundboardPlayback {
  /** Whose clip: a call participant's user id, or `local` / `recent-preview` for previews. */
  userId: string;
  userName: string;
  soundName: string;
}

interface Active extends SoundboardPlayback {
  player: AudioPlayer;
  stop: () => void;
}

/**
 * Plays soundboard clips as the desktop does: a newer clip of the same person replaces theirs,
 * different people play at the same time, the soundboard volume and mute apply (only for this
 * person), and a deafened call silences them without stopping them.
 */
class SoundboardPlayer {
  public readonly events = new EventBus<{ changed: void }>();
  private readonly playbacks = new Map<string, Active>();
  private deafened = false;

  constructor() {
    preferenceEvents.on('changed', () => this.applyVolume());
    // Clips an earlier run left when it stopped mid-play.
    try {
      if (PLAYING.exists) PLAYING.delete();
    } catch (error) {
      mobileLog.warn('AUDIO', 'Old soundboard clips could not be cleared', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  public list(): SoundboardPlayback[] {
    return [...this.playbacks.values()].map(({ userId, userName, soundName }) => ({ userId, userName, soundName }));
  }

  public isPlaying(userId: string): boolean {
    return this.playbacks.has(userId);
  }

  /** Plays the file at `uri`; `release` runs once the clip no longer plays, however it ended. */
  public play(clip: SoundboardPlayback & { uri: string; release?: () => void }): void {
    this.stop(clip.userId);
    let player: AudioPlayer;
    try {
      player = createAudioPlayer({ uri: clip.uri });
    } catch (error) {
      clip.release?.();
      mobileLog.warn('AUDIO', 'A soundboard clip could not play', { error: error instanceof Error ? error.message : String(error) });
      return;
    }
    let stopped = false;
    const subscription = player.addListener('playbackStatusUpdate', status => { if (status.didJustFinish) stop(); });
    const stop = () => {
      if (stopped) return;
      stopped = true;
      subscription.remove();
      player.remove();
      clip.release?.();
      if (this.playbacks.get(clip.userId)?.player === player) {
        this.playbacks.delete(clip.userId);
        this.events.emit('changed');
      }
    };
    this.playbacks.set(clip.userId, { userId: clip.userId, userName: clip.userName, soundName: clip.soundName, player, stop });
    player.volume = this.volume();
    player.play();
    this.events.emit('changed');
  }

  /** Plays a clip that arrived as base64, written aside in the cache until it ends. */
  public playBytes(clip: SoundboardPlayback & { base64: string; mimeType?: string }): void {
    const mimeType = recentSoundMimeTypeSchema.safeParse(clip.mimeType ?? 'audio/mpeg');
    const extension = RECENT_SOUND_EXTENSIONS[mimeType.success ? mimeType.data : 'audio/mpeg'];
    let file: File;
    try {
      if (!PLAYING.exists) PLAYING.create({ intermediates: true });
      file = new File(PLAYING, `${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`);
      file.writeSync(clip.base64, { encoding: 'base64' });
    } catch (error) {
      mobileLog.warn('AUDIO', 'A soundboard clip could not be written', { error: error instanceof Error ? error.message : String(error) });
      return;
    }
    this.play({ ...clip, uri: file.uri, release: () => { if (file.exists) file.delete(); } });
  }

  public stop(userId: string): void {
    this.playbacks.get(userId)?.stop();
  }

  public stopAll(): void {
    for (const playback of [...this.playbacks.values()]) playback.stop();
  }

  /** The call's deafen: clips go on, silent, as on the desktop. */
  public setDeafened(deafened: boolean): void {
    if (this.deafened === deafened) return;
    this.deafened = deafened;
    this.applyVolume();
  }

  private volume(): number {
    const { soundboardMuted, soundboardVolume } = preferences();
    return this.deafened || soundboardMuted ? 0 : Math.max(0, Math.min(1, soundboardVolume / 100));
  }

  private applyVolume(): void {
    const volume = this.volume();
    for (const playback of this.playbacks.values()) playback.player.volume = volume;
  }
}

export const soundboardPlayer = new SoundboardPlayer();
