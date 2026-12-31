import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { parseQaArguments, isolatedEnvironment, runQa, repoRoot, scenarios, simulatedBetaVersion } from './qa.js';
import { startOwnedProcess } from './qa/process.js';

const require = createRequire(import.meta.url);
const shared = require('../packages/shared/dist/index.js');
const Module = require('node:module');
const mainFile = require.resolve('../apps/client/dist-electron/main/developmentQa.js');
const processes = path.join(repoRoot, 'scripts', 'qa', 'testProcess.cjs');
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } };
const loadMain = ipcMain => {
  const original = Module._load;
  try {
    Module._load = function(id, ...args) { return id === 'electron' ? { ipcMain } : Reflect.apply(original, this, [id, ...args]); };
    delete require.cache[mainFile];
    return require(mainFile);
  } finally { Module._load = original; }
};
const baseConfig = () => ({
  runId: randomUUID(), scenario: 'connected', smoke: true, nickname: 'QA Tester',
  server: { host: '127.0.0.1', port: 54321, name: 'QA', password: 'only-an-isolated-test-password' },
});

test('QA scenarios validate explicit production, fixture and unprepared paths', () => {
  assert.deepEqual(scenarios, [...shared.DEVELOPMENT_QA_SCENARIOS]);
  assert.equal(parseQaArguments([]).scenario, 'connected');
  assert.equal(parseQaArguments(['empty-forum']).scenario, 'empty-forum');
  assert.equal(parseQaArguments([]).realMedia, false);
  assert.equal(parseQaArguments(['connected', '--real-media']).realMedia, true);
  assert.equal(parseQaArguments(['connected', '--two-clients']).twoClients, true);
  assert.equal(parseQaArguments(['connected', '--in-voice']).inVoice, true);
  assert.equal(parseQaArguments([]).inVoice, false);
  assert.equal(parseQaArguments(['connected', '--two-clients', '--voice-invite']).voiceInvite, true);
  assert.equal(parseQaArguments([]).voiceInvite, false);
  assert.equal(parseQaArguments(['connected', '--sfu']).sfu, true);
  assert.equal(parseQaArguments([]).sfu, false);
  assert.equal(parseQaArguments(['connected', '--with-files']).withFiles, true);
  assert.equal(parseQaArguments([]).withFiles, false);
  assert.equal(parseQaArguments(['connected', '--two-clients', '--invite']).invite, true);
  assert.equal(parseQaArguments([]).invite, false);
  assert.equal(parseQaArguments(['connected', '--two-clients', '--in-voice', '--watching']).watching, true);
  assert.equal(parseQaArguments([]).watching, false);
  assert.equal(parseQaArguments(['connected', '--two-clients', '--in-voice', '--watching', '--screen-audio']).screenAudio, true);
  assert.equal(parseQaArguments([]).screenAudio, false);
  assert.equal(parseQaArguments(['connected', '--two-clients', '--in-voice', '--watching', '--screen-codec=h264']).screenCodec, 'h264');
  assert.equal(parseQaArguments([]).screenCodec, null);
  assert.equal(parseQaArguments(['connected', '--two-clients', '--in-voice', '--watching', '--camera']).camera, true);
  assert.equal(parseQaArguments([]).camera, false);
  assert.equal(parseQaArguments(['voice']).bot, 'sdk-fixture');
  assert.equal(parseQaArguments(['voice-receive']).bot, 'sdk-fixture');
  assert.equal(parseQaArguments(['tool-consent', '--bot=fixture']).bot, 'sdk-fixture');
  const production = parseQaArguments(['music', '--bot-root', path.join(repoRoot, 'explicit-bot'), '--smoke']);
  assert.equal(production.bot, 'production');
  assert.equal(production.smoke, true);
  for (const args of [
    ['unknown'], ['home', 'login'], ['--approve-consent'], ['music'], ['music', '--bot=fixture'],
    ['home', '--bot=fixture'], ['login', '--bot=fixture'], ['bot-install'], ['tool-consent'],
    ['--bot-root'], ['--bot-root=relative'], ['--bot=fixture', '--bot=fixture'],
    ['--bot=fixture', `--bot-root=${repoRoot}`],
    ['voice-receive', `--bot-root=${repoRoot}`],
    ['--smoke', '--real-media'], ['--real-media', '--smoke'],
    ['voice', '--two-clients'], ['home', '--two-clients'], ['voice', '--in-voice'], ['home', '--in-voice'],
    ['--voice-invite'], ['--two-clients', '--in-voice', '--voice-invite'],
    ['voice', '--sfu'], ['home', '--sfu'], ['empty-forum', '--with-files'], ['home', '--with-files'],
    ['--invite'], ['home', '--invite'], ['--two-clients', '--in-voice', '--invite'],
    ['--watching'], ['--two-clients', '--watching'], ['--in-voice', '--watching'],
    ['--screen-audio'], ['--two-clients', '--in-voice', '--screen-audio'],
    ['--two-clients', '--in-voice', '--screen-codec=h264'], ['--two-clients', '--in-voice', '--watching', '--screen-codec=vp8'],
    ['--camera'], ['--two-clients', '--in-voice', '--camera'], ['--two-clients', '--in-voice', '--watching', '--camera', '--real-media'],
    ['updates', '--bot=fixture'], ['updates', '--two-clients'], ['updates', '--in-voice'],
  ]) assert.throws(() => parseQaArguments(args), Error, args.join(' '));
  const valid = baseConfig();
  assert.equal(shared.developmentQaConfigSchema.safeParse(valid).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, scenario: 'updates', hostedPort: 50_000 }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, smoke: false, realMedia: true }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, role: 'member' }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, role: 'member', joinVoice: true }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, joinVoice: true, screens: 'share' }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, joinVoice: true, screens: 'share', screenAudio: true }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, joinVoice: true, screens: 'share', screenCodec: 'h264' }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, role: 'member', joinVoice: true, screens: 'watch' }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, joinVoice: true, screens: 'share', camera: true }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, role: 'member', joinVoice: true, screens: 'watch', camera: true }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, joinVoice: true, befriend: 'accept' }).success, true);
  assert.equal(shared.developmentQaConfigSchema.safeParse({ ...valid, role: 'member', befriend: 'ask' }).success, true);
  for (const config of [
    { ...valid, server: { ...valid.server, host: '0.0.0.0' } },
    { ...valid, server: { ...valid.server, password: 'short' } },
    { ...valid, scenario: 'music', bot: { kind: 'sdk-fixture', manifestUrl: 'http://127.0.0.1:54322/manifest' } },
    { ...valid, scenario: 'voice' },
    { ...valid, scenario: 'voice-receive' },
    { ...valid, scenario: 'voice-receive', bot: { kind: 'production', manifestUrl: 'http://127.0.0.1:54322/manifest' } },
    { ...valid, bot: { kind: 'production', manifestUrl: 'https://external.invalid/manifest' } },
    { ...valid, bot: { kind: 'sdk-fixture', manifestUrl: 'http://secret@127.0.0.1:54322/manifest' } },
    { ...valid, bot: { kind: 'sdk-fixture', manifestUrl: 'http://127.0.0.1:54322/manifest?token=secret' } },
    { ...valid, token: 'must-not-be-accepted' },
    { ...valid, realMedia: true },
    { ...valid, role: 'administrator' },
    { ...valid, role: 'member', scenario: 'server-settings' },
    { ...valid, scenario: 'server-settings', joinVoice: true },
    { ...valid, befriend: 'ask' },
    { ...valid, role: 'member', befriend: 'accept' },
    { ...valid, scenario: 'server-settings', befriend: 'accept' },
    { ...valid, screens: 'share' },
    { ...valid, joinVoice: true, screens: 'watch' },
    { ...valid, role: 'member', joinVoice: true, screens: 'share' },
    { ...valid, screenAudio: true },
    { ...valid, joinVoice: true, camera: true },
    { ...valid, smoke: false, realMedia: true, joinVoice: true, screens: 'share', camera: true },
    { ...valid, role: 'member', joinVoice: true, screens: 'watch', screenAudio: true },
    { ...valid, role: 'member', joinVoice: true, screens: 'watch', screenCodec: 'h264' },
    { ...valid, scenario: 'updates' },
    { ...valid, hostedPort: 50_000 },
  ]) assert.equal(shared.developmentQaConfigSchema.safeParse(config).success, false);
});

