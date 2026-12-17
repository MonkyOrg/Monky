const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');
const shared = require('@monky/shared');
const { loadMain, fakeIpcMain } = require('./mainModules.cjs');

function fixture(compatibility, options = {}) {
  const handlers = new Map();
  const events = new Map();
  const actions = [];
  const sent = [];
  let metadataCalls = 0;
  let updaterLoads = 0;
  let fetchSignal;
  const request = async (url, init) => {
    fetchSignal = init.signal;
    if (options.fetch) return options.fetch(init.signal, String(url));
    return new Response(JSON.stringify({
      tag_name: 'v18.0.0-beta', prerelease: true, assets: [
        { name: 'Monky-18.0.0-beta-mac-arm64.dmg', browser_download_url: 'https://github.com/asset.dmg' },
      ],
    }));
  };
  class CancellationToken {
    cancelled = false;
    cancel() { this.cancelled = true; this.onCancel?.(); }
    dispose() {}
  }
  const feedChecks = [];
  const updater = {
    on: (name, handler) => events.set(name, handler),
    setFeedURL: (value) => actions.push({ feed: value }),
    checkForUpdates: async () => {
      actions.push('check');
      feedChecks.push({ allowDowngrade: updater.allowDowngrade });
      if (options.feedCheck) await options.feedCheck();
      return { updateInfo: { version: options.feedVersion ?? '18.0.0-beta' } };
    },
    downloadUpdate: async token => {
      actions.push('download');
      if (options.download) await options.download(token, events);
    },
    quitAndInstall: () => assert.fail('No fixture may install or quit the actual application'),
  };
  const dependencies = new Map([
    ['electron', {
      app: { isPackaged: true, getVersion: () => options.version ?? '17.0.3-beta', getPath: () => 'synthetic-temp' },
      net: { fetch: request },
      shell: { openPath: async () => { actions.push('openDmg'); return ''; } },
    }],
    ['electron-updater', { autoUpdater: updater, CancellationToken }],
    ['@monky/shared', { ...shared, fetchVersionReleaseNotes: async () => ({ status: 'unavailable' }),
      fetchReleaseCompatibility: async (_v, _fetch, signal) => {
        metadataCalls++;
        if (options.metadata) return options.metadata(signal);
        return compatibility;
      } }],
    ['./i18n', { mt: (key) => key }],
    ['./updateInstall', { consumeUpdateOutcome: () => null, beginUpdateInstall: options.beginUpdateInstall
      ?? (() => assert.fail('No installer')) }],
    ['./updateLog', { updateLog() {} }],
    ['./updateDownload', { downloadToFile: async (_url, _path, signal, progress) => {
      if (options.macDownload) return options.macDownload(signal, progress);
    } }],
    ['./updateMetadataRequest', { requestUpdateMetadata: request }],
  ]);
  const main = path.resolve(__dirname, '../src/main');
  const cache = new Map();
  const load = (name) => {
    if (cache.has(name)) return cache.get(name);
    const filename = path.join(main, `${name}.ts`);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    cache.set(name, module.exports);
    vm.runInNewContext(code, {
      module, exports: module.exports, __dirname: main, __filename: filename,
      require(id) {
        if (id === 'electron-updater') updaterLoads++;
        if (dependencies.has(id)) return dependencies.get(id);
        if (id === './updateVersions' || id === './appVersion') return load(id.slice(2));
        assert.ok(['fs', 'https', 'path'].includes(id), `Unexpected dependency ${id}`);
        return require(id);
      },
      process: { platform: options.platform ?? 'win32', arch: 'arm64' },
      console, Buffer, URL, AbortController, AbortSignal,
      setTimeout: (callback, ms) => { assert.ok(ms >= 1000); return 0; },
      clearTimeout, setImmediate,
    }, { filename });
    return module.exports;
  };
  // The real registry is exercised by ipcRegistry.test; here every call already comes from the main window.
  const registry = options.registry ?? {
    handle: (name, _policy, handler) => handlers.set(name, handler),
    send: (_to, ...args) => { sent.push(args); return true; },
    onDispose() {},
  };
  load('updater').registerUpdaterIpc(registry, { window: options.window ?? { isDestroyed: () => false },
    getInventory: options.inventory ?? (async () => []) });
  return { handlers, actions, events, sent, updater, load, metadataCalls: () => metadataCalls, fetchSignal: () => fetchSignal,
    updaterLoads: () => updaterLoads, feedChecks };
}

