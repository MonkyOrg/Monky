'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const shared = require('@monky/shared');
const { loadMain } = require('./mainModules.cjs');

const { parseRegFile } = loadMain('gamePresence/registry');
const { loadInstalledGames } = loadMain('gamePresence/stores');
const { findMarkedGame } = loadMain('gamePresence/markers');
const { GameCatalog } = loadMain('gamePresence/catalog');
const { resolveGame } = loadMain('gamePresence/detection');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monky-games-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function key(keyPath, values) {
  return { path: keyPath, name: keyPath.slice(keyPath.lastIndexOf('\\') + 1), values };
}

test('the registry export keeps accents, escapes and the default value', () => {
  const keys = parseRegFile('\uFEFFWindows Registry Editor Version 5.00\r\n\r\n'
    + '[HKEY_LOCAL_MACHINE\\SOFTWARE\\GOG.com\\Games\\1207658924]\r\n'
    + '"gameName"="Pokémon \\"Edição\\""\r\n"path"="C:\\\\GOG Games\\\\Witcher"\r\n"size"=dword:00000001\r\n@="padrão"\r\n');
  assert.deepEqual(keys, [key('HKEY_LOCAL_MACHINE\\SOFTWARE\\GOG.com\\Games\\1207658924', {
    gameName: 'Pokémon "Edição"', path: 'C:\\GOG Games\\Witcher', '@': 'padrão',
  })]);
});