test('the updates scenario runs as a beta just above every tagged release', () => {
  const compare = shared.compareReleaseVersions;
  assert.equal(simulatedBetaVersion(['v42.33.1', 'v42.33.1-beta', 'v42.34.0-beta', 'v3.1.0-beta004', 'nightly', ''], compare), '42.34.1-beta');
  assert.equal(simulatedBetaVersion(['v42.33.1\r', 'v42.30.2'], compare), '42.33.2-beta');
  assert.equal(simulatedBetaVersion([], compare), '0.0.1-beta', 'a checkout without tags still gets a valid version');
});

test('physical media is opt-in, keeps normal permissions and is forbidden in smoke', async () => {
  const { configureDevelopmentQaMedia } = loadMain({});
  const switches = [];
  const commandLine = { appendSwitch: (name, value) => switches.push(value ? `${name}=${value}` : name) };
  const configure = config => { switches.length = 0; configureDevelopmentQaMedia(commandLine, config); return [...switches]; };
  const fakeDevices = ['use-fake-device-for-media-stream', 'disable-features=MediaFoundationD3D11VideoCapture'];
  assert.deepEqual(configure(null), []);
  assert.deepEqual(configure({ ...baseConfig(), smoke: false }), fakeDevices);
  assert.deepEqual(configure(baseConfig()), [...fakeDevices, 'mute-audio']);
  assert.deepEqual(configure({ ...baseConfig(), smoke: false, realMedia: true }), []);
  assert.throws(() => configure({ ...baseConfig(), realMedia: true }), /unattended/);
  assert.deepEqual(switches, []);
  await assert.rejects(runQa({ scenario: 'connected', smoke: true, realMedia: true }), /interactive/);
});