test('desktop detection does not fetch bot metadata or warn remote-only users', async () => {
  const compatibility = {
    status: 'available',
    manifest: { schemaVersion: 1, version: '18.0.0-beta', protocolVersion: 16, botSdkVersion: '18.0.0-beta' },
  };
  const { handlers, actions } = fixture(compatibility);
  const result = await handlers.get(shared.UPDATER_IPC.check)();
  assert.equal(result.ok, true);
  assert.equal(result.available, true);
  assert.equal(result.version, '18.0.0-beta');
  assert.equal(result.compatibility, undefined);
  assert.deepEqual(actions, []);
});

const manifest = { status: 'available', manifest: {
  schemaVersion: 1, version: '18.0.0-beta', protocolVersion: 40, minimumBotProtocol: 24, botSdkVersion: '18.0.0-beta',
} };
const bots = [
  { id: 'compatible', name: 'Compatible', protocolVersion: 30 },
  { id: 'old', name: '<Old bot>', protocolVersion: 23 },
  { id: 'unknown', name: 'Offline unknown', protocolVersion: null },
  { id: 'future', name: 'Newer SDK', protocolVersion: 41 },
];
test('local preflight compares each saved bot against the target protocol floor, not the client protocol', async () => {
  const f = fixture(manifest, { inventory: async () => [{ serverId: 'a', serverName: 'Stopped server', bots }] });
  await f.handlers.get(shared.UPDATER_IPC.check)(null, 'check');
  const result = await f.handlers.get(shared.UPDATER_IPC.preflight)(null, '18.0.0-beta', 'assess');
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.warnings)), [{
    serverName: 'Stopped server', bots: [
      { name: '<Old bot>', status: 'incompatible' }, { name: 'Offline unknown', status: 'unknown' },
      { name: 'Newer SDK', status: 'unknown' },
    ],
  }]);
  assert.equal(f.metadataCalls(), 1);
  assert.deepEqual(f.actions, []);
});

test('no local bots skips metadata; missing metadata only marks registered local bots as unknown', async () => {
  for (const hasBots of [false, true]) {
    const f = fixture({ status: 'unavailable', reason: 'timeout' }, {
      inventory: async () => [{ serverId: 'a', serverName: 'Local', bots: hasBots ? bots : [] }],
    });
    await f.handlers.get(shared.UPDATER_IPC.check)();
    const result = await f.handlers.get(shared.UPDATER_IPC.preflight)(null, '18.0.0-beta', 'assess');
    assert.equal(result.ok, true);
    assert.equal(f.metadataCalls(), hasBots ? 1 : 0);
    assert.equal(result.warnings.length, hasBots ? 1 : 0);
    if (hasBots) assert.ok(result.warnings[0].bots.every(bot => bot.status === 'unknown'));
  }
});

test('unreadable local data is an explicit failure rather than success or fabricated compatibility', async () => {
  const f = fixture(manifest, { inventory: async () => { throw new Error('corrupt database'); } });
  await f.handlers.get(shared.UPDATER_IPC.check)();
  const result = await f.handlers.get(shared.UPDATER_IPC.preflight)(null, '18.0.0-beta', 'assess');
  assert.equal(result.ok, false);
  assert.equal(result.error, 'error.updateInventoryFailed');
  assert.equal(f.metadataCalls(), 0);
});

test('cancelling detection aborts the underlying network request and rejects its late result', async () => {
  const f = fixture(manifest, { fetch: signal => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }) });
  const pending = f.handlers.get(shared.UPDATER_IPC.check)(null, 'check-a');
  await f.handlers.get(shared.UPDATER_IPC.cancel)(null, 'other');
  assert.equal(f.fetchSignal().aborted, false, 'Cancellation IDs must not stop someone else\'s request');
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.cancel)(null, 'check-a')).cancelled, true);
  assert.equal((await pending).cancelled, true);
  assert.equal(f.fetchSignal().aborted, true);
});