test('every launcher contributes its installed games, never its own tools or a shared folder', async (t) => {
  const programData = tempDir(t);
  const manifests = path.join(programData, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  write(path.join(manifests, 'a.item'), JSON.stringify({
    DisplayName: 'Rocket League®', InstallLocation: 'C:\\Program Files\\Epic Games\\rocketleague', AppCategories: ['public', 'games'],
  }));
  write(path.join(manifests, 'b.item'), JSON.stringify({
    DisplayName: 'Unreal Engine', InstallLocation: 'C:\\Program Files\\Epic Games\\UE_5.4', AppCategories: ['applications'],
  }));
  write(path.join(manifests, 'c.item'), JSON.stringify({
    DisplayName: 'Half Installed', InstallLocation: 'C:\\Program Files\\Epic Games\\half', bIsIncompleteInstall: true,
  }));
  write(path.join(manifests, 'broken.item'), '{');

  const uninstall = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
  const trees = {
    [uninstall]: [
      key(`${uninstall}\\Uplay Install 635`, { DisplayName: 'Assassin\'s Creed Origins' }),
      key(`${uninstall}\\Battle.net`, { DisplayName: 'Battle.net', Publisher: 'Blizzard Entertainment', InstallLocation: 'C:\\Program Files (x86)\\Battle.net' }),
      key(`${uninstall}\\Diablo IV`, { DisplayName: 'Diablo IV', Publisher: 'Blizzard Entertainment', InstallLocation: 'D:\\Diablo IV' }),
      key(`${uninstall}\\{EA}`, { DisplayName: 'EA SPORTS FC 26', Publisher: 'Electronic Arts', InstallLocation: 'C:\\Program Files\\EA Games\\EA SPORTS FC 26\\' }),
      key(`${uninstall}\\{EAapp}`, { DisplayName: 'EA app', Publisher: 'Electronic Arts', InstallLocation: 'C:\\Program Files\\Electronic Arts\\EA Desktop' }),
      key(`${uninstall}\\Editor`, { DisplayName: 'Some Editor', Publisher: 'Someone', InstallLocation: 'C:\\Program Files\\Editor' }),
      key(`${uninstall}\\Riot Game league_of_legends.live`, { DisplayName: 'League of Legends', Publisher: 'Riot Games, Inc', InstallLocation: 'D:/games/Riot Games/League of Legends' }),
      key(`${uninstall}\\Riot Game Riot_Client.`, { DisplayName: 'Riot Client ', Publisher: 'Riot Games, Inc', InstallLocation: 'D:/games/Riot Games/Riot Client' }),
      key(`${uninstall}\\Riot Vanguard`, { DisplayName: 'Riot Vanguard', Publisher: 'Riot Games, Inc.', InstallLocation: 'C:\\Program Files\\Riot Vanguard' }),
      key(`${uninstall}\\Riot Game fake.live`, { DisplayName: 'Not Riot', Publisher: 'Someone', InstallLocation: 'D:\\Fake' }),
    ],
    'HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games': [
      key('HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\1', { gameName: 'The Witcher', path: 'D:\\GOG Games\\The Witcher' }),
      key('HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\2', { gameName: 'Everything', path: 'D:\\' }),
    ],
    'HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs': [
      key('HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs\\635', { InstallDir: 'D:/Ubisoft Games/Assassin\'s Creed Origins/' }),
      key('HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs\\7', { InstallDir: 'C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher\\games' }),
    ],
  };
  const games = await loadInstalledGames({ programData, readRegistryTree: async root => trees[root] ?? [] });
  assert.deepEqual(games.map(game => game.name).sort(), [
    'Assassin\'s Creed Origins', 'Diablo IV', 'EA SPORTS FC 26', 'League of Legends', 'Rocket League®', 'The Witcher',
  ]);
  // The client (lobby) and the match share the install folder, so both are the same game.
  const league = games.find(game => game.name === 'League of Legends');
  assert.equal(league.folder, path.win32.normalize('D:/games/Riot Games/League of Legends'));
  const sources = { custom: { match: () => null }, installed: games, marked: () => null, catalog: { match: () => null } };
  const client = resolveGame('D:\\games\\Riot Games\\League of Legends\\LeagueClientUx.exe', sources);
  const match = resolveGame('D:\\games\\Riot Games\\League of Legends\\Game\\League of Legends.exe', sources);
  assert.equal(client.name, 'League of Legends');
  assert.equal(match.key, client.key, 'entering a match keeps the same game, and its start time');
  assert.equal(match.folder, league.folder, 'sharing follows the game through its whole folder');
  assert.equal(resolveGame('D:\\games\\Riot Games\\Riot Client\\RiotClientUx.exe', sources), null);
  assert.equal(games.find(game => game.name === 'Assassin\'s Creed Origins').folder,
    path.win32.normalize('D:/Ubisoft Games/Assassin\'s Creed Origins/'));
});

test('EA and Xbox games are recognised by the file their installer left at the game root', (t) => {
  const root = tempDir(t);
  const ea = path.join(root, 'EA Games', 'Mass Effect');
  write(path.join(ea, '__Installer', 'installerdata.xml'), '<DiPManifest><gameTitles>'
    + '<gameTitle locale="pt_BR">Efeito de Massa</gameTitle><gameTitle locale="en_US">Mass Effect &amp; Friends</gameTitle>'
    + '</gameTitles></DiPManifest>');
  assert.deepEqual(findMarkedGame(path.join(ea, 'Binaries', 'Win64', 'MassEffect.exe')),
    { name: 'Mass Effect & Friends', folder: ea });

  const xbox = path.join(root, 'XboxGames', 'Starfield', 'Content');
  write(path.join(xbox, 'MicrosoftGame.config'), '<Game><ShellVisuals DefaultDisplayName="ms-resource:Title" /></Game>');
  assert.deepEqual(findMarkedGame(path.join(xbox, 'Starfield.exe')), { name: 'Starfield', folder: xbox });

  // The walk stops at a shared root: a marker there names no single game.
  write(path.join(root, 'XboxGames', 'MicrosoftGame.config'), '<Game><ShellVisuals DefaultDisplayName="Wrong" /></Game>');
  assert.equal(findMarkedGame(path.join(root, 'XboxGames', 'Other', 'tool.exe')), null);
});

test('the catalogue matches by path suffix, and a missing catalogue is simply empty', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'games.json');
  write(file, JSON.stringify({ format: 1, games: [
    ['VALORANT', ['win64/valorant-win64-shipping.exe']],
    ['Hollow Knight', ['hollow_knight.exe']],
    ['Spider-Man 3', ['spider-man 3/game.exe']],
  ] }));
  const catalog = new GameCatalog(file);
  assert.equal(catalog.match('C:\\Riot Games\\VALORANT\\live\\ShooterGame\\Binaries\\Win64\\VALORANT-Win64-Shipping.exe'), 'VALORANT');
  assert.equal(catalog.match('D:\\Games\\Hollow Knight\\hollow_knight.exe'), 'Hollow Knight');
  assert.equal(catalog.match('D:\\Games\\Spider-Man 3\\Game.exe'), 'Spider-Man 3');
  assert.equal(catalog.match('D:\\Other\\game.exe'), null, 'the folder is what tells generic names apart');
  assert.equal(catalog.match('D:\\Games\\xhollow_knight.exe'), null);
  assert.equal(new GameCatalog(path.join(dir, 'absent.json')).match('D:\\Games\\Hollow Knight\\hollow_knight.exe'), null);
});

