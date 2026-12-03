import { app } from 'electron';
import * as screenAudio from '@monky/screen-audio';
import type { UserActivity } from '@monky/shared';
import path from 'path';
import { SteamPresence } from '../steamPresence';
import { GameCatalog } from './catalog';
import { CustomGames } from './customGames';
import { isInsideFolder, sameExecutable } from './executables';
import { GamePresence } from './GamePresence';
import { findMarkedGame } from './markers';
import { readRegistryTree } from './registry';
import { loadInstalledGames } from './stores';

/** `apps/client/game-catalog`, beside `dist-electron` both in the repository and in the packaged app. */
const CATALOG_FILE = path.join(__dirname, '..', '..', '..', 'game-catalog', 'games.json');

/** Game presence wired to this computer: its windows, its launchers and the app's data folder. Windows only. */
export function createDesktopGamePresence(onChange: (activity: UserActivity | null) => void): GamePresence {
  const windows = process.platform === 'win32';
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  return new GamePresence({
    createSteam: onSteamChange => new SteamPresence(() => onSteamChange()),
    listWindows: () => windows ? screenAudio.listWindows() : [],
    loadInstalledGames: async () => windows
      ? loadInstalledGames({ programData: process.env.ProgramData ?? 'C:\\ProgramData', readRegistryTree })
      : [],
    findMarkedGame,
    catalog: new GameCatalog(CATALOG_FILE),
    customGames: new CustomGames(path.join(app.getPath('userData'), 'game-presence.json')),
    readIcon: async executable => {
      const icon = await app.getFileIcon(executable, { size: 'normal' });
      return icon.isEmpty() ? undefined : icon.toPNG().toString('base64');
    },
    isExcluded: executable => sameExecutable(executable, process.execPath) || isInsideFolder(systemRoot, executable),
    now: () => Date.now(),
  }, onChange);
}

const iconUrls = new Map<string, string | null>();

/** The executable's icon as a data URL, kept for the app's lifetime like the screen picker's. */
export async function executableIconDataUrl(executable: string): Promise<string | undefined> {
  const key = executable.toLowerCase();
  if (!iconUrls.has(key)) {
    const icon = await app.getFileIcon(executable, { size: 'normal' }).catch(() => null);
    iconUrls.set(key, icon && !icon.isEmpty() ? icon.toDataURL() : null);
  }
  return iconUrls.get(key) ?? undefined;
}