test('cancellation between a completed preflight and download IPC prevents a late download from starting', async () => {
  const f = fixture(manifest);
  await f.handlers.get(shared.UPDATER_IPC.check)();
  await f.handlers.get(shared.UPDATER_IPC.preflight)(null, '18.0.0-beta', 'flow-a');
  await f.handlers.get(shared.UPDATER_IPC.cancel)(null, 'flow-a');
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.download)(null, '18.0.0-beta', 'flow-a')).cancelled, true);
  assert.deepEqual(f.actions, []);
});

test('Windows cancellation stops the real updater token without an error or later auto-install-on-quit', async () => {
  let token;
  const f = fixture(manifest, { download: value => new Promise((_resolve, reject) => {
    token = value;
    value.onCancel = () => reject(new Error('cancelled'));
  }) });
  await f.handlers.get(shared.UPDATER_IPC.check)();
  const pending = f.handlers.get(shared.UPDATER_IPC.download)(null, '18.0.0-beta', 'download-a');
  while (!token) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.cancel)(null, 'download-a')).cancelled, true);
  assert.equal((await pending).cancelled, true);
  f.events.get('update-downloaded')({ version: '18.0.0-beta' });
  f.events.get('error')(new Error('Late cancelled download error'));
  assert.equal(f.sent.length, 0);
  assert.equal(f.updater.autoInstallOnAppQuit, false);
});

test('cancellation during the provider check cannot begin a package download', async () => {
  let release;
  const f = fixture(manifest, { feedCheck: () => new Promise(resolve => { release = resolve; }) });
  await f.handlers.get(shared.UPDATER_IPC.check)();
  const pending = f.handlers.get(shared.UPDATER_IPC.download)(null, '18.0.0-beta', 'download-a');
  await f.handlers.get(shared.UPDATER_IPC.cancel)(null, 'download-a');
  release();
  assert.equal((await pending).cancelled, true);
  assert.ok(!f.actions.includes('download'));
});

test('provider metadata cannot silently swap the release whose bots were reviewed', async () => {
  const f = fixture(manifest, { feedVersion: '19.0.0-beta' });
  await f.handlers.get(shared.UPDATER_IPC.check)();
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.download)(null, '18.0.0-beta', 'download-a')).ok, false);
  assert.ok(!f.actions.includes('download'));
});

test('downloaded event is the irreversible boundary and cannot be cancelled or installed twice', async () => {
  const f = fixture(manifest, { download: async (_token, events) => events.get('update-downloaded')({ version: '18.0.0-beta' }) });
  await f.handlers.get(shared.UPDATER_IPC.check)();
  await f.handlers.get(shared.UPDATER_IPC.download)(null, '18.0.0-beta', 'download-a');
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.cancel)(null, 'download-a')).cancelled, false);
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.install)()).ok, false);
  assert.equal(f.sent.filter(([channel]) => channel === 'updater:downloaded').length, 1);
});

test('electron-updater loads with the first download, already configured, never just to open Monky (#490)', async () => {
  const f = fixture(manifest, { download: async (_token, events) => events.get('update-downloaded')({ version: '18.0.0-beta' }) });
  f.updater.autoDownload = true;
  f.updater.autoInstallOnAppQuit = true;
  assert.equal(f.updaterLoads(), 0, 'opening the window does not read electron-updater');
  await f.handlers.get(shared.UPDATER_IPC.check)();
  assert.equal(f.updaterLoads(), 0, 'checking asks GitHub directly');
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.download)(null, '18.0.0-beta', 'download-a')).ok, true);
  assert.ok(f.updaterLoads() > 0, 'the download loads it');
  assert.equal(f.updater.autoDownload, false, 'configured before it is used');
  assert.equal(f.updater.autoInstallOnAppQuit, false);
  assert.ok(f.updater.logger, 'its log goes to the update log');
  assert.deepEqual([...f.events.keys()].sort(), ['download-progress', 'error', 'update-downloaded']);
  assert.equal(f.sent.filter(([channel]) => channel === 'updater:downloaded').length, 1);
});