test('a game added by hand wins, and helpers inside a game folder never count as playing', () => {
  const sources = (custom = null) => ({
    custom: { match: () => custom },
    installed: [
      { name: 'Expansion', folder: 'C:\\Games\\Base\\Expansion' },
      { name: 'Base', folder: 'C:\\Games\\Base' },
    ],
    marked: () => null,
    catalog: { match: () => 'From catalogue' },
  });
  assert.equal(resolveGame('C:\\Games\\Base\\Expansion\\x.exe', sources()).name, 'Expansion', 'the deepest folder wins');
  assert.equal(resolveGame('C:\\Games\\Base\\base.exe', sources()).name, 'Base');
  for (const helper of ['UnityCrashHandler64.exe', 'Launcher.exe', 'RocketLeague_EAC.exe', 'unins000.exe', 'Updater.exe']) {
    assert.equal(resolveGame(`C:\\Games\\Base\\${helper}`, sources()), null, helper);
  }
  assert.equal(resolveGame('C:\\Games\\Base\\Launcher.exe', sources({ id: 'm', name: 'Mine' })).name, 'Mine');
  assert.equal(resolveGame('C:\\Elsewhere\\x.exe', sources()).name, 'From catalogue');
});

/** GamePresence with every outside dependency modeled, and its timer driven by hand. */
function presenceFixture(t, { windows = [], installed = [], steam = null } = {}) {
  const dir = tempDir(t);
  const intervals = [];
  const fakeTimers = {
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => {},
  };
  const { GamePresence } = loadMain('gamePresence/GamePresence', { globals: fakeTimers });
  const { CustomGames } = loadMain('gamePresence/customGames');
  const state = { windows, installed, now: 1_000, steam, emitted: [] };
  const steamSource = { setEnabled() {}, getCurrent: () => state.steam, currentGameFolders: async () => ['C:\\Steam\\common\\Game'] };
  let steamChanged = () => {};
  const presence = new GamePresence({
    createSteam: onChange => { steamChanged = onChange; return steamSource; },
    listWindows: () => state.windows,
    loadInstalledGames: async () => state.installed,
    findMarkedGame: () => null,
    catalog: { match: executable => executable.endsWith('hollow_knight.exe') ? 'Hollow Knight' : null },
    customGames: new CustomGames(path.join(dir, 'game-presence.json')),
    readIcon: async () => 'iVBORw0KGgoAAAANSUhEUg==',
    isExcluded: executable => executable.startsWith('C:\\Windows\\'),
    now: () => state.now,
  }, activity => state.emitted.push(activity));
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const tick = async () => { for (const fn of intervals) fn(); await settle(); };
  return { presence, state, settle, tick, steamChanged: () => steamChanged(), file: path.join(dir, 'game-presence.json') };
}

function window(processPath, title = '', flags = {}) {
  return { processPath, title, isVisible: true, isIconic: false, isCloaked: false, isToolWindow: false, ...flags };
}