test('QA environment does not inherit installed profiles, credentials or Node flags', () => {
  const names = ['MONKY_QA_TEST_TOKEN', 'MONKY_HOME', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS'];
  const original = new Map(names.map(name => [name, process.env[name]]));
  try {
    for (const name of names) process.env[name] = 'must-not-be-inherited';
    const root = path.join(repoRoot, '.qa', 'test-environment');
    const env = isolatedEnvironment(root);
    for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'TMP', 'TEMP', 'TMPDIR', 'MONKY_HOME']) {
      assert.ok(env[name] === root || env[name].startsWith(root + path.sep), name);
    }
    assert.equal(env.MONKY_QA_TEST_TOKEN, undefined);
    assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(env.NODE_OPTIONS, undefined);
  } finally {
    for (const [name, value] of original) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});

test('macOS app retains system HOME for Keychain while all Monky data remains isolated', () => {
  const root = path.join(repoRoot, '.qa', 'keychain-environment');
  const env = isolatedEnvironment(root, {}, { useSystemKeychain: true, platform: 'darwin' });
  assert.equal(env.HOME, process.env.HOME || os.homedir());
  for (const name of ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME',
    'XDG_DATA_HOME', 'TMP', 'TEMP', 'TMPDIR', 'MONKY_HOME']) {
    assert.ok(env[name] === root || env[name].startsWith(root + path.sep), name);
  }
  assert.equal(isolatedEnvironment(root, {}, { platform: 'darwin' }).HOME, root,
    'Node server/bot workers do not need the system Keychain.');
  for (const platform of ['win32', 'linux']) {
    assert.equal(isolatedEnvironment(root, {}, { useSystemKeychain: true, platform }).HOME, root);
  }
});

test('A run directory keeps the client profile within the native screen capture path budget', () => {
  const name = shared.developmentQaRunName(randomUUID());
  assert.match(name, /^[0-9a-f]{8}$/);
  // Native capture refuses paths over 240 characters and adds up to 126 to the profile, so the profile
  // may have 114: a checkout path of up to 89 characters, longer than any of the agents' worktrees.
  const checkout = `C:\\${'x'.repeat(86)}`;
  assert.ok(path.win32.join(checkout, '.qa', 'runs', name, 'client').length <= 114);
});