test('macOS cancelled downloads never open the image or schedule a quit', async () => {
  const f = fixture(manifest, { platform: 'darwin', macDownload: signal => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }) });
  await f.handlers.get(shared.UPDATER_IPC.check)();
  const pending = f.handlers.get(shared.UPDATER_IPC.download)(null, '18.0.0-beta', 'download-a');
  await f.handlers.get(shared.UPDATER_IPC.cancel)(null, 'download-a');
  assert.equal((await pending).cancelled, true);
  assert.deepEqual(f.actions, []);
  assert.deepEqual(f.sent, []);
});

test('desktop download cannot silently replace the version whose compatibility the user accepted', async () => {
  const { handlers, actions } = fixture({ status: 'unavailable', reason: 'metadata missing' });
  await handlers.get(shared.UPDATER_IPC.check)();
  for (const value of ['19.0.0-beta', '18.0.0-beta\n', null, {}, '../18.0.0-beta']) {
    assert.equal((await handlers.get(shared.UPDATER_IPC.download)(null, value)).ok, false);
  }
  assert.deepEqual(actions, []);
  assert.equal((await handlers.get(shared.UPDATER_IPC.download)(null, '18.0.0-beta')).ok, true);
  assert.equal(actions[0].feed.url, 'https://github.com/MonkyOrg/Monky/releases/download/v18.0.0-beta');
  assert.deepEqual(actions.slice(1), ['check', 'download']);
});

test('changing release channel invalidates the previous consent/download target', async () => {
  const { handlers, actions } = fixture({ status: 'unavailable', reason: 'metadata missing' });
  await handlers.get(shared.UPDATER_IPC.check)();
  await handlers.get(shared.UPDATER_IPC.setChannel)(null, true);
  assert.equal((await handlers.get(shared.UPDATER_IPC.download)(null, '18.0.0-beta')).ok, false);
  assert.deepEqual(actions, []);
});

test('progress, completion and errors after the window is gone never throw "Object has been destroyed" (#454)', async () => {
  // The crash recovery screen replaces the main window while the process, and a download, live on.
  let destroyed = false;
  const sent = [];
  const contents = { mainFrame: {}, isDestroyed: () => destroyed, send: (...args) => {
    if (destroyed) throw new TypeError('Object has been destroyed');
    sent.push(args);
  } };
  const window = { isDestroyed: () => destroyed, get webContents() {
    if (destroyed) throw new TypeError('Object has been destroyed');
    return contents;
  } };
  const quiet = { globals: { console: { ...console, warn: () => {} } } };
  const { IpcRegistry, windowContents } = loadMain('ipc/registry', quiet);
  const ipc = fakeIpcMain();
  const registry = new IpcRegistry(ipc, { main: () => windowContents(window), overlay: () => null });
  const installs = [];
  const f = fixture(manifest, {
    registry, window,
    beginUpdateInstall: async (version, owner) => { installs.push([version, owner]); },
    download: async (_token, events) => {
      events.get('download-progress')({ percent: 40 });
      // What main.ts does when the window closes.
      destroyed = true;
      registry.dispose();
      assert.doesNotThrow(() => events.get('download-progress')({ percent: 80 }));
      assert.doesNotThrow(() => events.get('update-downloaded')({ version: '18.0.0-beta' }));
    },
  });
  const event = { sender: contents, senderFrame: contents.mainFrame };
  await ipc.handlers.get(shared.UPDATER_IPC.check)(event, 'check');
  assert.equal((await ipc.handlers.get(shared.UPDATER_IPC.download)(event, '18.0.0-beta', 'download-a')).ok, true);
  assert.deepEqual(sent, [['updater:progress', 40]], 'Only the window that still existed heard about the download');
  assert.equal(ipc.handlers.size, 0, 'The updater channels left with the window');
  assert.doesNotThrow(() => f.events.get('error')(new Error('Late electron-updater failure')));
});

