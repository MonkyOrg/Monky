import path from 'path';

/** Windows paths compare case-insensitively, with either slash. */
export function normalizeWindowsPath(value: string): string {
  return path.win32.normalize(value.replace(/\//g, '\\')).toLowerCase().replace(/\\+$/, '');
}

/** Whether `file` lives under `folder`; the trailing separator keeps `Game` from claiming `Game Tools`. */
export function isInsideFolder(folder: string, file: string): boolean {
  const root = normalizeWindowsPath(folder);
  return !!root && normalizeWindowsPath(file).startsWith(`${root}\\`);
}

export function sameExecutable(a: string, b: string): boolean {
  return normalizeWindowsPath(a) === normalizeWindowsPath(b);
}

/**
 * Programs that live inside a game's folder without being the game: installers,
 * updaters, crash reporters, anti-cheat bootstraps and launchers. A window of
 * theirs says the game is being installed, fixed or about to start, not played.
 * Applies to every automatic source; only a game the person added by hand
 * overrides it.
 */
const AUXILIARY = new RegExp([
  '^unins\\d*', '^setup', 'install', 'updat', 'patcher', 'crash', 'bugsplat', 'errorreport', 'bugreport',
  'redist', 'dxsetup', 'dotnetfx', 'directx', 'prereq', 'easyanticheat', '^eac', '_eac$', '_be$',
  '^battleye', '^beservice', 'launcher', 'cefprocess', 'webhelper', '^cleanup$', '^touchup$',
].map(part => `(?:${part})`).join('|'));

export function isAuxiliaryExecutable(executable: string): boolean {
  const base = path.win32.basename(executable).toLowerCase().replace(/\.exe$/, '');
  return AUXILIARY.test(base);
}

/** Folders that hold many programs, never one game. */
const SHARED_ROOTS = new Set([
  'program files', 'program files (x86)', 'programdata', 'windows', 'users', 'xboxgames', 'windowsapps', 'games',
  'epic games', 'gog galaxy', 'gog games', 'ea games', 'origin games', 'ubisoft', 'ubisoft game launcher', 'steamapps',
  'common',
]);

/**
 * Whether an install folder is specific enough to stand for one game. A store
 * that records a drive or a shared root (`Program Files`, `XboxGames`) as an
 * install location would otherwise make every program under it that game.
 */
export function isGameFolder(folder: string): boolean {
  if (!path.win32.isAbsolute(folder)) return false;
  const parts = normalizeWindowsPath(folder).split('\\').filter(Boolean);
  return parts.length >= 2 && !SHARED_ROOTS.has(parts[parts.length - 1]);
}