test('Main QA configuration accepts only the supervised, matching isolated development profile', async () => {
  const { loadDevelopmentQa } = loadMain({});
  const config = baseConfig();
  const root = path.join(repoRoot, '.qa', 'runs', shared.developmentQaRunName(config.runId));
  const profile = path.join(root, 'client');
  const other = path.join(root, 'other-profile');
  const filename = path.join(root, 'launch.json');
  await fs.mkdir(profile, { recursive: true });
  await fs.mkdir(other);
  const envelope = { ownerPid: process.pid, config };
  const options = { packaged: false, supervised: true, appPath: path.join(repoRoot, 'apps', 'client'), profile, configFile: filename, parentPid: process.pid };
  try {
    await fs.writeFile(filename, JSON.stringify(envelope));
    assert.deepEqual(loadDevelopmentQa(options), config);
    assert.equal(loadDevelopmentQa({ ...options, packaged: true, configFile: undefined }), null);
    for (const changes of [{ packaged: true }, { supervised: false }, { profile: '' }, { profile: other }, { parentPid: -1 }]) {
      assert.throws(() => loadDevelopmentQa({ ...options, ...changes }));
    }
    await fs.writeFile(filename, JSON.stringify({ ...envelope, config: { ...config, runId: randomUUID() } }));
    assert.throws(() => loadDevelopmentQa(options), /identity/);
    await fs.writeFile(filename, 'x'.repeat(16_385));
    assert.throws(() => loadDevelopmentQa(options), /outside/);
    await fs.writeFile(filename, '{');
    assert.throws(() => loadDevelopmentQa(options), SyntaxError);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('QA IPC rejects other frames/runs and unregisters every listener across window lifecycles', () => {
  const handlers = new Map();
  const { bindDevelopmentQa } = loadMain({
    handle(name, handler) { assert.ok(!handlers.has(name)); handlers.set(name, handler); },
    removeHandler(name) { handlers.delete(name); },
  });
  const config = baseConfig();
  const contents = new EventEmitter();
  contents.mainFrame = {};
  let destroyed = false;
  const window = {
    get webContents() { if (destroyed) throw new Error('Object has been destroyed'); return contents; },
    isDestroyed: () => destroyed,
    isVisible: () => true,
  };
  contents.isCrashed = () => false;
  const event = { sender: contents, senderFrame: contents.mainFrame };
  const messages = [];
  const sent = Object.getOwnPropertyDescriptor(process, 'send');
  const connected = Object.getOwnPropertyDescriptor(process, 'connected');
  const listenerCount = process.listenerCount('message');
  let quit = 0;
  try {
    process.send = message => messages.push(message);
    process.connected = true;
    for (let index = 0; index < 3; index++) {
      const dispose = bindDevelopmentQa(window, config, () => quit++);
      const get = handlers.get(shared.DEVELOPMENT_QA_IPC.config);
      const report = handlers.get(shared.DEVELOPMENT_QA_IPC.report);
      const state = { runId: config.runId, scenario: config.scenario, phase: 'ready', connected: true };
      assert.equal(get(event), config);
      assert.equal(get({ ...event, senderFrame: {} }), null);
      assert.equal(report({ ...event, sender: {} }, state), false);
      assert.equal(report(event, { ...state, runId: randomUUID() }), false);
      assert.equal(report(event, { ...state, scenario: 'home' }), false);
      assert.equal(report(event, { ...state, unexpected: true }), false);
      assert.equal(report(event, { ...state, botPermissions: {
        requested: ['commands'], granted: ['commands', 'publish_voice'], revision: 1,
        reviewRequired: false, reviewedBy: 'fake-owner', reviewedAt: 1,
      } }), false);
      assert.equal(report(event, state), true);
      process.emit('message', { type: 'qa-stop', runId: randomUUID() });
      assert.equal(quit, index);
      process.emit('message', { type: 'qa-stop', runId: config.runId });
      assert.equal(quit, index + 1);
      destroyed = true;
      dispose();
      destroyed = false;
      assert.equal(handlers.size, 0);
      assert.equal(contents.listenerCount('render-process-gone'), 0);
      assert.equal(process.listenerCount('message'), listenerCount);
    }
    assert.equal(messages.length, 3);
  } finally {
    if (sent) Object.defineProperty(process, 'send', sent); else delete process.send;
    if (connected) Object.defineProperty(process, 'connected', connected); else delete process.connected;
  }
});

test('owned process readiness requires the actual event and responsive IPC', async () => {
  const runId = randomUUID();
  const child = startOwnedProcess(process.execPath, [processes, 'ready', runId], { cwd: repoRoot, env: isolatedEnvironment(repoRoot), runId, label: 'ready-test', timeoutMs: 1000 });
  try {
    assert.deepEqual(await child.ready, { actualEvent: true });
    assert.deepEqual(await child.call('qa-ping'), { alive: true });
  } finally { await child.stop(); }
  assert.equal(alive(child.child.pid), false);
});

test('a ready QA client may close normally without ending its independently supervised peer', async () => {
  const failures = [];
  const runId = randomUUID();
  const children = [true, false].map(allowNormalExit => startOwnedProcess(process.execPath, [processes, 'ready', runId], {
    cwd: repoRoot, env: isolatedEnvironment(repoRoot), runId, label: 'normal-close-test',
    allowNormalExit, onFailure: error => failures.push(error), timeoutMs: 1000,
  }));
  try {
    await Promise.all(children.map(child => child.ready));
    await children[0].call('qa-close');
    assert.equal((await children[0].closed).code, 0);
    assert.equal(failures.length, 0);
    assert.deepEqual(await children[1].call('qa-ping'), { alive: true });
    await children[1].call('qa-close');
    await children[1].closed;
    assert.equal(failures.length, 1);
    assert.match(failures[0].message, /exited unexpectedly/);
  } finally { for (const child of children) await child.stop(); }
});

test('missing readiness and premature exit fail without leaving a child', async () => {
  for (const mode of ['no-ready', 'exit', 'clean-exit']) {
    const runId = randomUUID();
    const child = startOwnedProcess(process.execPath, [processes, mode, runId], {
      cwd: repoRoot, env: isolatedEnvironment(repoRoot), runId, label: mode,
      timeoutMs: mode === 'no-ready' ? 250 : 5000, allowNormalExit: true,
    });
    await assert.rejects(child.ready, mode === 'no-ready' ? /readiness timed out/ : /exited unexpectedly/);
    if (mode === 'exit') await assert.rejects(child.stop(), /exited with 23/);
    else await child.stop();
    assert.equal(alive(child.child.pid), false);
  }
});

test('invalid readiness callbacks reject and still allow clean owned shutdown', async () => {
  const runId = randomUUID();
  const child = startOwnedProcess(process.execPath, [processes, 'ready', runId], {
    cwd: repoRoot, env: isolatedEnvironment(repoRoot), runId, label: 'invalid-report', timeoutMs: 1000,
    onMessage() { throw new Error('malformed readiness'); },
  });
  try { await assert.rejects(child.ready, /malformed readiness/); } finally { await child.stop(); }
});

test('unresponsive shutdown kills only the owned tree and reports forced cleanup', { timeout: 20_000 }, async () => {
  const runId = randomUUID();
  let descendant;
  const child = startOwnedProcess(process.execPath, [processes, 'tree', runId], {
    cwd: repoRoot, env: isolatedEnvironment(repoRoot), runId, label: 'tree-test', timeoutMs: 1000,
    onMessage(message) { if (message.type === 'qa-descendant') descendant = message.pid; },
  });
  await child.ready;
  assert.ok(alive(descendant));
  await assert.rejects(child.stop(), /forced process-tree cleanup/);
  assert.equal(alive(child.child.pid), false);
  // The killed descendant is orphaned to init/launchd, which reaps it asynchronously; until then
  // the zombie still answers kill(pid, 0). A descendant that survives SIGKILL still fails here.
  for (const deadline = Date.now() + 5000; alive(descendant) && Date.now() < deadline;) await delay(50);
  assert.equal(alive(descendant), false);
  assert.ok(alive(process.pid));
});

test('unavailable production prerequisites fail rather than choosing a fixture', async () => {
  await assert.rejects(runQa({ scenario: 'music', smoke: true, bot: 'production', botRoot: null }), /explicit bot checkout/);
  await assert.rejects(runQa(parseQaArguments(['music', '--bot-root', path.join(repoRoot, '.qa', randomUUID()), '--smoke'])), /ENOENT/);
  await assert.rejects(runQa(parseQaArguments(['music', '--bot-root', repoRoot, '--smoke'])), /production @monky\/bot/);
});

test('production without its own capability declaration fails before command registration', { timeout: 30_000 }, async () => {
  const root = path.join(repoRoot, '.qa', `invalid-production-${randomUUID()}`);
  const commands = path.join(root, 'dist', 'commands');
  let ready = false;
  await fs.mkdir(commands, { recursive: true });
  try {
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({
      name: '@monky/bot', monky: { protocolVersion: shared.PROTOCOL_VERSION },
    }));
    await fs.writeFile(path.join(commands, 'index.js'),
      "exports.registerAllCommands = () => require('node:fs').writeFileSync(require('node:path').join(__dirname, 'registered'), 'must-not-run');");
    await assert.rejects(runQa(parseQaArguments(['connected', '--bot-root', root, '--smoke']), {
      onReady() { ready = true; },
    }), error => error instanceof AggregateError &&
      error.message.includes('must export its actual requestedCapabilities') &&
      error.errors.some(cause => cause.message.includes('must export its actual requestedCapabilities')));
    assert.equal(ready, false);
    await assert.rejects(fs.access(path.join(commands, 'registered')), /ENOENT/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('real prepared Electron scenarios authenticate, seed, install or deliberately stop before the tested step', { timeout: 180_000 }, async t => {
  const ids = new Set();
  const paths = new Set();
  for (const args of [
    ['home'], ['login'], ['connected'], ['server-settings'], ['connected', '--bot=fixture'],
    ['bot-install', '--bot=fixture'], ['tool-consent', '--bot=fixture'], ['voice'], ['voice-receive'], ['updates'],
  ]) {
    if (t.signal.aborted) break;
    await t.test(args.join(' '), async () => {
      let observed;
      const result = await runQa(parseQaArguments([...args, '--smoke']), {
        async onReady(state) {
          observed = state;
          assert.equal(state.windowVisible, false);
          assert.ok(state.pids.every(alive));
          assert.equal((await fs.stat(path.join(state.root, 'client', 'identity.json'))).isFile(), true);
          if (process.platform === 'darwin') {
            const identity = JSON.parse(await fs.readFile(path.join(state.root, 'client', 'identity.json'), 'utf8'));
            assert.equal(identity.storage, 'safeStorage', 'Prepared macOS identity must use the real unlocked test Keychain.');
          }
          assert.ok(state.root.startsWith(path.join(repoRoot, '.qa', 'runs') + path.sep));
          assert.equal(paths.has(state.root), false);
          paths.add(state.root);
          const unauthenticated = ['home', 'login', 'updates'].includes(state.scenario);
          assert.equal(state.ready.connected, !unauthenticated);
          assert.equal(state.stats.members, unauthenticated ? 0 : state.scenario === 'connected' ? 100 + state.clients.length : 1);
          assert.equal(state.stats.messages, unauthenticated ? 0 : state.scenario === 'connected' ? 61 : 1);
          if (state.scenario === 'updates') {
            assert.match(state.appVersion, /^\d+\.\d+\.\d+-beta$/);
            assert.equal((await fs.stat(path.join(state.root, 'client', 'server-data', `qa-hosted-${state.runId.slice(0, 8)}`))).isDirectory(), true,
              'the app hosts its own server, whose database decides which versions it can go back to');
          }
          if (state.ready.userId) { assert.equal(ids.has(state.ready.userId), false); ids.add(state.ready.userId); }
          assert.equal(state.clients.length, 1);
          if (state.scenario === 'bot-install') {
            assert.equal(state.ready.botId, undefined);
            assert.equal(state.ready.botPermissions, undefined);
          } else if (state.botKind) {
            assert.equal(state.botKind, 'sdk-fixture');
            assert.equal(state.ready.commandCount, ['voice', 'voice-receive'].includes(state.scenario) ? 3 : 2);
            const expected = state.scenario === 'voice' ? ['commands', 'publish_voice', 'local_execution', 'miniapps', 'device_storage'] :
              state.scenario === 'voice-receive' ? ['commands', 'receive_voice', 'local_execution'] : ['commands', 'local_execution'];
            assert.deepEqual(state.ready.botPermissions.requested, expected);
            assert.deepEqual(state.ready.botPermissions.granted, expected);
            assert.equal(state.ready.botPermissions.reviewRequired, false);
            assert.equal(state.ready.botPermissions.reviewedBy, state.ready.userId);
            assert.ok(state.ready.botPermissions.revision > 0);
          }
          if (['voice', 'voice-receive'].includes(state.scenario)) { assert.ok(state.ready.peers > 0); assert.equal(state.ready.muted, true); }
          if (state.scenario === 'tool-consent') {
            assert.equal(state.ready.localConsentCount, 0);
            assert.equal(state.ready.localToolStatus, 'absent');
          }
        },
      });
      assert.equal(result, observed);
      assert.ok(result.pids.every(pid => !alive(pid)));
      await assert.rejects(fs.access(result.root), /ENOENT/);
      for (const client of result.clients) await assert.rejects(fs.access(client.root), /ENOENT/);
    });
  }
});

test('connected QA opens a scrollable chat history in both real clients', { timeout: 60_000 }, async () => {
  const result = await runQa(parseQaArguments(['connected', '--two-clients', '--smoke']), {
    onReady(state) {
      assert.equal(state.stats.messages, 62);
      assert.equal(state.clients.length, 2);
      assert.ok(state.prepared.includes('60 sample chat messages'));
      for (const client of state.clients) assert.equal(client.ready.phase, 'ready');
    },
  });
  assert.ok(result.pids.every(pid => !alive(pid)));
  for (const client of result.clients) await assert.rejects(fs.access(client.root), /ENOENT/);
});

test('two-client QA prepares distinct real owner/member profiles and the same installed bot', { timeout: 90_000 }, async t => {
  for (const botArgs of [['--in-voice'], ['--bot=fixture']]) {
    const inVoice = botArgs.includes('--in-voice');
    await t.test(inVoice ? 'both in voice, without bot' : 'with installed bot', async () => {
      const result = await runQa(parseQaArguments(['connected', '--two-clients', '--smoke', ...botArgs]), {
        async onReady(state) {
          assert.equal(state.clients.length, 2);
          assert.equal(state.windowVisible, false);
          assert.ok(state.pids.every(alive));
          assert.equal(state.stats.onlineUsers, 2);
          assert.equal(state.stats.members, 102);
          assert.equal(state.stats.messages, 62, '60 history messages, the owner seed and the member greeting');
          for (const picture of [state.pictures.icon, state.pictures.banner]) {
            const response = await fetch(new URL(picture, state.serverUrl.replace(/^ws/, 'http')));
            assert.equal(response.headers.get('content-type'), 'image/png', 'the server picture and banner are ready to view');
          }
          const [owner, member] = state.clients;
          assert.equal(owner.root, state.root);
          assert.notEqual(member.runId, owner.runId);
          assert.notEqual(member.root, owner.root);
          assert.notEqual(member.profile, owner.profile);
          assert.notEqual(member.pid, owner.pid);
          assert.equal(member.ready.connected, true);
          assert.equal(member.ready.serverId, owner.ready.serverId);
          assert.notEqual(member.ready.userId, owner.ready.userId);
          assert.equal(member.ready.botPermissions, undefined);
          assert.equal(member.ready.botId, owner.ready.botId);
          assert.equal(member.ready.commandCount, owner.ready.commandCount);
          for (const client of state.clients) {
            assert.ok(client.root.startsWith(path.join(repoRoot, '.qa', 'runs') + path.sep));
            assert.equal((await fs.stat(path.join(client.profile, 'identity.json'))).isFile(), true);
          }
          const envelope = JSON.parse(await fs.readFile(path.join(member.root, 'launch.json'), 'utf8'));
          assert.equal(envelope.config.role, 'member');
          assert.equal(envelope.ownerPid, process.pid);
          assert.equal(owner.ready.voiceChannelId !== undefined, inVoice);
          assert.equal(member.ready.voiceChannelId, owner.ready.voiceChannelId);
          if (inVoice) {
            assert.ok(owner.ready.muted && member.ready.muted);
            assert.deepEqual(state.stats.customStatuses.map(status => status.userId).sort(),
              [owner.ready.userId, member.ready.userId].sort());
            assert.ok(state.stats.customStatuses.every(status => status.emoji === '💻'
              && status.tag === 'QA STATUS' && status.showEmoji && status.showTag));
          }
          if (botArgs.includes('--bot=fixture')) assert.equal(owner.ready.botPermissions.reviewedBy, owner.ready.userId);
        },
      });
      assert.ok(result.pids.every(pid => !alive(pid)));
      for (const client of result.clients) await assert.rejects(fs.access(client.root), /ENOENT/);
    });
  }
});

test('voice-invite QA leaves the host in the call and the member out of it, already friends', { timeout: 60_000 }, async () => {
  await runQa(parseQaArguments(['connected', '--two-clients', '--voice-invite', '--smoke']), {
    onReady(state) {
      const [owner, member] = state.clients;
      assert.ok(owner.ready.voiceChannelId && owner.ready.muted);
      // The member only reports ready once the owner accepted the friend request.
      assert.equal(member.ready.phase, 'ready');
      assert.equal(member.ready.voiceChannelId, undefined);
    },
  });
});

test('failure after actual readiness cleans every real child and its private run directory', { timeout: 60_000 }, async () => {
  let observed;
  await assert.rejects(runQa(parseQaArguments(['connected', '--two-clients', '--bot=fixture', '--smoke']), {
    onReady(state) { observed = state; throw new Error('deliberate post-ready failure'); },
  }), /deliberate post-ready failure/);
  assert.ok(observed.pids.every(pid => !alive(pid)));
  for (const client of observed.clients) await assert.rejects(fs.access(client.root), /ENOENT/);
});

test('empty forum QA has no threads or messages and exactly 20 members and 10 roles', { timeout: 60_000 }, async () => {
  const result = await runQa(parseQaArguments(['empty-forum', '--smoke']), {
    onReady(state) {
      assert.equal(state.windowVisible, false);
      assert.equal(state.ready.connected, true);
      assert.equal(state.stats.members, 20);
      assert.equal(state.stats.messages, 0);
      assert.equal(state.stats.channels, 3);
      assert.equal(state.ready.commandCount, undefined);
      assert.ok(state.prepared.includes('10 roles'));
    },
  });
  assert.ok(result.pids.every(pid => !alive(pid)));
  await assert.rejects(fs.access(result.root), /ENOENT/);
});

test('SFU QA runs voice through the server and invites another participant into its disposable server', { timeout: 60_000 }, async () => {
  const result = await runQa(parseQaArguments(['connected', '--sfu', '--smoke']), {
    onReady(state) {
      assert.equal(typeof state.stats.sfuMediaPort, 'number');
      const invite = shared.parseServerInviteLink(state.invite);
      assert.equal(invite.ok, true);
      assert.deepEqual([invite.invite.host, `ws://127.0.0.1:${invite.invite.port}`], ['127.0.0.1', state.serverUrl]);
      assert.ok(invite.invite.password);
    },
  });
  assert.ok(result.pids.every(pid => !alive(pid)));
  await assert.rejects(fs.access(result.root), /ENOENT/);
});

test('invitation QA leaves the invited person outside a server that answers beyond loopback', { timeout: 60_000 }, async () => {
  const result = await runQa(parseQaArguments(['connected', '--two-clients', '--invite', '--smoke']), {
    async onReady(state) {
      assert.equal(state.ready.connected, true);
      assert.equal(state.clients[1].ready.connected, false);
      assert.equal(state.stats.onlineUsers, 1);
      const address = Object.values(os.networkInterfaces()).flat().find(entry => entry.family === 'IPv4' && !entry.internal)?.address;
      if (address) assert.equal((await fetch(`http://${address}:${new URL(state.serverUrl).port}/health`)).ok, true);
    },
  });
  assert.ok(result.pids.every(pid => !alive(pid)));
  await assert.rejects(fs.access(result.root), /ENOENT/);
});

test('seeded chat files fill the storage past the share that marks the next ones to be removed', { timeout: 60_000 }, async () => {
  const result = await runQa(parseQaArguments(['connected', '--with-files', '--smoke']), {
    async onReady(state) {
      assert.equal(state.stats.messages, 67, '60 history messages, the owner seed and six messages with files');
      const stored = await fs.readdir(path.join(state.root, 'server', 'attachments'), { withFileTypes: true });
      assert.equal(stored.filter(entry => entry.isFile()).length, 17);
      assert.ok(state.prepared.includes('storage 93% full'));
    },
  });
  assert.ok(result.pids.every(pid => !alive(pid)));
  await assert.rejects(fs.access(result.root), /ENOENT/);
});

test('an attached hidden QA startup handles interruption without orphaning the real app or server', { timeout: 60_000 }, async () => {
  const result = await runQa(parseQaArguments(['connected', '--smoke']), { onReady() { process.emit('SIGINT'); } });
  assert.ok(result.pids.every(pid => !alive(pid)));
  await assert.rejects(fs.access(result.root), /ENOENT/);
});

test('interactive QA is visible before readiness and still cleans up on interruption', { timeout: 60_000 }, async () => {
  const result = await runQa(parseQaArguments(['connected']), {
    onReady(state) {
      assert.equal(state.windowVisible, true);
      assert.equal(state.ready.connected, true);
      process.emit('SIGINT');
    },
  });
  assert.ok(result.pids.every(pid => !alive(pid)));
  await assert.rejects(fs.access(result.root), /ENOENT/);
});