test('a recreated window registers the updater again and hears the download in progress', async () => {
  const first = { sent: [], contents: null }, second = { sent: [], contents: null };
  for (const page of [first, second]) {
    page.contents = { mainFrame: {}, isDestroyed: () => false, send: (...args) => page.sent.push(args) };
  }
  const quiet = { globals: { console: { ...console, warn: () => {} } } };
  const { IpcRegistry } = loadMain('ipc/registry', quiet);
  const ipc = fakeIpcMain();
  const firstRegistry = new IpcRegistry(ipc, { main: () => first.contents, overlay: () => null });
  let events;
  let resume;
  const f = fixture(manifest, {
    registry: firstRegistry,
    download: async (_token, registered) => {
      events = registered;
      await new Promise(resolve => { resume = resolve; });
    },
  });
  const event = page => ({ sender: page.contents, senderFrame: page.contents.mainFrame });
  await ipc.handlers.get(shared.UPDATER_IPC.check)(event(first), 'check');
  const pending = ipc.handlers.get(shared.UPDATER_IPC.download)(event(first), '18.0.0-beta', 'download-a');
  while (!events) await new Promise(resolve => setImmediate(resolve));
  firstRegistry.dispose();
  const secondRegistry = new IpcRegistry(ipc, { main: () => second.contents, overlay: () => null });
  f.load('updater').registerUpdaterIpc(secondRegistry, { window: { isDestroyed: () => false }, getInventory: async () => [] });
  events.get('download-progress')({ percent: 55 });
  assert.deepEqual(first.sent, []);
  assert.deepEqual(second.sent, [['updater:progress', 55]]);
  assert.equal((await ipc.handlers.get(shared.UPDATER_IPC.cancel)(event(second), 'download-a')).cancelled, true);
  resume();
  assert.equal((await pending).cancelled, true);
  secondRegistry.dispose();
});

const windowsAssets = version => [
  { name: 'latest.yml', browser_download_url: `https://github.com/asset/${version}/latest.yml` },
  { name: `Monky-${version}-win-x64-setup.exe`, browser_download_url: `https://github.com/asset/${version}/setup.exe` },
];
const listing = [
  { tag_name: 'v42.34.0-beta', prerelease: true, published_at: '2026-12-12T00:00:00Z', assets: windowsAssets('42.34.0-beta') },
  { tag_name: 'v42.33.1', published_at: '2026-12-11T00:00:00Z', assets: windowsAssets('42.33.1') },
  { tag_name: 'v42.33.1-beta', prerelease: true, assets: windowsAssets('42.33.1-beta') },
  { tag_name: 'v42.30.2', published_at: '2026-12-09T23:26:59Z', assets: windowsAssets('42.30.2') },
  { tag_name: 'v42.29.0', draft: true, assets: windowsAssets('42.29.0') },
  { tag_name: 'v42.28.0', assets: [{ name: 'Monky-42.28.0-mac-arm64.dmg', browser_download_url: 'https://github.com/asset.dmg' }] },
  { tag_name: 'v36.0.0', assets: windowsAssets('36.0.0') },
  { tag_name: 'v35.0.8-beta', prerelease: true, assets: windowsAssets('35.0.8-beta') },
  { tag_name: 'v34.0.7-beta', prerelease: true, assets: windowsAssets('34.0.7-beta') },
];
/** GitHub as the updater reads it: the listing, one release per tag and the migrations at a tag. */
function github(requests, migrations = () => ['001_initial.sql', '064_owner_claim.sql'], pages = { 1: listing }) {
  return async (_signal, url) => {
    requests.push(url);
    const tag = /\/releases\/tags\/(v[^/?]+)$/.exec(url);
    if (tag) {
      const release = listing.find(item => item.tag_name === decodeURIComponent(tag[1]));
      return release ? new Response(JSON.stringify(release)) : new Response('{}', { status: 404 });
    }
    const ref = /\/contents\/apps\/server\/src\/infrastructure\/database\/migrations\?ref=(v[^&]+)$/.exec(url);
    if (ref) return new Response(JSON.stringify(migrations(decodeURIComponent(ref[1])).map(name => ({ name, type: 'file' }))));
    const page = /\/releases\?per_page=100&page=(\d+)$/.exec(url);
    if (page && pages[page[1]]) {
      const next = pages[Number(page[1]) + 1] ? Number(page[1]) + 1 : null;
      return new Response(JSON.stringify(pages[page[1]]), next ? {
        headers: { link: `<https://api.github.com/repositories/1/releases?per_page=100&page=${next}>; rel="next"` },
      } : {});
    }
    return assert.fail(`Unexpected request ${url}`);
  };
}

