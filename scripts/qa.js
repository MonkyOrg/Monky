import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startOwnedProcess } from './qa/process.js';

const require = createRequire(import.meta.url);
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const scenarios = ['connected', 'empty-forum', 'server-settings', 'voice', 'voice-receive', 'music', 'home', 'login', 'bot-install', 'tool-consent', 'updates'];
/** Scenarios that stop before any login: the QA server stays empty. */
const unauthenticatedScenarios = ['home', 'login', 'updates'];

export function parseQaArguments(args) {
  const result = { scenario: 'connected', smoke: false, realMedia: false, twoClients: false, inVoice: false, voiceInvite: false, sfu: false, withFiles: false, invite: false, watching: false, screenAudio: false, screenCodec: null, camera: false, bot: null, botRoot: null };
  let selected = false;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--smoke') result.smoke = true;
    else if (argument === '--real-media') result.realMedia = true;
    else if (argument === '--two-clients') result.twoClients = true;
    else if (argument === '--in-voice') result.inVoice = true;
    else if (argument === '--voice-invite') result.voiceInvite = true;
    else if (argument === '--sfu') result.sfu = true;
    else if (argument === '--with-files') result.withFiles = true;
    else if (argument === '--invite') result.invite = true;
    else if (argument === '--watching') result.watching = true;
    else if (argument === '--screen-audio') result.screenAudio = true;
    else if (argument === '--camera') result.camera = true;
    else if (argument.startsWith('--screen-codec=')) {
      const codec = argument.slice('--screen-codec='.length);
      if (codec !== 'h264' && codec !== 'av1') throw new Error('--screen-codec takes h264 or av1.');
      result.screenCodec = codec;
    }
    else if (argument === '--bot=fixture') {
      if (result.bot) throw new Error('Choose one explicit bot source.');
      result.bot = 'sdk-fixture';
    } else if (argument === '--bot-root' || argument.startsWith('--bot-root=')) {
      if (result.bot) throw new Error('Choose one explicit bot source.');
      const root = argument === '--bot-root' ? args[++index] : argument.slice('--bot-root='.length);
      if (!root || !path.isAbsolute(root)) throw new Error('--bot-root requires an explicit absolute production MonkyBot checkout path.');
      result.botRoot = root;
      result.bot = 'production';
    } else if (scenarios.includes(argument) && !selected) {
      result.scenario = argument;
      selected = true;
    } else throw new Error(`Unknown QA argument/scenario: ${argument}. Use --help.`);
  }
  if (unauthenticatedScenarios.includes(result.scenario) && result.bot) throw new Error('Home, login and updates QA must not install a bot.');
  if (result.smoke && result.realMedia) throw new Error('--real-media requires interactive QA; it cannot be combined with --smoke.');
  if (result.twoClients && result.scenario !== 'connected') throw new Error('--two-clients requires the connected scenario.');
  if (result.inVoice && result.scenario !== 'connected') throw new Error('--in-voice requires the connected scenario; voice scenarios already join.');
  if (result.voiceInvite && (!result.twoClients || result.inVoice)) throw new Error('--voice-invite requires --two-clients without --in-voice: the host is in the call and the member is not.');
  if (result.invite && (!result.twoClients || result.inVoice || result.voiceInvite)) throw new Error('--invite requires connected --two-clients and cannot be combined with --in-voice or --voice-invite: QA Espectador waits outside the server.');
  if (result.watching && !(result.twoClients && result.inVoice)) throw new Error('--watching requires --two-clients --in-voice: the host shares two screens to the member in the call.');
  if (result.screenAudio && !result.watching) throw new Error('--screen-audio requires --watching and explicitly shares computer audio to the local QA member.');
  if (result.screenCodec && !result.watching) throw new Error('--screen-codec requires --watching: it chooses the codec of the host\'s prepared screens.');
  if (result.camera && (!result.watching || result.realMedia)) throw new Error('--camera requires --watching and stays synthetic: it cannot be combined with --real-media.');
  // The voice scenarios' SDK fixture is a P2P peer.
  if (result.sfu && result.scenario !== 'connected') throw new Error('--sfu requires the connected scenario.');
  if (result.withFiles && result.scenario !== 'connected') throw new Error('--with-files requires the connected scenario.');
  if (['voice', 'voice-receive'].includes(result.scenario) && !result.bot) result.bot = 'sdk-fixture';
  if (result.scenario === 'voice-receive' && result.bot !== 'sdk-fixture') throw new Error('Voice reception QA uses its explicit SDK fixture.');
  if (['bot-install', 'tool-consent'].includes(result.scenario) && !result.bot) throw new Error('Choose --bot=fixture or an explicit --bot-root for this scenario.');
  if (result.scenario === 'music' && result.bot !== 'production') throw new Error('Music QA requires --bot-root. An SDK fixture is never production music.');
  return result;
}

