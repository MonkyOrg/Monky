import { EventBus } from '@monky/client-core';
import type { LimitedSound } from '../../../modules/monky-sound';

/** One clip sounding on this phone: someone's in the call, or a preview only this person hears. */
export interface SoundboardPlayback {
  /** Whose clip: a call participant's user id, or `local` / `recent-preview` for previews. */
  userId: string;
  userName: string;
  soundName: string;
}

/** A player on one clip's file, as expo-audio's. */
export interface ClipPlayer {
  volume: number;
  /** Seconds of the clip played so far. */
  readonly currentTime: number;
  play(): void;
  /** Stops it and frees it. */
  remove(): void;
}

/** A file set aside while a clip plays; `remove` deletes it whenever it runs, again too. */
export interface ScratchFile {
  uri: string;
  remove(): void;
}

/** What the player needs of the phone: expo-audio, the files, the native limiter and the settings. */
export interface PlayerPlatform {
  /** Opens a player on `uri`; `ended` runs when the clip plays to its end. Throws when the file cannot play. */
  open(uri: string, ended: () => void): ClipPlayer;
  /** Puts the clip at `input` through the soundboard limiter, written to `output`. */
  limit(input: string, output: string, level: number): Promise<LimitedSound>;
  scratch(): ScratchFile;
  /** The soundboard's volume, 0 to 1 and 0 when muted, and the limiter's ceiling (null while it is off). */
  settings(): { volume: number; limit: number | null };
  warn(message: string, error: unknown): void;
}

interface Active extends SoundboardPlayback {
  /** Null while the limiter prepares the clip. */
  player: ClipPlayer | null;
  /** How loud the clip was before the limit, block by block, when it went through the limiter. */
  sound: LimitedSound | null;
  stop: () => void;
}

/**
 * Plays soundboard clips as the desktop does: a newer clip of the same person replaces theirs,
 * different people play at the same time, the soundboard volume and mute apply (only for this
 * person), and a deafened call silences them without stopping them. With the limiter on, a clip
 * goes through it first (expo-audio cannot change a clip's sound while it plays), and plays as
 * it is when the phone cannot decode it.
 */
export class SoundboardPlayer {
  public readonly events = new EventBus<{ changed: void }>();
  private readonly playbacks = new Map<string, Active>();
  private readonly platform: PlayerPlatform;
  private deafened = false;

  constructor(platform: PlayerPlatform) {
    this.platform = platform;
  }

  public list(): SoundboardPlayback[] {
    return [...this.playbacks.values()].map(({ userId, userName, soundName }) => ({ userId, userName, soundName }));
  }

  /** Also while the limiter still prepares the clip: the person asked for it, and stopping it works. */
  public isPlaying(userId: string): boolean {
    return this.playbacks.has(userId);
  }

  /** Plays the file at `uri`; `release` runs once the clip no longer needs it, however it ended. */
  public play(clip: SoundboardPlayback & { uri: string; release?: () => void }): void {
    this.stop(clip.userId);
    let stopped = false;
    let sourceReleased = false;
    let output: ScratchFile | null = null;
    const releaseSource = () => {
      if (sourceReleased) return;
      sourceReleased = true;
      clip.release?.();
    };
    const active: Active = {
      userId: clip.userId, userName: clip.userName, soundName: clip.soundName, player: null, sound: null,
      stop: () => {
        if (stopped) return;
        stopped = true;
        active.player?.remove();
        releaseSource();
        output?.remove();
        if (this.playbacks.get(clip.userId) === active) {
          this.playbacks.delete(clip.userId);
          this.events.emit('changed');
        }
      },
    };
    const start = (uri: string, sound: LimitedSound | null) => {
      if (stopped) return;
      try {
        active.player = this.platform.open(uri, active.stop);
      } catch (error) {
        this.platform.warn('A soundboard clip could not play', error);
        active.stop();
        return;
      }
      active.sound = sound;
      active.player.volume = this.volume();
      active.player.play();
    };
    this.playbacks.set(clip.userId, active);
    this.events.emit('changed');

    const { limit } = this.platform.settings();
    if (limit === null) {
      start(clip.uri, null);
      return;
    }
    try {
      output = this.platform.scratch();
    } catch (error) {
      this.platform.warn('The soundboard limiter has no room for the clip; it plays as it is', error);
      start(clip.uri, null);
      return;
    }
    const limited = output;
    this.platform.limit(clip.uri, limited.uri, limit).then(sound => {
      // Stopped or replaced meanwhile: the limiter may have written the file after it was deleted.
      if (stopped) {
        limited.remove();
        return;
      }
      releaseSource();
      start(limited.uri, sound);
    }, (error: unknown) => {
      limited.remove();
      if (stopped) return;
      this.platform.warn('A soundboard clip could not go through the limiter; it plays as it is', error);
      start(clip.uri, null);
    });
  }

  /** How loud the clips playing now were before the limit, the loudest of them; null when none went through it. */
  public intensity(): number | null {
    let loudest: number | null = null;
    for (const { player, sound } of this.playbacks.values()) {
      if (!player || !sound) continue;
      const value = sound.intensities[Math.floor(player.currentTime / sound.blockSeconds)];
      if (value !== undefined) loudest = Math.max(loudest ?? 0, value);
    }
    return loudest;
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

  public applyVolume(): void {
    const volume = this.volume();
    for (const { player } of this.playbacks.values()) if (player) player.volume = volume;
  }

  private volume(): number {
    return this.deafened ? 0 : this.platform.settings().volume;
  }
}