test('every older release is listed, those this computer cannot install disabled with the reason', async () => {
  const requests = [];
  const f = fixture(manifest, { version: '42.33.1-beta', fetch: github(requests) });
  const result = await f.handlers.get(shared.UPDATER_IPC.previousVersions)(null, 1);
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.versions)), [
    { version: '42.30.2', publishedAt: '2026-12-09T23:26:59Z' },
    { version: '42.28.0', publishedAt: null, unavailable: 'installer' },
    { version: '36.0.0', publishedAt: null },
    { version: '35.0.8-beta', publishedAt: null },
    { version: '34.0.7-beta', publishedAt: null, unavailable: 'protocol' },
  ], 'newer, current and draft releases are not previous versions');
  assert.equal(result.hasMore, false);
  assert.deepEqual({ ...result.newest }, { stable: '42.33.1', beta: '42.34.0-beta' });
  assert.equal(requests.length, 1, 'one page is read, and nothing is hosted here to check');
  await f.handlers.get(shared.UPDATER_IPC.previousVersions)(null, 1);
  assert.equal(requests.length, 1, 'the heavy page is reused for a while');
  for (const page of [0, -1, 1.5, '2', null, 101]) {
    assert.equal((await f.handlers.get(shared.UPDATER_IPC.previousVersions)(null, page)).ok, false);
  }
  assert.equal(requests.length, 1, 'an invalid page never reaches GitHub');
  assert.deepEqual(f.actions, []);
});

test('versions that cannot open the hosted servers are found by probing only a few tags', async () => {
  const requests = [];
  const withOwnerClaim = tag => shared.compareReleaseVersions(tag, 'v42.30.2') >= 0;
  const f = fixture(manifest, {
    version: '42.33.1-beta',
    fetch: github(requests, tag => withOwnerClaim(tag) ? ['001_initial.sql', '064_owner_claim.sql'] : ['001_initial.sql']),
    inventory: async () => [{ serverId: 'a', serverName: 'Hosted', bots: [], migrations: ['001_initial.sql', '064_owner_claim.sql'] }],
  });
  const result = await f.handlers.get(shared.UPDATER_IPC.previousVersions)(null, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(result.versions.map(version => [version.version, version.unavailable ?? 'ok']))), [
    ['42.30.2', 'ok'], ['42.28.0', 'installer'], ['36.0.0', 'hosted-data'], ['35.0.8-beta', 'hosted-data'],
    ['34.0.7-beta', 'protocol'],
  ]);
  const probes = requests.filter(url => url.includes('/contents/'));
  assert.ok(probes.length <= 2 && probes.every(url => !/ref=v(42\.28\.0|34\.0\.7-beta)$/.test(url)),
    'only installable versions are probed, by halving');
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.selectVersion)(null, '36.0.0', 'back-a')).ok, false,
    'choosing a version still checks the hosted servers');
});