export function isolatedEnvironment(root, extra = {}, { useSystemKeychain = false, platform = process.platform } = {}) {
  const env = {};
  for (const name of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'ComSpec', 'COMSPEC',
    'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'LANG', 'LC_ALL', 'TZ']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  // macOS resolves its Keychain through HOME; remapping it blocks safeStorage
  // on a "create login Keychain" prompt even with a valid unlocked CI fixture.
  const home = useSystemKeychain && platform === 'darwin' ? (process.env.HOME || os.homedir()) : root;
  return {
    ...env, HOME: home, USERPROFILE: root, APPDATA: path.join(root, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(root, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(root, 'config'), XDG_CACHE_HOME: path.join(root, 'cache'), XDG_DATA_HOME: path.join(root, 'data'),
    TMP: path.join(root, 'scratch'), TEMP: path.join(root, 'scratch'), TMPDIR: path.join(root, 'scratch'),
    MONKY_HOME: path.join(root, 'cli'), ...extra,
  };
}

export const scenarioPreparation = {
  connected: 'Fresh identity, authenticated owner, 100 QA respondents, custom roles held by QA Ana and QA Bruno, a server picture and banner, 60 sample chat messages for scrolling, and identified plus anonymous all-field QA forms with 100 varied responses each; no local consent, and voice only with --in-voice.',
  'empty-forum': 'Empty forum and chat, 20 members including the authenticated owner, 10 roles including built-in roles, and events enabled; no threads, messages or forms are seeded.',
  'server-settings': 'Connected owner and real General settings; no setting is edited for the test.',
  voice: 'Connected owner, muted synthetic input and real P2P SDK peer. The SDK fixture is not production music. /qa-miniapp opens a small miniapp in the call and can declare its platforms.',
  'voice-receive': 'Listening-only SDK fixture, muted synthetic input and a listening indicator without a block for unrequested publication. /qa-listen toggles reception; no audio is recorded.',
  music: 'Explicit production MonkyBot and real voice; waits for actual local consent and verified tools before ready. Playback itself is not invoked.',
  home: 'Fresh identity and completed introductory wizard only; no saved server or authentication.',
  login: 'Home with loopback address, nickname and test password filled; login is deliberately not submitted.',
  'bot-install': 'Connected owner and owned manifest URL filled in the real bot installation form; bot is deliberately not installed.',
  'tool-consent': 'Connected owner, installed bot and local command visible; permission and tool setup are deliberately untouched.',
  updates: 'Fresh identity, the app reporting a beta newer than every tagged release with the beta channel on, and a server hosted by the app itself; Settings opens at About and Updates. Nothing is installed.',
};

/**
 * A beta just above every release tagged in this checkout: the version the
 * updates scenario runs as, so every published release counts as older.
 */
export function simulatedBetaVersion(tags, compareReleaseVersions) {
  const newest = tags.map(tag => tag.trim().replace(/^v/, '')).filter(version => /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version))
    .sort(compareReleaseVersions).at(-1) ?? '0.0.0';
  const [major, minor, patch] = newest.split(/[.-]/).map(Number);
  return `${major}.${minor}.${patch + 1}-beta`;
}

/** A loopback port nothing listens on right now, for the server the app hosts itself. */
async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

export async function runQa(options, hooks = {}) {
  if (!scenarios.includes(options.scenario)) throw new Error('Unsupported QA scenario.');
  if (options.smoke && options.realMedia) throw new Error('Real capture devices require interactive QA.');
  if (options.twoClients && options.scenario !== 'connected') throw new Error('Two real QA clients require the connected scenario.');
  if (options.inVoice && options.scenario !== 'connected') throw new Error('Joining voice requires the connected scenario.');
  if (options.voiceInvite && (!options.twoClients || options.inVoice)) throw new Error('Calling someone to voice requires two QA clients, only the host in the call.');
  if (options.sfu && options.scenario !== 'connected') throw new Error('The SFU voice mode requires the connected scenario.');
  if (options.withFiles && options.scenario !== 'connected') throw new Error('Seeded chat files require the connected scenario.');
  if (options.invite && (!options.twoClients || options.inVoice)) throw new Error('Testing an invitation requires two QA clients outside a call.');
  if (options.watching && !(options.twoClients && options.inVoice)) throw new Error('Prepared screens require two QA clients in the call.');
  if (options.screenAudio && !options.watching) throw new Error('Prepared computer audio requires --watching.');
  if (options.camera && (!options.watching || options.realMedia)) throw new Error('The prepared synthetic camera requires --watching.');
  if (options.bot === 'production' ? !options.botRoot : options.botRoot) throw new Error('Production QA requires its explicit bot checkout; no fixture will be substituted.');
  const { developmentQaConfigSchema, developmentQaReportSchema, developmentQaRunName, botManifestSchema, PROTOCOL_VERSION,
    createServerInviteAppLink, compareReleaseVersions } = require('../packages/shared/dist/index.js');
  for (const filename of ['apps/client/dist/index.html', 'apps/client/dist-electron/main/main.js', 'apps/server/dist/server.js']) {
    await fs.access(path.join(repoRoot, ...filename.split('/'))).catch(() => { throw new Error(`Missing QA build: ${filename}. Run npm run qa (which builds first).`); });
  }
  if (options.botRoot) {
    options.botRoot = await fs.realpath(options.botRoot);
    const manifest = JSON.parse(await fs.readFile(path.join(options.botRoot, 'package.json'), 'utf8'));
    if (manifest.name !== '@monky/bot' || manifest.monky?.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error('The explicit checkout must be production @monky/bot with the same protocol as this Monky build.');
    }
    await fs.access(path.join(options.botRoot, 'dist', 'commands', 'index.js'))
      .catch(() => { throw new Error('Build the explicit production MonkyBot checkout first; no fixture will be substituted.'); });
  }
  const runId = randomUUID();
  const runs = path.join(repoRoot, '.qa', 'runs');
  await fs.mkdir(runs, { recursive: true });
  if (await fs.realpath(runs) !== path.join(await fs.realpath(repoRoot), '.qa', 'runs')) throw new Error('QA run directories must not redirect outside this checkout.');
  const root = path.join(runs, developmentQaRunName(runId));
  await fs.mkdir(root, { mode: 0o700 });
  // The native screen capture refuses paths over 240 characters (contract.h, SafeAbsolutePath), and its
  // longest one adds 126 to the profile: native-screen-capture\hooks-<digest>\data\obs-plugins\win-capture\...
  const profile = path.join(root, 'client');
  if (process.platform === 'win32' && profile.length > 114) {
    console.warn(`QA profile path has ${profile.length} characters (limit 114): screen sharing will fail with "Unsafe absolute path". Use a checkout with a shorter path.`);
  }
  const children = [];
  let failureReject;
  const failure = new Promise((_, reject) => { failureReject = reject; });
  failure.catch(() => {});
  const interruption = new Error('QA startup/session interrupted.');
  const interrupt = () => { failureReject(interruption); };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  const password = randomBytes(24).toString('hex');
  const startup = promise => Promise.race([promise, failure]);
  const spawn = (label, command, args, cwd, env, onMessage, windowsHide = true, { childRunId = runId, allowNormalExit = false } = {}) => {
    const child = startOwnedProcess(command, args, {
      cwd, env, runId: childRunId, label, onMessage, windowsHide, allowNormalExit, onFailure: failureReject, timeoutMs: options.smoke ? 60_000 : 180_000,
    });
    children.push(child);
    return child;
  };
  const serviceFile = path.join(repoRoot, 'scripts', 'qa', 'service.cjs');
  let result, error, memberRoot;
  const createProfile = async directory => {
    await fs.mkdir(directory);
    for (const child of [path.join('AppData', 'Roaming'), path.join('AppData', 'Local'), 'config', 'cache', 'data', 'scratch', 'cli']) {
      await fs.mkdir(path.join(directory, child), { recursive: true });
    }
  };
  try {
    for (const role of ['server', 'client', 'bot']) {
      await createProfile(path.join(root, role));
    }
    const serviceEnv = role => isolatedEnvironment(path.join(root, role), {
      MONKY_QA_SERVICE: JSON.stringify({
        root, role, runId, scenario: options.scenario, smoke: options.smoke, sfu: options.sfu === true, invite: options.invite === true,
        password, botRoot: options.botRoot ?? undefined,
      }),
    });
    const server = spawn('QA server', process.execPath, [serviceFile], path.join(root, 'server'), serviceEnv('server'));
    const serverReady = await startup(server.ready);
    if (serverReady.protocol !== PROTOCOL_VERSION) throw new Error('QA server/client build protocol mismatch.');
    if (options.scenario === 'empty-forum') {
      const fixture = await startup(server.call('qa-seed-empty-forum'));
      if (!fixture.id || fixture.members !== 19 || fixture.roles !== 10 || fixture.threads !== 0) {
        throw new Error('The empty forum and audience fixture was not prepared.');
      }
    }
    let pictures;
    if (options.scenario === 'connected') {
      const seeded = await startup(server.call('qa-seed-members', ['QA Ana', 'QA Bruno', 'QA Carla']));
      if (seeded.members !== 3) throw new Error('Connected QA member fixtures were not prepared.');
      const roles = await startup(server.call('qa-seed-roles'));
      if (roles.roles < 2) throw new Error('Connected QA custom roles were not prepared.');
      pictures = await startup(server.call('qa-seed-pictures'));
      if (!pictures.icon || !pictures.banner) throw new Error('Connected QA server picture and banner were not prepared.');
      const history = await startup(server.call('qa-seed-chat-history'));
      if (history.messages !== 60) throw new Error('Connected QA scrollable chat history was not prepared.');
      if (!options.smoke) {
        const forum = await startup(server.call('qa-seed-forum', { count: 200 }));
        if (!forum.id || forum.threads !== 200) throw new Error('Connected QA forum fixture was not prepared.');
      }
      if (options.withFiles) {
        const files = await startup(server.call('qa-seed-files'));
        if (files.files !== 17 || files.usedBytes < files.maxTotalBytes * 0.75 || files.usedBytes > files.maxTotalBytes) {
          throw new Error('Connected QA chat files were not prepared.');
        }
      }
    }
    const healthUrl = `http://127.0.0.1:${serverReady.port}/health`;
    if (!(await fetch(healthUrl, { signal: AbortSignal.timeout(5000), redirect: 'error' })).ok) throw new Error('The QA server health endpoint is not responsive.');
    let bot, botReady, joining = Promise.resolve();
    if (options.bot) {
      bot = spawn('QA bot', process.execPath, [serviceFile], path.join(root, 'bot'), serviceEnv('bot'));
      botReady = await startup(bot.ready);
      const address = new URL(botReady.manifestUrl);
      if (address.protocol !== 'http:' || address.hostname !== '127.0.0.1' || address.pathname !== '/manifest' ||
          address.username || address.password || address.search || address.hash) throw new Error('The QA bot must expose an owned loopback manifest.');
      const manifest = await fetch(address, { signal: AbortSignal.timeout(5000), redirect: 'error' });
      if (!manifest.ok) throw new Error('The owned bot manifest is unavailable.');
      const parsed = botManifestSchema.parse(await manifest.json());
      if (!parsed.commands?.length || parsed.registrationUrl !== `${address.origin}/register`) {
        throw new Error('The bot must register real commands and keep token registration inside its owned loopback endpoint.');
      }
    }
    const hostedPort = options.scenario === 'updates' ? await freePort() : undefined;
    const appVersion = options.scenario === 'updates'
      ? simulatedBetaVersion(execFileSync('git', ['tag', '--list', 'v*'], { cwd: repoRoot, encoding: 'utf8' }).split('\n'), compareReleaseVersions)
      : undefined;
    const config = developmentQaConfigSchema.parse({
      runId, scenario: options.scenario, smoke: options.smoke, nickname: options.twoClients ? 'QA Host' : 'QA Tester',
      realMedia: options.realMedia === true,
      ...(options.inVoice || options.voiceInvite ? { joinVoice: true } : {}),
      ...(options.voiceInvite ? { befriend: 'accept' } : {}),
      ...(options.watching ? { screens: 'share' } : {}),
      ...(options.screenAudio ? { screenAudio: true } : {}),
      ...(options.screenCodec ? { screenCodec: options.screenCodec } : {}),
      ...(options.camera ? { camera: true } : {}),
      server: { host: '127.0.0.1', port: serverReady.port, name: serverReady.name, password },
      ...(botReady ? { bot: botReady } : {}),
      ...(hostedPort ? { hostedPort } : {}),
    });
    const configFile = path.join(root, 'launch.json');
    await fs.writeFile(configFile, JSON.stringify({ ownerPid: process.pid, config }), { flag: 'wx', mode: 0o600 });
    const reports = [];
    const client = spawn('QA client', require('electron'), [
      path.join(repoRoot, 'apps', 'client'), `--user-data-dir=${profile}`,
    ], path.join(repoRoot, 'apps', 'client'), isolatedEnvironment(
      profile, { MONKY_QA_CONFIG: configFile, ...(appVersion ? { MONKY_SIM_VERSION: appVersion } : {}) }, { useSystemKeychain: true },
    ), message => {
      if (message.type !== 'qa-report') return;
      const report = developmentQaReportSchema.parse(message.report);
      if (report.runId !== runId || report.scenario !== options.scenario) { failureReject(new Error('Mismatched QA readiness report.')); return; }
      reports.push(report);
      if (report.phase === 'voice-joined' && bot) {
        // BOT_INSTALL registers the SDK connection under the installed bot ID.
        joining = bot.call('qa-join-voice', { serverId: report.botId, channelId: report.voiceChannelId });
        joining.catch(failureReject);
      }
      if (report.phase === 'waiting-consent') hooks.log?.('QA_PREPARING: real local consent and verified tools are required; not ready yet.');
    }, options.smoke === true, { allowNormalExit: options.twoClients === true });
    const ready = await startup(client.ready);
    await startup(joining);
    if ((options.inVoice || options.voiceInvite) && (!ready.voiceChannelId || ready.muted !== true)) {
      throw new Error('The QA client did not join the prepared voice channel with its microphone muted.');
    }
    if (options.watching && ready.screens !== 2) throw new Error('The QA host did not put its two prepared screens on air.');
    if (options.screenAudio && ready.screenAudio !== true) throw new Error('The QA host did not publish its prepared computer audio.');
    if (options.camera && ready.camera !== true) throw new Error('The QA host did not turn its prepared camera on.');
    if (options.scenario === 'connected') {
      const form = await startup(server.call('qa-seed-live-form', {
        userId: ready.userId,
        channelId: ready.textChannelId,
      }));
      if (!form.id || !form.anonymousId || form.forms !== 2 || form.fields !== 8 || form.responses !== 100) {
        throw new Error('Connected QA live-form fixture was not prepared.');
      }
    }
    const clients = [{ root, profile, nickname: config.nickname, runId, pid: client.child.pid, ready }];
    let member;
    if (options.twoClients) {
      const memberRunId = randomUUID();
      const directory = path.join(runs, developmentQaRunName(memberRunId));
      await fs.mkdir(directory, { mode: 0o700 });
      memberRoot = directory;
      const memberProfile = path.join(memberRoot, 'client');
      await createProfile(memberProfile);
      const memberConfig = developmentQaConfigSchema.parse({
        ...config, runId: memberRunId, role: 'member', nickname: 'QA Espectador', screenAudio: false, screenCodec: undefined,
        ...(options.watching ? { screens: 'watch' } : {}),
        ...(options.voiceInvite ? { joinVoice: undefined, befriend: 'ask' } : {}),
        // The person invited has a profile of its own and is not in the server yet.
        ...(options.invite ? { scenario: 'home', role: undefined, bot: undefined } : {}),
      });
      const memberFile = path.join(memberRoot, 'launch.json');
      await fs.writeFile(memberFile, JSON.stringify({ ownerPid: process.pid, config: memberConfig }), { flag: 'wx', mode: 0o600 });
      const memberReports = [];
      member = spawn('QA member', require('electron'), [
        path.join(repoRoot, 'apps', 'client'), `--user-data-dir=${memberProfile}`,
      ], path.join(repoRoot, 'apps', 'client'), isolatedEnvironment(
        memberProfile, { MONKY_QA_CONFIG: memberFile }, { useSystemKeychain: true },
      ), message => {
        if (message.type !== 'qa-report') return;
        const report = developmentQaReportSchema.parse(message.report);
        if (report.runId !== memberRunId || report.scenario !== memberConfig.scenario) throw new Error('Mismatched QA member readiness report.');
        memberReports.push(report);
      }, options.smoke === true, { childRunId: memberRunId, allowNormalExit: true });
      const memberReady = await startup(member.ready);
      if (options.invite) {
        if (memberReady.connected) throw new Error('The invited QA client must wait outside the server.');
      } else if (!memberReady.connected || memberReady.serverId !== ready.serverId || !memberReady.userId ||
          memberReady.userId === ready.userId || memberReady.botPermissions ||
          (bot && (memberReady.botId !== ready.botId || memberReady.commandCount !== ready.commandCount))) {
        throw new Error('The second real client must authenticate as a distinct ordinary member of the same server and see its installed bot.');
      }
      if (options.inVoice && (memberReady.voiceChannelId !== ready.voiceChannelId || memberReady.muted !== true)) {
        throw new Error('The QA member did not join the owner in the prepared voice channel with its microphone muted.');
      }
      if (options.voiceInvite && memberReady.voiceChannelId) throw new Error('The QA member must stay out of the call, to be called to it.');
      if (options.watching && memberReady.screens !== 2) throw new Error('The QA member is not watching the two screens the host prepared.');
      if (options.camera && memberReady.camera !== true) throw new Error('The QA member does not have the prepared screen and camera in focus.');
      clients.push({ root: memberRoot, profile: memberProfile, nickname: memberConfig.nickname,
        runId: memberRunId, pid: member.child.pid, ready: memberReady, reports: memberReports });
    }
    let windowVisible;
    for (const child of children) {
      const state = await startup(child.call('qa-ping'));
      if (!state.alive) throw new Error('A QA child failed its readiness ping.');
      if (child === client || child === member) {
        windowVisible = state.visible;
        if (windowVisible !== !options.smoke) throw new Error('The QA client window visibility does not match the interactive/smoke scenario.');
      }
    }
    const stats = await startup(server.call('qa-snapshot'));
    const expectsLogin = !unauthenticatedScenarios.includes(options.scenario);
    const inside = options.invite ? 1 : clients.length;
    const expectedMembers = options.scenario === 'connected' ? 100 + inside : options.scenario === 'empty-forum' ? 20 : 1;
    const messagesReady = options.scenario === 'empty-forum' ? stats.messages === 0 : stats.messages >= 1;
    if (ready.connected !== expectsLogin || (expectsLogin &&
        (stats.onlineUsers !== inside || stats.members !== expectedMembers || !messagesReady)) ||
        (!expectsLogin && (stats.members !== 0 || stats.messages !== 0))) throw new Error('QA readiness disagrees with the real authenticated server state.');
    if (bot) {
      const state = await startup(bot.call('qa-snapshot'));
      if (options.scenario === 'bot-install' ? state.connected.length !== 0 : !state.connected.includes(ready.botId)) {
        throw new Error('QA bot readiness disagrees with its authenticated SDK connection.');
      }
      if (options.scenario !== 'bot-install' && (!ready.botPermissions ||
          state.permissions?.reviewedBy !== ready.userId ||
          JSON.stringify(state.permissions) !== JSON.stringify(ready.botPermissions))) {
        throw new Error('The SDK and administrator disagree about the real reviewed bot permissions.');
      }
      if (['voice', 'voice-receive', 'music'].includes(options.scenario) && (!state.voice || state.humanPeers < 1 || !ready.peers)) {
        throw new Error('The required real voice connection is no longer ready.');
      }
      if (options.scenario === 'voice-receive' && !state.receiving) throw new Error('The SDK fixture is not receiving voice.');
    }
    result = { scenario: options.scenario, root, runId, serverUrl: `ws://127.0.0.1:${serverReady.port}`,
      // Another participant (a web version from `npm run dev:web`, at `#` plus the link's fragment) enters this disposable server.
      invite: createServerInviteAppLink({ v: 1, host: '127.0.0.1', port: serverReady.port, password }),
      botManifestUrl: botReady?.manifestUrl, botKind: botReady?.kind, appVersion, hostedPort, pids: children.map(child => child.child.pid),
      prepared: (options.realMedia
        ? `${scenarioPreparation[options.scenario].replace('synthetic input', 'real input')} Real capture devices enabled explicitly; camera starts only on user action.`
        : scenarioPreparation[options.scenario]) +
        (options.scenario === 'connected' && !options.smoke
          ? ' Example forum available with 200 seeded threads for lazy-loading checks.'
          : '') +
        (options.inVoice ? ' Every QA client is in the first voice channel, microphone muted, with an emoji and QA STATUS tag. The member focuses its own card, leaving the host in the thumbnail strip.' : '') +
        (options.voiceInvite ? ' QA Host is in the first voice channel, microphone muted; QA Espectador is online, out of the call, and they are friends.' : '') +
        (options.watching ? ' QA Host shares two screens (its monitor and its own window) and QA Espectador watches both from the stage.' : '') +
        (options.screenAudio ? ' The monitor also shares computer audio, ready to test handing sound over to a game.' : '') +
        (options.screenCodec ? ` The host's screens go out in ${options.screenCodec === 'h264' ? 'H.264' : 'AV1'}, chosen in its settings.` : '') +
        (options.camera ? ' QA Host also has its synthetic camera on; QA Espectador has the monitor and the camera in focus.' : '') +
        (options.invite ? ' QA Espectador waits at Home, outside the server, ready to paste an invitation copied by QA Host. The server answers at every address of this computer, on the local network included.' : '') +
        (options.sfu ? ' Voice and screens go through the server SFU.' : '') +
        (options.withFiles ? ' 17 chat files in qa-chat (images, PDF, .exe and a 400 MB backup downloaded at 20 MB/s), storage 93% full with the next files to be removed marked.' : ''),
      mediaDevices: options.realMedia ? 'real' : 'synthetic', windowVisible, ready, stats, pictures, reports, clients };
    await hooks.onReady?.(result);
    hooks.log?.(`QA_READY ${JSON.stringify(result)}`);
    if (!options.smoke) await Promise.race([member ? Promise.all([client.closed, member.closed]) : client.closed, failure]);
  } catch (caught) { if (caught !== interruption) error = caught; }
  finally {
    const failures = [];
    for (const child of [...children].reverse()) {
      try { await child.stop(); } catch (cleanupError) { failures.push(cleanupError); }
    }
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    if (children.every(child => child.isClosed())) {
      for (const directory of [root, memberRoot].filter(Boolean)) {
        try { await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); }
        catch (cleanupError) { failures.push(cleanupError); }
      }
    } else failures.push(new Error(`Could not confirm owned child termination; preserving QA data at ${[root, memberRoot].filter(Boolean).join(', ')}.`));
    if (failures.length) {
      const causes = [...(error ? [error] : []), ...failures];
      const primary = causes[0];
      error = new AggregateError(causes,
        `Prepared QA startup/shutdown failed: ${primary instanceof Error ? primary.message : String(primary)}`);
    }
  }
  if (error) throw error;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.includes('--help')) {
    console.log('Usage: npm run qa -- [scenario] [--two-clients] [--in-voice | --voice-invite] [--watching] [--screen-audio] [--screen-codec=h264|av1] [--camera] [--sfu] [--with-files] [--invite] [--bot=fixture | --bot-root <absolute MonkyBot checkout>] [--smoke | --real-media]\n');
    for (const scenario of scenarios) console.log(`${scenario}: ${scenarioPreparation[scenario]}`);
    console.log('\nFresh isolated data is removed on shutdown. Ctrl+C closes owned processes. Normal npm start is unchanged.');
    console.log('--real-media explicitly enables physical camera/microphone devices for interactive evaluation. Default and smoke use synthetic capture.');
    console.log('--two-clients opens connected QA with distinct owner/member profiles on the same server. Closing one leaves the other running; closing both or Ctrl+C ends QA.');
    console.log('--in-voice puts every connected QA client in the first voice channel, microphone muted, so call-only actions are ready to test.');
    console.log('--voice-invite (with --two-clients) leaves QA Host in the first voice channel and QA Espectador online out of it, already friends: calling someone to the voice channel, where a friend is and the call time are ready to test.');
    console.log('--sfu runs the connected server in SFU voice mode, so voice and screens go through the server instead of P2P.');
    console.log('--with-files posts 17 files in qa-chat (one of 400 MB, downloaded at 20 MB/s to watch its progress) and fills the storage to 93%, so the server files list marks the next ones to be removed.');
    console.log('--invite (with --two-clients) leaves QA Espectador at Home, outside the server, and has the server answer at every address of this computer, to test an invitation from copying to joining.');
    console.log('--watching (with --two-clients --in-voice) has QA Host share two screens and QA Espectador watch both from the stage.');
    console.log('--screen-audio (with --watching) explicitly shares computer audio from the monitor to the local QA member.');
    console.log('--screen-codec=h264|av1 (with --watching) chooses the codec of the host\'s screens in its settings, instead of the automatic choice.');
    console.log('--camera (with --watching) turns QA Host\'s synthetic camera on and leaves the monitor and the camera in focus for QA Espectador.');
  } else {
    runQa(parseQaArguments(process.argv.slice(2)), { log: console.log })
      .catch(error => { console.error(error); process.exitCode = 1; });
  }
}