test('a recognised window becomes a detected game that keeps its start while it runs, and Steam wins', async (t) => {
  const f = presenceFixture(t, {
    windows: [window('C:\\Windows\\explorer.exe'), window('D:\\Games\\Hollow Knight\\hollow_knight.exe', 'Hollow Knight')],
  });
  f.presence.setEnabled(true);
  await f.settle();
  const detected = { source: 'detected', name: 'Hollow Knight', startedAt: 1_000, iconBase64: 'iVBORw0KGgoAAAANSUhEUg==' };
  assert.deepEqual(f.presence.getCurrent(), detected);
  assert.equal(shared.userActivitySchema.safeParse(detected).success, true);
  assert.deepEqual(await f.presence.currentGameTarget(), {
    folders: [], executables: ['D:\\Games\\Hollow Knight\\hollow_knight.exe'],
  });

  f.state.now = 50_000;
  await f.tick();
  assert.equal(f.presence.getCurrent().startedAt, 1_000, 'the same game is not a new match every poll');
  assert.equal(f.state.emitted.length, 1);

  f.state.steam = { source: 'steam', appId: 1, name: 'Moonlighter', startedAt: 2 };
  f.steamChanged();
  assert.deepEqual(f.presence.getCurrent(), f.state.steam);
  assert.deepEqual(await f.presence.currentGameTarget(), { folders: ['C:\\Steam\\common\\Game'], executables: [] });

  f.state.steam = null;
  f.steamChanged();
  f.state.windows = [];
  await f.tick();
  await f.tick();
  assert.equal(f.presence.getCurrent(), null);
  assert.deepEqual(f.state.emitted.map(activity => activity?.name ?? null), ['Hollow Knight', 'Moonlighter', 'Hollow Knight', null]);
});

test('a poll between two windows of a game neither ends it nor restarts its play time (#812)', async (t) => {
  const folder = 'D:\\Riot Games\\League of Legends';
  const f = presenceFixture(t, {
    installed: [{ name: 'League of Legends', folder }],
    windows: [window(`${folder}\\Game\\League of Legends.exe`)],
  });
  f.presence.setEnabled(true);
  await f.settle();

  for (const executable of ['LeagueClientUx.exe', 'Game\\League of Legends.exe']) {
    f.state.now += 10_000;
    f.state.windows = [];
    await f.tick();
    assert.equal(f.presence.getCurrent()?.name, 'League of Legends');
    f.state.now += 10_000;
    f.state.windows = [window(`${folder}\\${executable}`)];
    await f.tick();
    assert.equal(f.presence.getCurrent()?.startedAt, 1_000);
  }
  assert.equal(f.state.emitted.length, 1);

  f.state.windows = [];
  await f.tick();
  await f.tick();
  assert.equal(f.presence.getCurrent(), null, 'a game that stays without a window is over');
});

test('a game added by hand applies at once, persists, and removing it stops the game', async (t) => {
  const f = presenceFixture(t, { windows: [window('E:\\Indie\\Thing.exe', 'Thing v1.2')] });
  f.presence.setEnabled(true);
  await f.settle();
  assert.equal(f.presence.getCurrent(), null);

  const [candidate] = await f.presence.listCandidates();
  assert.deepEqual({ ...candidate, id: undefined }, { id: undefined, title: 'Thing v1.2', executable: 'E:\\Indie\\Thing.exe' });
  assert.deepEqual(f.presence.addCustomGame('not-a-candidate', 'Thing'), { ok: false, reason: 'expired' });
  assert.deepEqual(f.presence.addCustomGame(candidate.id, '   '), { ok: false, reason: 'invalid-name' });
  const added = f.presence.addCustomGame(candidate.id, '  Thing  ');
  assert.equal(added.ok, true);
  assert.deepEqual(added.games.map(({ name, executable }) => ({ name, executable })), [{ name: 'Thing', executable: 'Thing.exe' }]);
  assert.doesNotMatch(fs.readFileSync(f.file, 'utf8'), /candidate/);
  await f.settle();
  assert.equal(f.presence.getCurrent()?.name, 'Thing', 'no need to wait for the next poll');

  f.presence.removeCustomGame(added.games[0].id);
  await f.settle();
  assert.equal(f.presence.getCurrent(), null);

  // An id from a listing too old is refused rather than resolved to whatever program it once meant.
  const [later] = await f.presence.listCandidates();
  f.state.now += 11 * 60_000;
  assert.deepEqual(f.presence.addCustomGame(later.id, 'Thing'), { ok: false, reason: 'expired' });
});

test('turning detection off clears the game and drops an answer still on its way', async (t) => {
  const f = presenceFixture(t, { windows: [window('D:\\Games\\Hollow Knight\\hollow_knight.exe')] });
  f.presence.setEnabled(true);
  f.presence.setEnabled(false);
  await f.settle();
  assert.equal(f.presence.getCurrent(), null);
  assert.deepEqual(f.state.emitted, [null]);
  assert.deepEqual(await f.presence.currentGameTarget(), { folders: [], executables: [] });
});