test('pages load one at a time, and a page older than a known refusal needs no probe', async () => {
  const requests = [];
  const withOwnerClaim = tag => shared.compareReleaseVersions(tag, 'v42.30.2') >= 0;
  const pages = { 1: listing.slice(0, 4), 2: listing.slice(4, 7), 3: listing.slice(7) };
  const f = fixture(manifest, {
    version: '42.33.1-beta',
    fetch: github(requests, tag => withOwnerClaim(tag) ? ['001_initial.sql', '064_owner_claim.sql'] : ['001_initial.sql'], pages),
    inventory: async () => [{ serverId: 'a', serverName: 'Hosted', bots: [], migrations: ['001_initial.sql', '064_owner_claim.sql'] }],
  });
  const read = async page => {
    const before = requests.length;
    const result = await f.handlers.get(shared.UPDATER_IPC.previousVersions)(null, page);
    const asked = requests.slice(before);
    return {
      versions: JSON.parse(JSON.stringify(result.versions.map(version => [version.version, version.unavailable ?? 'ok']))),
      hasMore: result.hasMore,
      pages: asked.filter(url => url.includes('&page=')).length,
      probes: asked.filter(url => url.includes('/contents/')).length,
    };
  };
  assert.deepEqual(await read(1), { versions: [['42.30.2', 'ok']], hasMore: true, pages: 1, probes: 1 },
    'opening reads a single page, however many there are');
  assert.deepEqual(await read(2), { versions: [['42.28.0', 'installer'], ['36.0.0', 'hosted-data']], hasMore: true, pages: 1, probes: 1 });
  assert.deepEqual(await read(3), {
    versions: [['35.0.8-beta', 'hosted-data'], ['34.0.7-beta', 'protocol']], hasMore: false, pages: 1, probes: 0,
  }, 'older than a version known to refuse the hosted data, it refuses it too');
});

test('a version that lacks a migration of a hosted server is refused and never becomes the download', async () => {
  const requests = [];
  const f = fixture(manifest, {
    version: '42.33.1-beta', fetch: github(requests),
    inventory: async () => [
      { serverId: 'a', serverName: '<Newer data>', bots: [], migrations: ['001_initial.sql', '065_future.sql'] },
      { serverId: 'b', serverName: 'Known data', bots: [], migrations: ['001_initial.sql'] },
    ],
  });
  const result = await f.handlers.get(shared.UPDATER_IPC.selectVersion)(null, '42.30.2', 'back-a');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { ok: false, blockedServers: ['<Newer data>'] });
  assert.ok(requests.some(url => url.endsWith('?ref=v42.30.2')), 'the migrations are read at the chosen tag');
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.download)(null, '42.30.2', 'back-a')).ok, false);
  assert.deepEqual(f.actions, []);
});

test('a version every hosted server can run on downloads with the downgrade allowed, and only then', async () => {
  const f = fixture(manifest, {
    version: '42.33.1-beta', fetch: github([]), feedVersion: '42.30.2',
    inventory: async () => [{ serverId: 'a', serverName: 'Hosted', bots: [], migrations: ['001_initial.sql', '064_owner_claim.sql'] }],
  });
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.selectVersion)(null, '42.30.2', 'back-a')).ok, true);
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.preflight)(null, '42.30.2', 'back-a')).ok, true);
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.download)(null, '42.30.2', 'back-a')).ok, true);
  assert.equal(f.actions[0].feed.url, 'https://github.com/MonkyOrg/Monky/releases/download/v42.30.2');
  assert.deepEqual(f.feedChecks, [{ allowDowngrade: true }]);

  const update = fixture(manifest);
  await update.handlers.get(shared.UPDATER_IPC.check)();
  assert.equal((await update.handlers.get(shared.UPDATER_IPC.download)(null, '18.0.0-beta')).ok, true);
  assert.deepEqual(update.feedChecks, [{ allowDowngrade: false }], 'an ordinary update never accepts an older release');
});

test('choosing a previous version without hosted servers does not read migrations, and odd versions never reach GitHub', async () => {
  const requests = [];
  const f = fixture(manifest, { version: '42.33.1-beta', fetch: github(requests) });
  for (const version of ['42.33.1-beta', '42.34.0', '34.0.7-beta', '../42.30.2', null]) {
    assert.equal((await f.handlers.get(shared.UPDATER_IPC.selectVersion)(null, version, 'back-a')).ok, false);
  }
  assert.deepEqual(requests, []);
  assert.equal((await f.handlers.get(shared.UPDATER_IPC.selectVersion)(null, '36.0.0', 'back-b')).ok, true);
  assert.deepEqual(requests.map(url => url.replace('https://api.github.com/repos/MonkyOrg/Monky', '')), ['/releases/tags/v36.0.0']);
});
