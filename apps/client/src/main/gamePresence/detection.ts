import type { GameCatalog } from './catalog';
import type { CustomGames } from './customGames';
import { isAuxiliaryExecutable, isInsideFolder, normalizeWindowsPath } from './executables';
import type { MarkedGame } from './markers';
import type { InstalledGame } from './stores';

/** What detection needs of a native window. */
export interface GameWindow {
  processPath: string;
  title: string;
  isVisible: boolean;
  isIconic: boolean;
  isCloaked: boolean;
  isToolWindow: boolean;
}

/** A running game as this computer knows it; only `name` is ever published. */
export interface ResolvedGame {
  /** Stable local identity: the start time survives a rename, two games with one title stay apart. */
  key: string;
  name: string;
  /** The executable whose window was matched. */
  executable: string;
  /**
   * The install folder of a game a store or its installer placed there: every
   * program in it is that game, so sharing follows the game from its client to
   * the match (#812). Absent for games known only by their executable.
   */
  folder?: string;
}

export interface GameSources {
  custom: Pick<CustomGames, 'match'>;
  /** Deepest folder first, so a game installed inside another's folder is not taken for it. */
  installed: readonly InstalledGame[];
  marked(executable: string): MarkedGame | null;
  catalog: Pick<GameCatalog, 'match'>;
}

/** Deepest folder first; see `GameSources.installed`. */
export function byDepth(games: readonly InstalledGame[]): InstalledGame[] {
  return [...games].sort((a, b) => normalizeWindowsPath(b.folder).length - normalizeWindowsPath(a.folder).length);
}

/**
 * The game an executable belongs to, trying the most precise source first: a
 * game the person added, a store's install folder, a marker its installer left,
 * and the executable catalogue last. Installers, updaters, crash reporters and
 * launchers count only when the person added them by hand.
 */
export function resolveGame(executable: string, sources: GameSources): ResolvedGame | null {
  const custom = sources.custom.match(executable);
  if (custom) return { key: `custom:${custom.id}`, name: custom.name, executable };
  if (isAuxiliaryExecutable(executable)) return null;

  const installed = sources.installed.find(game => isInsideFolder(game.folder, executable));
  if (installed) {
    return { key: `folder:${normalizeWindowsPath(installed.folder)}`, name: installed.name, executable, folder: installed.folder };
  }

  const marked = sources.marked(executable);
  if (marked) return { key: `folder:${normalizeWindowsPath(marked.folder)}`, name: marked.name, executable, folder: marked.folder };

  const cataloged = sources.catalog.match(executable);
  return cataloged ? { key: `catalog:${normalizeWindowsPath(executable)}`, name: cataloged, executable } : null;
}

/** Windows a person could be playing in: shown or minimized, never hidden helpers. */
export function playableWindows<T extends GameWindow>(windows: readonly T[], excluded: (executable: string) => boolean): T[] {
  return windows.filter(window => window.processPath && !window.isCloaked && !window.isToolWindow
    && (window.isVisible || window.isIconic) && !excluded(window.processPath));
}

/**
 * The game running among these windows. The one already shown stays while it
 * still runs, so a second game opening does not swap the card back and forth;
 * otherwise the topmost window wins.
 */
export function findRunningGame(
  windows: readonly GameWindow[],
  resolve: (executable: string) => ResolvedGame | null,
  currentKey: string | null,
): ResolvedGame | null {
  const seen = new Set<string>();
  let first: ResolvedGame | null = null;
  for (const window of windows) {
    const id = normalizeWindowsPath(window.processPath);
    if (seen.has(id)) continue;
    seen.add(id);
    const game = resolve(window.processPath);
    if (!game) continue;
    if (game.key === currentKey) return game;
    first ??= game;
  }
  return first;
}
