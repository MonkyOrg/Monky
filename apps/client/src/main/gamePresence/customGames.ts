import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { LIMITS } from '@monky/shared';
import { writeFileAtomicSync } from '../atomicFile';
import { normalizeWindowsPath } from './executables';

export interface CustomGame {
  id: string;
  name: string;
  /** Full path of the executable; it never leaves this computer. */
  executable: string;
}

/** Plenty for anyone's library, and a bound on what is read back. */
export const MAX_CUSTOM_GAMES = 200;

/** Trimmed and within the activity limit, or null when nothing is left. */
export function customGameName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name && name.length <= LIMITS.MAX_ACTIVITY_NAME_LENGTH ? name : null;
}

/**
 * Games the person told Monky about (#675): an executable and the title to
 * show while it runs. Kept per computer in the app's data folder, not with the
 * synced settings, because the paths only mean something here.
 */
export class CustomGames {
  private games: CustomGame[];

  constructor(private readonly file: string) {
    this.games = readGames(file);
  }

  public list(): readonly CustomGame[] {
    return this.games;
  }

  public match(executable: string): CustomGame | null {
    const target = normalizeWindowsPath(executable);
    return this.games.find(game => normalizeWindowsPath(game.executable) === target) ?? null;
  }

  /** Adds the game, or renames it when the executable is already listed. Null when the list is full. */
  public add(name: string, executable: string): CustomGame | null {
    const existing = this.match(executable);
    if (existing) {
      const renamed = { ...existing, name };
      this.save(this.games.map(game => game.id === existing.id ? renamed : game));
      return renamed;
    }
    if (this.games.length >= MAX_CUSTOM_GAMES) return null;
    const game = { id: randomUUID(), name, executable: path.win32.normalize(executable) };
    this.save([...this.games, game]);
    return game;
  }

  public remove(id: string): boolean {
    const next = this.games.filter(game => game.id !== id);
    if (next.length === this.games.length) return false;
    this.save(next);
    return true;
  }

  private save(games: CustomGame[]): void {
    writeFileAtomicSync(this.file, `${JSON.stringify({ format: 1, games }, null, 2)}\n`);
    this.games = games;
  }
}

function readGames(file: string): CustomGame[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    const games = typeof parsed === 'object' && parsed !== null ? (parsed as { games?: unknown }).games : undefined;
    if (!Array.isArray(games)) return [];
    const valid: CustomGame[] = [];
    for (const game of games.slice(0, MAX_CUSTOM_GAMES)) {
      if (typeof game !== 'object' || game === null) continue;
      const { id, name, executable } = game as Record<string, unknown>;
      const title = customGameName(name);
      if (typeof id === 'string' && id && title && typeof executable === 'string' && path.win32.isAbsolute(executable)) {
        valid.push({ id, name: title, executable });
      }
    }
    return valid;
  } catch {
    return [];
  }
}
