import fs from 'fs';
import { LIMITS } from '@monky/shared';

interface CatalogEntry {
  name: string;
  /** Lower case, `/`-separated, relative: the end of the executable's path. */
  suffix: string;
}

/**
 * The executable catalogue in `apps/client/game-catalog` (#675), consulted last,
 * for programs no store accounts for. It is optional by design: a missing or
 * malformed file is an empty catalogue, so removing that folder only removes
 * these matches. Its origin and curation are in the folder's README.
 */
export class GameCatalog {
  /** By file name, longest suffix first; `null` once loading failed. */
  private index?: Map<string, CatalogEntry[]> | null;

  constructor(private readonly file: string) {}

  /** The game this executable belongs to, or null. */
  public match(executable: string): string | null {
    const index = this.load();
    if (!index) return null;
    const normalized = executable.replace(/\\/g, '/').toLowerCase();
    const base = normalized.slice(normalized.lastIndexOf('/') + 1);
    for (const entry of index.get(base) ?? []) {
      if (normalized === entry.suffix || normalized.endsWith(`/${entry.suffix}`)) return entry.name;
    }
    return null;
  }

  private load(): Map<string, CatalogEntry[]> | null {
    if (this.index !== undefined) return this.index;
    this.index = null;
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const games = typeof parsed === 'object' && parsed !== null ? (parsed as { games?: unknown }).games : undefined;
      if (!Array.isArray(games)) return null;
      const index = new Map<string, CatalogEntry[]>();
      for (const game of games) {
        if (!Array.isArray(game) || typeof game[0] !== 'string' || !Array.isArray(game[1])) continue;
        const name = game[0].trim().slice(0, LIMITS.MAX_ACTIVITY_NAME_LENGTH).trim();
        if (!name) continue;
        for (const suffix of game[1]) {
          if (typeof suffix !== 'string' || !suffix.endsWith('.exe')) continue;
          const base = suffix.slice(suffix.lastIndexOf('/') + 1);
          const entries = index.get(base) ?? [];
          entries.push({ name, suffix });
          index.set(base, entries);
        }
      }
      for (const entries of index.values()) entries.sort((a, b) => b.suffix.length - a.suffix.length);
      this.index = index;
    } catch {
      // No catalogue: every other source keeps working.
    }
    return this.index;
  }
}
