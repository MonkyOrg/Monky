import fs from 'fs';
import path from 'path';
import { LIMITS } from '@monky/shared';
import { isGameFolder } from './executables';
import type { RegistryKey } from './registry';

/** A game a store installed: the folder its programs live in and the title the store gives it. */
export interface InstalledGame {
  name: string;
  folder: string;
}

export interface StoreEnvironment {
  /** `%ProgramData%`, where Epic keeps its manifests. */
  programData: string;
  readRegistryTree(root: string): Promise<RegistryKey[]>;
}

const UNINSTALL_ROOTS = [
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];
/** Epic manifests are a few KB; a larger one is not a manifest. */
const MAX_MANIFEST_BYTES = 1024 * 1024;

/**
 * Every game Epic, GOG, Ubisoft Connect, Battle.net, the EA app and the Riot
 * Client say they installed, read from what each launcher keeps on this computer (#675). No
 * launcher is asked anything and nothing leaves the machine: a launcher that is
 * absent, or that changed its format, simply contributes nothing.
 */
export async function loadInstalledGames(env: StoreEnvironment): Promise<InstalledGame[]> {
  const [uninstall, gog, ubisoft] = await Promise.all([
    Promise.all(UNINSTALL_ROOTS.map(root => env.readRegistryTree(root))).then(trees => trees.flat()),
    env.readRegistryTree('HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games'),
    env.readRegistryTree('HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs'),
  ]);
  const games = [
    ...epicGames(env.programData),
    ...gogGames(gog),
    ...ubisoftGames(ubisoft, uninstall),
    ...publisherGames(uninstall),
    ...riotGames(uninstall),
  ];
  const seen = new Set<string>();
  return games.filter(game => {
    const key = game.folder.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function installedGame(name: unknown, folder: unknown): InstalledGame | null {
  if (typeof name !== 'string' || typeof folder !== 'string') return null;
  const title = name.trim().slice(0, LIMITS.MAX_ACTIVITY_NAME_LENGTH).trim();
  const location = folder.trim();
  if (!title || !isGameFolder(location)) return null;
  return { name: title, folder: path.win32.normalize(location) };
}

function compact(games: Array<InstalledGame | null>): InstalledGame[] {
  return games.filter((game): game is InstalledGame => game !== null);
}

/** `<ProgramData>\Epic\EpicGamesLauncher\Data\Manifests\*.item`: one JSON per installed app. */
function epicGames(programData: string): InstalledGame[] {
  const dir = path.join(programData, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  let entries: string[];
  try {
    entries = fs.readdirSync(dir).filter(entry => entry.toLowerCase().endsWith('.item'));
  } catch {
    return [];
  }
  return compact(entries.map(entry => {
    try {
      const file = path.join(dir, entry);
      if (fs.statSync(file).size > MAX_MANIFEST_BYTES) return null;
      const manifest: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (typeof manifest !== 'object' || manifest === null) return null;
      const fields = manifest as Record<string, unknown>;
      if (fields.bIsIncompleteInstall === true) return null;
      // Epic also installs plain applications (Unreal Engine, its own tools).
      const categories = fields.AppCategories;
      if (Array.isArray(categories) && !categories.includes('games')) return null;
      return installedGame(fields.DisplayName, fields.InstallLocation);
    } catch {
      return null;
    }
  }));
}

/** `GOG.com\Games\<id>`: `gameName` and `path` per installed game. */
function gogGames(keys: RegistryKey[]): InstalledGame[] {
  return compact(keys.map(key => installedGame(key.values.gameName, key.values.path)));
}

/** `Ubisoft\Launcher\Installs\<id>` holds the folder; the title is in its `Uplay Install <id>` uninstall entry. */
function ubisoftGames(installs: RegistryKey[], uninstall: RegistryKey[]): InstalledGame[] {
  const titles = new Map<string, string>();
  for (const key of uninstall) {
    const id = /^Uplay Install (\d+)$/.exec(key.name)?.[1];
    if (id && key.values.DisplayName) titles.set(id, key.values.DisplayName);
  }
  return compact(installs.map(key => installedGame(titles.get(key.name), key.values.InstallDir)));
}

/**
 * Battle.net and the EA app register each game they install as an ordinary
 * program, under their publisher's name. Their own launchers are registered the
 * same way, so those are left out by name.
 */
const PUBLISHERS = new Map([
  ['blizzard entertainment', new Set(['battle.net'])],
  ['electronic arts', new Set(['ea app', 'origin', 'ea desktop'])],
]);

function publisherGames(uninstall: RegistryKey[]): InstalledGame[] {
  return compact(uninstall.map(key => {
    const launchers = PUBLISHERS.get(key.values.Publisher?.trim().toLowerCase() ?? '');
    const name = key.values.DisplayName;
    if (!launchers || !name || launchers.has(name.trim().toLowerCase())) return null;
    return installedGame(name, key.values.InstallLocation);
  }));
}

/**
 * The Riot Client registers each game as `Riot Game <product>.<patchline>`
 * (`Riot Game league_of_legends.live`), with the whole install as its folder:
 * League of Legends' client and its match both live there, so the person shows
 * as playing from the lobby on. The Riot Client registers itself the same way,
 * as `Riot_Client`; Vanguard and the repair tool use other key names.
 */
function riotGames(uninstall: RegistryKey[]): InstalledGame[] {
  return compact(uninstall.map(key => {
    const product = /^Riot Game (.+)$/.exec(key.name)?.[1];
    if (!product || product.toLowerCase().startsWith('riot_client')) return null;
    if (!key.values.Publisher?.trim().toLowerCase().startsWith('riot games')) return null;
    return installedGame(key.values.DisplayName, key.values.InstallLocation);
  }));
}
