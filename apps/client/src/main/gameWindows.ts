import type { NativeWindowInfo } from '@monky/screen-audio';
import { isInsideFolder, sameExecutable } from './gamePresence/executables';

/** Which windows sharing the game captures (#763). */
export interface GameWindowTarget {
  folders: string[];
  executables: string[];
}

export interface ListedWindow {
  id: string;
  window: Pick<NativeWindowInfo, 'processPath' | 'isVisible' | 'isIconic' | 'isCloaked' | 'isToolWindow'>;
}

/**
 * Source ids of the windows that belong to the game (#763): a Steam game's are
 * the ones whose executable lives under one of its install folders; any other
 * game's, the ones of the very program that was recognised, so a launcher or a
 * tool in the same folder is never captured in its place.
 *
 * Compared case-insensitively with normalized separators, because Windows paths
 * are, and Steam writes library paths with either slash.
 */
export function gameWindowIds(windows: readonly ListedWindow[], target: GameWindowTarget): string[] {
  if (target.folders.length === 0 && target.executables.length === 0) return [];
  return windows.filter(({ window }) => {
    if (window.isCloaked || window.isToolWindow || (!window.isVisible && !window.isIconic)) return false;
    return target.executables.some(executable => sameExecutable(executable, window.processPath))
      || target.folders.some(folder => isInsideFolder(folder, window.processPath));
  }).map(({ id }) => id);
}
