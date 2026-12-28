import type { NativeWindowInfo } from '@monky/screen-audio';
import { isAuxiliaryExecutable, isInsideFolder, sameExecutable } from './gamePresence/executables';

/** Which windows sharing the game captures (#763). */
export interface GameWindowTarget {
  folders: string[];
  executables: string[];
}

export interface ListedWindow {
  id: string;
  window: Pick<NativeWindowInfo, 'processPath' | 'isVisible' | 'isIconic' | 'isCloaked' | 'isToolWindow'>
    & Partial<Pick<NativeWindowInfo, 'processCreationTime100ns'>>;
}

const onScreen = (window: ListedWindow['window']): boolean => window.isVisible && !window.isIconic;

/**
 * Source ids of the windows that belong to the game (#763), the ones on screen
 * first: under one of its install folders when it has them, otherwise those of
 * the very program that was recognised. Inside a folder, installers, crash
 * reporters and launchers are left out, as game detection leaves them out, so
 * one of them is never captured in the game's place.
 *
 * Compared case-insensitively with normalized separators, because Windows paths
 * are, and Steam writes library paths with either slash.
 */
export function gameWindowIds(windows: readonly ListedWindow[], target: GameWindowTarget): string[] {
  if (target.folders.length === 0 && target.executables.length === 0) return [];
  const matches = windows.filter(({ window }) => {
    if (window.isCloaked || window.isToolWindow || (!window.isVisible && !window.isIconic)) return false;
    return target.executables.some(executable => sameExecutable(executable, window.processPath))
      || (!isAuxiliaryExecutable(window.processPath)
        && target.folders.some(folder => isInsideFolder(folder, window.processPath)));
  });
  return [...matches.filter(({ window }) => onScreen(window)), ...matches.filter(({ window }) => !onScreen(window))]
    .map(({ id }) => id);
}

/** Whether `window`'s program started after `than`'s: unknown start times never count as newer. */
function startedLater(window: ListedWindow['window'], than: ListedWindow['window']): boolean {
  const own = window.processCreationTime100ns, other = than.processCreationTime100ns;
  return !!own && !!other && /^\d+$/.test(own) && /^\d+$/.test(other) && BigInt(own) > BigInt(other);
}

/**
 * The window a live game share moves to (#812), or null to stay. League of
 * Legends swaps its client for the match and back: the captured window closes
 * or hides (a hidden window is not listed), and any other window of the game on
 * screen takes over. A captured window that is only minimized is an alt-tab, so
 * it gives way only to a program the game started after it, such as the match
 * opening over a minimized client; a client left open beside the match never
 * takes the share from it.
 */
export function nextGameWindowId(windows: readonly ListedWindow[], target: GameWindowTarget, currentId: string): string | null {
  const current = windows.find(({ id }) => id === currentId)?.window;
  if (current && onScreen(current) && !current.isCloaked) return null;
  const minimized = current && !current.isCloaked ? current : null;
  const candidates = new Map(windows.map(({ id, window }) => [id, window]));
  return gameWindowIds(windows, target).find(id => {
    const window = candidates.get(id);
    return id !== currentId && !!window && onScreen(window) && (!minimized || startedLater(window, minimized));
  }) ?? null;
}

/**
 * Remembers which game each offered window belongs to, so a live share only ever
 * moves within the game the person agreed to stream (#812). Asking what is being
 * played at that moment instead would lose the game while it has no window, or
 * send the share to another game that happens to be open.
 */
export class GameWindowFollower {
  private readonly targets = new Map<string, GameWindowTarget>();

  public find(windows: readonly ListedWindow[], target: GameWindowTarget): string[] {
    const ids = gameWindowIds(windows, target);
    for (const id of ids) this.targets.set(id, target);
    return ids;
  }

  public next(windows: readonly ListedWindow[], currentId: string): string | null {
    const target = this.targets.get(currentId);
    if (!target) return null;
    const id = nextGameWindowId(windows, target, currentId);
    if (id !== null) this.targets.set(id, target);
    return id;
  }
}
