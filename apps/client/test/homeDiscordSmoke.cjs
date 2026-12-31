const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const clientRoot = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const assert = require('node:assert/strict');
  const { test } = require('node:test');
  test('Discord-style Home, add-server rail modal and background auto-connect', { timeout: 150_000 }, async () => {
    const profile = path.join(clientRoot, 'dist-test', `home-discord-profile-${process.pid}`);
    fs.mkdirSync(profile, { recursive: true });
    const env = { ...process.env, MONKY_HOME_AUTO_ENTRY_PROFILE: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    try {
      const code = await new Promise((resolve, reject) => {
        const child = spawn(require('electron'), [__filename], { cwd: clientRoot, env, stdio: 'inherit' });
        child.once('error', reject);
        child.once('exit', resolve);
      });
      assert.equal(code, 0);
    } finally {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
} else {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', process.env.MONKY_HOME_AUTO_ENTRY_PROFILE);
  app.on('window-all-closed', () => {});
  let vite, window, timer;
  let phase = 'startup';
  const finish = async code => {
    clearTimeout(timer);
    if (window && !window.isDestroyed()) window.destroy();
    await vite?.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    timer = setTimeout(() => {
      console.error(`Home Discord smoke timed out during ${phase}`);
      void finish(1);
    }, 120_000);
    const { createServer } = await import('vite');
    const mainPath = path.join(clientRoot, 'src', 'renderer', 'main.ts');
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'),
      cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
      plugins: [{
        name: 'home-discord-fixture',
        enforce: 'pre',
        resolveId(id) {
          if (id === '/home-discord-shared.js') return '\0home-discord-shared';
        },
        load(id) {
          if (id === '\0home-discord-shared') return "export { MessageType, Permission, PROTOCOL_VERSION } from '@monky/shared';";
        },
        transform(code, id) {
          if (path.normalize(id.split('?')[0]) === mainPath) {
            return { code: `${code}\nexport { App as HomeTestApp };`, map: null };
          }
        },
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url !== '/__home_discord__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><html><head><link rel="stylesheet" href="/styles/theme.css"></head><body><div id="app"></div></body></html>');
          });
        },
      }],
    });
    const http = vite.httpServer;
    if (!http) throw new Error('Missing Vite HTTP server');
    await new Promise((resolve, reject) => {
      http.once('error', reject);
      http.listen(0, '127.0.0.1', () => { http.removeListener('error', reject); resolve(); });
    });
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing Vite listener');
    window = new BrowserWindow({
      show: false, width: 1280, height: 900,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true },
    });
    window.webContents.on('console-message', (_event, level, message) => {
      if (level >= 3) console.error(`[renderer:${phase}] ${message}`);
    });
    await window.loadURL(`http://127.0.0.1:${address.port}/__home_discord__`);
    const evaluate = code => window.webContents.executeJavaScript(code, true);
    phase = 'renderer smoke';
    const checks = await evaluate(`(${setupHomeDiscordSmoke.toString()})()`);
    console.log(`Home Discord smoke: ${checks} checks passed`);
    phase = 'first launch guide';
    await window.loadURL(`http://127.0.0.1:${address.port}/__home_discord__`);
    const guideChecks = await evaluate(`(${setupFirstLaunchGuideSmoke.toString()})()`);
    console.log(`First launch guide smoke: ${guideChecks} checks passed`);
    phase = 'direct messages after Home';
    await window.loadURL(`http://127.0.0.1:${address.port}/__home_discord__`);
    const dmChecks = await evaluate(`(${setupDirectMessagesAfterHomeSmoke.toString()})()`);
    console.log(`Direct messages after Home smoke: ${dmChecks} checks passed`);
    await finish(0);
  }).catch(async error => {
    console.error(`Home Discord smoke failed during ${phase}`, error);
    await finish(1);
  });
}

async function setupHomeDiscordSmoke() {
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  const equal = (actual, expected, message) => check(JSON.stringify(actual) === JSON.stringify(expected),
    `${message}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  const tick = () => new Promise(resolve => setTimeout(resolve, 25));
  const until = async (condition, message) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (condition()) return;
      await tick();
    }
    throw new Error(message);
  };

  const identity = { clientId: 'fixture-client', publicKey: 'fixture-public-key' };
  const signatures = [];
  const sockets = [];
  const sent = [];
  const lanFoundListeners = new Set();
  const lanLostListeners = new Set();
  const hostStatusListeners = new Set();
  const startedHosts = [];
  const saved = (host, port, lastConnected = 1) => ({
    host, port, name: `${host} ${port}`, serverId: `server-${port}`, lastConnected, password: `fixture-password-${port}`,
  });
  const first = saved('first.test', 5101, 2);
  const second = saved('second.test', 5102, 1);

  window.api = {
    getIdentityStatus: async () => ({ state: 'ready' }),
    getIdentity: async () => identity,
    signChallenge: async nonce => { signatures.push(nonce); return { signature: `fixture-signature:${nonce}` }; },
    getClientLogConfig: async () => ({ enabled: false }),
    writeClientLog: async () => {},
    onAppBeforeQuit: () => () => {},
    onTrayToggleMute: () => () => {},
    onTrayToggleDeafen: () => () => {},
    onTrayLeaveCall: () => () => {},
    updateTrayVoiceStatus: async () => {},
    setWindowInServer: async () => {},
    stopLanDiscovery: async () => {},
    startLanDiscovery: async () => {},
    onLanDiscoveryFound: listener => { lanFoundListeners.add(listener); return () => lanFoundListeners.delete(listener); },
    onLanDiscoveryLost: listener => { lanLostListeners.add(listener); return () => lanLostListeners.delete(listener); },
    hostServerStatus: async () => ({ servers: [] }),
    hostServerStart: async options => { startedHosts.push(options); return { success: true }; },
    hostServerStop: async () => ({ success: true }),
    hostServerDeleteData: async () => ({ success: true }),
    onHostServerStatusChanged: listener => { hostStatusListeners.add(listener); return () => hostStatusListeners.delete(listener); },
    setLanguage: async () => {},
    setMinimizeToTray: async () => {},
    signalRendererReady: () => {},
    maximize: async () => {},
    getAppVersion: async () => '0.0.0-fixture',
    openExternal: async () => {},
  };

  localStorage.setItem('monky_saved_servers', JSON.stringify([first, second]));
  localStorage.setItem('monky_nickname', 'Fixture');
  localStorage.setItem('monky_avatar', 'data:image/png;base64,fixture');
  localStorage.setItem('monky_settings', JSON.stringify({
    onboardingCompleted: true,
    autoConnectServers: false,
    autoEntryServerKeys: [],
  }));
  window.fetch = async url => {
    const text = String(url);
    if (text.includes('offline.test')) throw new Error('offline');
    return new Response(JSON.stringify({ name: 'Preview', userCount: 1, voiceUserCount: 0, users: [], voiceUsers: [] }), { status: 200 });
  };
  navigator.mediaDevices.enumerateDevices = async () => [];
  navigator.mediaDevices.getUserMedia = async () => { throw new Error('Home smoke must not capture media'); };

  const [{ HomeTestApp }, { sessionManager: sessions, sessionKeyFor }, { settingsStore: settings },
    { connectionStore: connection }, { serverRailView }, shared] = await Promise.all([
    import('/main.ts'), import('/core/SessionManager.ts'), import('/stores/settingsStore.ts'),
    import('/stores/connectionStore.ts'), import('/views/ServerRailView.ts'), import('/home-discord-shared.js'),
  ]);
  const { MessageType, PROTOCOL_VERSION } = shared;
  const payloadFor = port => {
    const hosted = connection.createdServerOnPort(port);
    const user = {
      id: identity.clientId, sessionId: `${identity.clientId}:fixture-device-${port}`, clientId: identity.clientId,
      nickname: 'Fixture', status: 'ONLINE', joinedAt: 1,
    };
    return {
      currentUser: user,
      voiceRestrictions: { serverMuted: false, serverDeafened: false },
      server: {
        id: hosted?.id ?? `server-${port}`, name: hosted?.name ?? `Server ${port}`, createdAt: 1, maxUsers: 0, voiceMode: 'p2p',
        channels: [
          { id: `text-${port}`, name: 'general', type: 'TEXT', position: 0, createdAt: 1 },
          { id: `voice-${port}`, name: 'Voice', type: 'VOICE', position: 1, createdAt: 2 },
        ],
        members: [user], knownMembers: [user], voiceStates: {}, roles: [], userRoles: [],
        ownerId: user.id, myPermissions: 2147483647, protocol: { version: PROTOCOL_VERSION, features: [] },
      },
    };
  };
  class FixtureSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    onopen = null;
    onmessage = null;
    onerror = null;
    onclose = null;
    constructor(url) {
      this.url = url;
      this.port = Number(new URL(url).port);
      sockets.push(this);
      queueMicrotask(() => {
        this.readyState = FixtureSocket.OPEN;
        this.onopen?.({});
      });
    }
    reply(type, requestId, payload) {
      queueMicrotask(() => {
        if (this.readyState === FixtureSocket.OPEN) this.onmessage?.({ data: JSON.stringify({ type, requestId, payload }) });
      });
    }
    send(raw) {
      const message = JSON.parse(raw);
      sent.push({ ...message, port: this.port });
      if (message.type === MessageType.AUTH_CONNECT) {
        this.reply(MessageType.AUTH_CHALLENGE, message.requestId, { nonce: String(this.port).padStart(64, '0') });
      } else if (message.type === MessageType.AUTH_CHALLENGE_RESPONSE) {
        this.reply(MessageType.AUTH_SUCCESS, message.requestId, payloadFor(this.port));
      } else if (message.type === MessageType.USER_UPDATE_AVATAR || message.type === MessageType.PING) {
        this.reply(message.type === MessageType.PING ? MessageType.PONG : message.type, message.requestId, {});
      }
    }
    close() {
      if (this.readyState === FixtureSocket.CLOSED) return;
      this.readyState = FixtureSocket.CLOSED;
      queueMicrotask(() => this.onclose?.({}));
    }
  }
  window.WebSocket = FixtureSocket;

  new HomeTestApp();
  await until(() => !!document.querySelector('#home-view'), 'Home shell did not render');
  check(document.querySelector('#server-rail-home')?.getAttribute('aria-current') === 'page', 'Home rail button is selected');
  check(!!document.querySelector('#home-dm-list .home-dm-empty'), 'DM list renders its empty state');
  check([...document.querySelectorAll('.friends-tab')].map(node => node.textContent).join(' ').includes('Disponível')
    || [...document.querySelectorAll('.friends-tab')].map(node => node.textContent).join(' ').includes('Available'), 'Friends tabs render');
  check(!document.querySelector('.members-sidebar'), 'Home does not render the members sidebar');
  check(!!document.querySelector('#server-rail-add.server-rail-add'), 'Rail plus button is rendered at the end of the list');
  await new Promise(resolve => setTimeout(resolve, 150));
  equal(sockets.length, 0, 'autoConnectServers=false prevents background startup connections');

  settings.autoConnectServers = true;
  settings.save();
  await until(() => sockets.length === 2, 'background auto-connect did not open every saved server');
  equal(sockets.map(socket => socket.port).sort(), [5101, 5102], 'background auto-connect opens all rail servers');
  check(sessions.isHome(), 'background auto-connect keeps Home focused');
  check(signatures.length === 2, 'background connections authenticate with the saved identity');

  // Called to a voice channel by someone of a server that is not on screen: a notice offers to join, and only a click does.
  const { voiceInvite } = await import('/core/VoiceInvite.ts');
  const joins = [];
  voiceInvite.dispose();
  voiceInvite.start({ enterVoiceChannel: async (sessionKey, channelId) => { joins.push([sessionKey, channelId]); return true; } });
  const inviteNotice = () => [...document.querySelectorAll('.chat-copy-toast:not([data-ui-closing])')].find(node => node.textContent.includes('<i>Ana</i>'));
  const firstSocket = sockets.find(socket => socket.port === 5101);
  const callTo = channelId => firstSocket.reply(MessageType.VOICE_INVITE_RECEIVED, undefined, { fromUserId: 'ana', nickname: '<i>Ana</i>', channelId });
  settings.voiceAttentionEnabled = false;
  callTo('voice-5101');
  await tick();
  check(!inviteNotice(), 'who turned attention calls off sees no invitation');
  settings.voiceAttentionEnabled = true;
  callTo('text-5101');
  callTo('unknown');
  await tick();
  check(!inviteNotice(), 'an invitation to a room this person does not see is ignored');
  callTo('voice-5101');
  await until(inviteNotice, 'the invitation did not show');
  check(inviteNotice().textContent.includes('Voice') && inviteNotice().textContent.includes('Server 5101') && !inviteNotice().querySelector('i'),
    'the invitation names the room and the server, with the nickname as text');
  check(joins.length === 0 && sessions.isHome(), 'being called joins nothing by itself');
  const [joinButton, dismissButton] = inviteNotice().querySelectorAll('button');
  check(!!dismissButton, 'the invitation can be declined');
  joinButton.click();
  await until(() => joins.length === 1, 'accepting the invitation did not join');
  equal(joins[0], [sessionKeyFor('first.test', 5101), 'voice-5101'], 'accepting joins that room on that server');
  check(!sessions.isHome(), 'accepting shows the server of the call');
  document.querySelector('#server-rail-home').click();
  await until(() => !!document.querySelector('#home-view'), 'Home did not come back after the invitation');

  document.querySelector('#server-rail-add').click();
  await until(() => !!document.querySelector('#add-server-modal'), 'plus modal did not open');
  check(!!document.querySelector('#add-server-option-create'), 'plus modal offers server creation');
  check(!!document.querySelector('#add-server-option-join'), 'plus modal offers joining a server');
  document.querySelector('#add-server-option-create').click();
  await until(() => !!document.querySelector('#add-server-create-form'), 'create form did not render');
  check(!!document.querySelector('#add-server-open-tutorials'), 'create flow exposes hosting tutorials');
  check(!!document.querySelector('#add-server-name') && !!document.querySelector('#add-server-local-port'), 'create form has server name and port');
  const voiceModes = document.querySelector('#add-server-voice-mode-cards');
  const sfuCard = voiceModes.querySelector('[data-mode="sfu"]');
  const p2pCard = voiceModes.querySelector('[data-mode="p2p"]');
  const advanced = document.querySelector('#add-server-advanced');
  check(!document.querySelector('#add-server-text-channel, #add-server-voice-channel'), 'create form does not ask for channel names');
  check(advanced.hidden && advanced.contains(voiceModes) && advanced.contains(document.querySelector('#add-server-local-port')),
    'port and voice mode wait under the advanced options');
  check(sfuCard.getAttribute('aria-pressed') === 'true' && document.querySelector('#add-server-voice-mode').value === 'sfu',
    'a new server starts in SFU mode');
  document.querySelector('#add-server-advanced-toggle').click();
  check(!advanced.hidden && document.querySelector('#add-server-advanced-toggle').getAttribute('aria-expanded') === 'true',
    'the advanced options open on demand');
  const estimator = document.querySelector('#add-server-capacity');
  const estimatorPanel = document.querySelector('#add-server-capacity-panel');
  const estimate = document.querySelector('#add-server-capacity-result');
  const upload = document.querySelector('#add-server-capacity-upload');
  const answerUpload = mbps => {
    upload.value = mbps;
    upload.dispatchEvent(new Event('change', { bubbles: true }));
  };
  check(!estimator.hidden && estimatorPanel.hidden, 'with SFU, only the capacity question shows at first');
  document.querySelector('#add-server-capacity-toggle').click();
  check(!estimatorPanel.hidden && estimate.hidden && upload.value === '',
    'opening the question shows no estimate before an answer');
  answerUpload('10');
  const slowEstimate = estimate.querySelector('.capacity-headline')?.textContent;
  check(!estimate.hidden && /\d/.test(slowEstimate), 'answering the question shows the estimate');
  answerUpload('1000');
  check(estimate.querySelector('.capacity-headline').textContent !== slowEstimate, 'another answer replaces the estimate');
  p2pCard.click();
  await until(() => estimator.hidden, 'the capacity question stayed with P2P');
  sfuCard.click();
  check(!estimator.hidden, 'the capacity question comes back with SFU');
  p2pCard.click();
  check(voiceModes.getAttribute('role') === 'group' && voiceModes.classList.contains('input-mode-cards')
    && p2pCard.getAttribute('aria-pressed') === 'true' && sfuCard.getAttribute('aria-pressed') === 'false'
    && document.querySelector('#add-server-voice-mode').value === 'p2p' && !p2pCard.hasAttribute('style'),
  'create form picks the voice mode with the shared choice cards, styled by the theme');
  document.querySelector('#add-server-create-back').click();
  await until(() => !!document.querySelector('#add-server-option-join'), 'choice screen did not return');
  document.querySelector('#add-server-option-join').click();
  await until(() => !!document.querySelector('#add-server-join-form'), 'join form did not render');
  check(!!document.querySelector('#add-server-invite') && !!document.querySelector('#add-server-lan-section'), 'join flow has invite paste and LAN discovery');
  for (const listener of lanFoundListeners) listener({ host: '192.168.0.25', port: 3210, serverName: 'LAN Fixture', version: 'test' });
  await until(() => document.querySelector('#add-server-lan-section')?.textContent.includes('LAN Fixture'), 'LAN result did not render');
  document.querySelector('#add-server-close').click();

  connection.saveCreatedServer({
    id: 'owned-fixture', name: 'Owned Fixture', port: 5200, password: 'pw',
    textChannel: 'geral', voiceChannel: 'Geral', createdAt: Date.now(), lastStarted: Date.now(), voiceMode: 'p2p',
  });
  serverRailView.render();
  const ownedButton = document.querySelector('.server-rail-avatar[data-port="5200"]');
  check(!!ownedButton, 'created local server appears in the rail');
  ownedButton.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }));
  await until(() => !!document.querySelector('.floating-context-menu'), 'owned server context menu did not open');
  const menuText = document.querySelector('.floating-context-menu').textContent;
  const portuguese = ['Iniciar', 'Excluir'].some(label => menuText.includes(label));
  for (const label of portuguese ? ['Iniciar', 'Monitor', 'Excluir'] : ['Start', 'Monitor', 'Delete']) {
    check(menuText.includes(label), `owned server context menu includes ${label}`);
  }
  check(menuText.includes(portuguese ? 'Excluir servidor e dados locais' : 'Delete server and local data'),
    'local deletion explicitly names the server and its data');
  check(!menuText.includes(portuguese ? 'Remover conexão da lista' : 'Remove connection from list'),
    'a created server has no misleading second removal action');
  check(!menuText.includes(portuguese ? 'Parar' : 'Stop'), 'a stopped server offers Start, not Stop');
  // Once the main process reports it running, the same menu offers Stop instead.
  for (const listener of hostStatusListeners) listener({ servers: [{ port: 5200, serverId: 'owned-fixture' }] });
  document.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  document.querySelector('.server-rail-avatar[data-port="5200"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }));
  await until(() => document.querySelector('.floating-context-menu:not([data-ui-closing])')?.textContent.includes(portuguese ? 'Parar' : 'Stop'),
    'a running server offers Stop');
  check(!document.querySelector('.floating-context-menu:not([data-ui-closing])').textContent.includes(portuguese ? 'Iniciar' : 'Start'),
    'a running server does not offer Start');
  for (const listener of hostStatusListeners) listener({ servers: [] });

  document.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const remoteButton = document.querySelector('.server-rail-avatar[data-port="5101"]');
  remoteButton.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }));
  await until(() => !!document.querySelector('.floating-context-menu:not([data-ui-closing])'), 'remote server menu did not open');
  const remoteText = document.querySelector('.floating-context-menu:not([data-ui-closing])').textContent;
  check(remoteText.includes(portuguese ? 'Remover conexão da lista' : 'Remove connection from list'),
    'a remote server offers removal of the saved connection');
  check(!remoteText.includes(portuguese ? 'Excluir servidor e dados locais' : 'Delete server and local data'),
    'a remote server never offers deleting hosted data');
  document.dispatchEvent(new MouseEvent('click', { bubbles: true }));

  const { deleteOwnedServer } = await import('/views/serverRail/hostedServerActions.ts');
  const originalApi = { hostServerStatus: window.api.hostServerStatus, hostServerStop: window.api.hostServerStop,
    hostServerDeleteData: window.api.hostServerDeleteData, hostServerStats: window.api.hostServerStats };
  const deletionTarget = { id: 'delete-fixture', name: '<Delete Fixture>', port: 5300,
    textChannel: 'geral', voiceChannel: 'Geral', createdAt: 1, lastStarted: 1 };
  connection.saveCreatedServer(deletionTarget);
  const dialog = () => document.querySelector(':is(.modal-backdrop:not([data-ui-closing]), [data-modal-step]) .dialog-card');
  for (const scenario of ['cancel-delete', 'cancel-stop', 'stop-fails', 'delete-fails', 'other-instance', 'success']) {
    let stops = 0, deletions = 0;
    window.api.hostServerStatus = async () => ({ servers: [
      { port: 5300, serverId: scenario === 'other-instance' ? 'another-server' : deletionTarget.id },
    ] });
    window.api.hostServerStats = async () => ({ onlineUsers: scenario === 'cancel-stop' ? 2 : 0 });
    window.api.hostServerStop = async () => { stops++; return { success: scenario !== 'stop-fails' }; };
    window.api.hostServerDeleteData = async () => {
      deletions++;
      return { success: scenario === 'success', error: 'Deletion fixture refused' };
    };
    let settled = false;
    const pending = deleteOwnedServer(deletionTarget).then(() => { settled = true; });
    await until(() => !!dialog(), `delete confirmation missing: ${scenario}`);
    check(dialog().textContent.includes('<Delete Fixture>') && !dialog().querySelector('delete'),
      `the deletion warning renders the server name as text: ${scenario}; ${dialog().textContent.slice(0, 200)}`);
    check(dialog().querySelector('[data-action="cancel"]') === document.activeElement,
      'permanent deletion focuses Cancel');
    dialog().querySelector(`[data-action="${scenario === 'cancel-delete' ? 'cancel' : 'confirm'}"]`).click();
    if (scenario === 'cancel-stop') {
      await until(() => !!dialog(), 'occupied server stop confirmation missing');
      dialog().querySelector('[data-action="cancel"]').click();
      await until(() => settled || deletions > 0, 'cancelled stop did not settle');
      equal(deletions, 0, 'cancelling the stop never proceeds to data deletion');
    } else if (['stop-fails', 'delete-fails', 'other-instance'].includes(scenario)) {
      await until(() => !!dialog(), `deletion failure alert missing: ${scenario}`);
      check(dialog().textContent.includes(scenario === 'stop-fails'
        ? (portuguese ? 'Não foi possível encerrar' : 'Could not stop') : 'Deletion fixture refused'),
      'a failed stop or deletion is explicitly reported');
      dialog().querySelector('[data-action="confirm"]').click();
    }
    await pending;
    await until(() => !dialog(), `previous deletion dialog did not close: ${scenario}`);
    equal(stops, ['stop-fails', 'delete-fails', 'success'].includes(scenario) ? 1 : 0,
      `only the matching server is stopped after consent: ${scenario}`);
    equal(deletions, ['delete-fails', 'other-instance', 'success'].includes(scenario) ? 1 : 0,
      `cancellation or a failed stop prevents deletion: ${scenario}`);
    check(connection.createdServers.some(server => server.id === deletionTarget.id) === (scenario !== 'success'),
      `the created entry is removed only after successful deletion: ${scenario}`);
    check(!!connection.findSavedServer({ host: '127.0.0.1', port: 5300 }) === (scenario !== 'success'),
      `the saved connection survives a failed deletion: ${scenario}`);
  }
  Object.assign(window.api, originalApi);

  equal(startedHosts.length, 0, 'background auto-connect did not start stopped hosted servers');
  await until(() => sent.some(message => message.type === MessageType.USER_UPDATE_AVATAR), 'background sessions did not receive the global avatar');
  check(true, 'background sessions receive the global avatar');

  // Logout: red button at the bottom of Settings, confirmation with export, and a full account wipe.
  const logoutCalls = [];
  let logoutResult = { success: false, error: 'disk busy' };
  window.api.logOut = async () => { logoutCalls.push(sessions.getAll().length); return logoutResult; };
  window.api.exportIdentity = async () => ({ success: true, code: 'fixture-code' });
  localStorage.setItem('monky_language', 'pt-BR');
  localStorage.setItem('monky.categories.collapsed.server-5101', '["c1"]');
  settings.selectedMicrophoneId = 'fixture-mic';
  settings.autoEntryServerKeys = ['first.test:5101'];
  settings.save();
  // Saving settings does not probe the saved servers (R-SHELL-2): the rail's own
  // round brings the created server in, and it settles before the scenario starts.
  await serverRailView.refreshServerRailStatuses();
  await until(() => sessions.getAll().some(session => session.port === 5200), 'the rail round did not connect the created server');
  let stableKeys = '';
  for (let stableTicks = 0; stableTicks < 8;) {
    await tick();
    const keys = sessions.getAll().map(session => session.key).join(',');
    stableTicks = keys === stableKeys ? stableTicks + 1 : 0;
    stableKeys = keys;
  }
  const sessionsBeforeLogout = sessions.getAll().length;
  const sessionKeysBeforeLogout = sessions.getAll().map(session => session.key ?? session.id);
  check(sessionsBeforeLogout >= 2, 'logout scenario starts connected to the saved servers');
  const { settingsModal } = await import('/views/SettingsModal.ts');
  await settingsModal.open();
  const sidebar = document.querySelector('.settings-sidebar');
  const logoutButton = document.querySelector('#settings-logout-btn');
  check(!!logoutButton && sidebar.lastElementChild === logoutButton, 'logout is the last item of the settings sidebar');
  check(!logoutButton.classList.contains('settings-tab-btn') && !logoutButton.dataset.tab, 'logout button is not a settings tab');
  check(getComputedStyle(logoutButton).color === getComputedStyle(document.documentElement).getPropertyValue('--danger').trim()
    || getComputedStyle(logoutButton).color.startsWith('rgb(2'), `logout button is red (${getComputedStyle(logoutButton).color})`);
  const sidebarRect = sidebar.getBoundingClientRect();
  check(sidebarRect.bottom - logoutButton.getBoundingClientRect().bottom < 40, 'logout button is pinned to the bottom of the sidebar');

  logoutButton.click();
  await until(() => !!document.querySelector('.logout-dialog'), 'logout confirmation did not open');
  check(!!document.querySelector('#logout-dialog-export') && !!document.querySelector('#logout-dialog-cancel')
    && document.querySelector('#logout-dialog-confirm')?.classList.contains('btn-danger'), 'logout dialog offers export, cancel and a red confirm');
  document.querySelector('#logout-dialog-export').click();
  await until(() => !!document.querySelector('#identity-export-password'), 'export-first did not open the identity export dialog');
  const exportStep = document.querySelector('#identity-export-password').closest('[data-modal-step]');
  const logoutBackdrop = document.querySelector('.logout-dialog').closest('.modal-backdrop');
  check(exportStep && !logoutBackdrop.style.zIndex && [...document.querySelectorAll('.modal-backdrop:not([data-ui-closing])')].at(-1) === logoutBackdrop
    && document.querySelectorAll('.modal-backdrop:not([data-ui-closing])').length === 2,
  'identity export opens as a step of the logout confirmation, which stays over the settings');
  exportStep.querySelector('[data-action="cancel"]').click();
  await until(() => !document.querySelector('#identity-export-password'), 'identity export dialog did not close');
  document.querySelector('#logout-dialog-cancel').click();
  await until(() => !document.querySelector('.logout-dialog'), 'cancel did not close the logout dialog');
  equal(logoutCalls.length, 0, 'cancel never logs out');
  equal(sessions.getAll().map(session => session.key ?? session.id), sessionKeysBeforeLogout, 'cancel keeps the server sessions');

  logoutButton.click();
  await until(() => !!document.querySelector('.logout-dialog'), 'logout confirmation did not reopen');
  document.querySelector('#logout-dialog-confirm').click();
  const logoutToast = () => document.querySelector('.chat-copy-toast--danger:not([data-ui-closing])');
  await until(() => logoutToast(), 'logout failure was not shown');
  const logoutFailure = logoutToast();
  check(logoutFailure.getAttribute('role') === 'alert' && logoutFailure.textContent.includes('disk busy')
    && !document.querySelector('#logout-dialog-confirm').disabled && !!document.querySelector('.logout-dialog'),
  'a failed logout explains the error in the alert toast and allows retrying');
  logoutResult = { success: true };
  document.querySelector('#logout-dialog-confirm').click();
  await until(() => logoutCalls.length === 2, 'retrying logout did not call the main process');
  equal(logoutCalls, [0, 0], 'every server session is closed before the main process deletes the identity');
  check(document.querySelector('#logout-dialog-confirm').disabled, 'the dialog stays locked while Monky relaunches');
  for (const key of ['monky_saved_servers', 'monky_created_servers', 'monky_nickname', 'monky_avatar', 'monky_rail_layout',
    'monky.categories.collapsed.server-5101']) {
    check(localStorage.getItem(key) === null, `logout removes ${key}`);
  }
  equal(connection.savedServers.length, 0, 'logout forgets the saved servers and their passwords');
  equal(connection.createdServers.length, 0, 'logout forgets the created servers list');
  const storedSettings = JSON.parse(localStorage.getItem('monky_settings'));
  check(storedSettings.onboardingCompleted === false && storedSettings.autoEntryServerKeys.length === 0,
    'logout resets the guide and per-server auto-entry');
  check(storedSettings.selectedMicrophoneId === 'fixture-mic' && localStorage.getItem('monky_language') === 'pt-BR',
    'logout keeps device preferences such as audio and language');
  document.querySelector('.logout-dialog').closest('.modal-backdrop').remove();
  settingsModal.close();
  return checks;
}

/** A brand-new profile lands on Home with the guide open; startup connections wait for it. */
async function setupFirstLaunchGuideSmoke() {
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  const tick = () => new Promise(resolve => setTimeout(resolve, 25));
  const until = async (condition, message) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (condition()) return;
      await tick();
    }
    throw new Error(message);
  };
  const sockets = [];
  const startedHosts = [];
  const externalLinks = [];
  const unsubscribe = () => () => {};
  window.api = {
    getIdentityStatus: async () => ({ state: 'ready' }),
    getIdentity: async () => ({ clientId: 'fixture-client', publicKey: 'fixture-public-key' }),
    signChallenge: async nonce => ({ signature: `fixture-signature:${nonce}` }),
    getClientLogConfig: async () => ({ enabled: false }),
    writeClientLog: async () => {},
    onAppBeforeQuit: unsubscribe,
    onTrayToggleMute: unsubscribe,
    onTrayToggleDeafen: unsubscribe,
    onTrayLeaveCall: unsubscribe,
    updateTrayVoiceStatus: async () => {},
    setWindowInServer: async () => {},
    stopLanDiscovery: async () => {},
    startLanDiscovery: async () => {},
    onLanDiscoveryFound: unsubscribe,
    onLanDiscoveryLost: unsubscribe,
    hostServerStatus: async () => ({ servers: [] }),
    hostServerStart: async options => { startedHosts.push(options); return { success: true }; },
    hostServerStop: async () => ({ success: true }),
    hostServerDeleteData: async () => ({ success: true }),
    onHostServerStatusChanged: unsubscribe,
    setLanguage: async () => {},
    setMinimizeToTray: async () => {},
    signalRendererReady: () => {},
    maximize: async () => {},
    getAppVersion: async () => '0.0.0-fixture',
    openExternal: async url => { externalLinks.push(url); },
  };
  localStorage.clear();
  localStorage.setItem('monky_saved_servers', JSON.stringify([{
    host: 'first.test', port: 5101, name: 'First', serverId: 'server-5101', lastConnected: 1, password: '',
  }]));
  localStorage.setItem('monky_nickname', 'Fixture');
  localStorage.setItem('monky_settings', JSON.stringify({ autoConnectServers: true, autoEntryServerKeys: [] }));
  window.fetch = async () => new Response(JSON.stringify({ name: 'Preview', userCount: 1, voiceUserCount: 0, users: [], voiceUsers: [] }), { status: 200 });
  window.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    constructor(url) { if (new URL(url).hostname === 'first.test') sockets.push(url); }
    send() {}
    close() { this.readyState = 3; }
  };
  navigator.mediaDevices.enumerateDevices = async () => [];

  const [{ HomeTestApp }, { settingsStore: settings }] = await Promise.all([
    import('/main.ts'), import('/stores/settingsStore.ts'),
  ]);
  new HomeTestApp();
  await until(() => !!document.querySelector('#home-view'), 'Home shell did not render');
  await until(() => !!document.querySelector('#add-server-modal .onboarding-card #onboarding-next'), 'guide did not open for a new profile');
  const guideModal = document.querySelector('#add-server-modal');
  const guideCard = guideModal.querySelector('.modal-card');
  check(settings.onboardingCompleted !== true, 'the guide is still pending while it is open');
  await new Promise(resolve => setTimeout(resolve, 150));
  check(sockets.length === 0, 'startup connections wait until the guide closes');

  document.querySelector('#onboarding-next').click();
  await until(() => !!document.querySelector('#onboarding-join'), 'guide did not advance to the join/create choice');
  document.querySelector('#onboarding-join').click();
  await until(() => !!document.querySelector('#add-server-join-form'), 'choosing join in the guide did not open the join form');
  check(document.querySelector('#add-server-modal') === guideModal && guideModal.querySelector('.modal-card') === guideCard
    && !guideModal.hasAttribute('data-ui-closing'), 'the join form continues in the guide modal instead of opening another');
  check(settings.onboardingCompleted === true, 'finishing the guide marks it as completed');
  await until(() => sockets.length === 1, 'startup connections did not resume after the guide');
  check(true, 'startup connections resume after the guide');

  document.querySelector('#add-server-join-back').click();
  await until(() => !!document.querySelector('#add-server-option-create'), 'join form did not return to the choice screen');
  document.querySelector('#add-server-option-create').click();
  await until(() => !!document.querySelector('#add-server-open-tutorials'), 'create form did not render');
  const card = document.querySelector('#add-server-modal .add-server-card');
  const name = document.querySelector('#add-server-name');
  name.value = 'Servidor digitado';
  document.querySelector('#add-server-open-tutorials').click();
  await until(() => !!document.querySelector('#onboarding-back') && !card.querySelector('[data-ui-closing]'), 'hosting tutorials did not open');
  check(document.querySelector('#add-server-modal .modal-card') === card && document.querySelectorAll('.modal-backdrop').length === 1,
    'hosting tutorials open inside the add-server card');
  check(!document.querySelector('#onboarding-welcome-title, #onboarding-next'), 'hosting tutorials skip the guide welcome');
  document.querySelector('#onboarding-back').click();
  await until(() => !document.querySelector('#onboarding-back') && !card.querySelector('[data-ui-closing]'), 'Back did not close the hosting tutorials');
  check(!!document.querySelector('#add-server-create-form') && card.classList.contains('add-server-card')
    && !document.querySelector('#add-server-modal').inert, 'Back from hosting tutorials returns to the create-server form');
  check(document.querySelector('#add-server-name') === name && name.value === 'Servidor digitado',
    'the create form keeps what was typed while the tutorials were open');

  const port = document.querySelector('#add-server-local-port');
  const advanced = document.querySelector('#add-server-advanced');
  const submit = document.querySelector('#add-server-submit-create');
  const reachLink = () => document.querySelector('.modal-backdrop:not([data-ui-closing]) [data-action="open-link"]');
  const freePort = port.value;
  port.value = '80';
  submit.click();
  await until(() => !advanced.hidden && document.activeElement === port, 'an invalid port did not open the advanced options');
  check(!reachLink() && startedHosts.length === 0, 'an invalid port under the advanced options is shown and stops the creation');
  port.value = freePort;

  submit.click();
  await until(() => !!reachLink(), 'the warning about reaching the server did not open');
  reachLink().click();
  await until(() => !!document.querySelector('#onboarding-back') && !card.querySelector('[data-ui-closing]')
    && !document.querySelector('.dialog-card'), 'the warning did not lead to the in-app tutorials');
  check(externalLinks.length === 0 && startedHosts.length === 0, 'the warning opens the tutorials inside the app, not the website');
  check([...card.querySelectorAll('button')].every(button => !button.disabled), 'the tutorials opened from the warning can be used');
  document.querySelector('#onboarding-back').click();
  await until(() => !document.querySelector('#onboarding-back') && !card.querySelector('[data-ui-closing]'), 'Back did not return from the tutorials');
  check(name.isConnected && name.value === 'Servidor digitado' && !submit.disabled, 'the form is ready to go on after the tutorials');

  submit.click();
  await until(() => !!reachLink(), 'the warning did not open again');
  document.querySelector('.dialog-card [data-action="confirm"]').click();
  await until(() => startedHosts.length === 1, 'confirming the warning did not create the server');
  const { serverName, voiceMode, initialTextChannel, initialVoiceChannel } = startedHosts[0];
  check(serverName === 'Servidor digitado' && voiceMode === 'sfu' && initialTextChannel === 'geral' && initialVoiceChannel === 'Geral',
    'the server is created in SFU mode with the default channels');
  return checks;
}

/** Home is drawn while the DM store still opens in Main; invitations and auto-entry wait for it (R-SHELL-14). */
async function setupDirectMessagesAfterHomeSmoke() {
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  const tick = () => new Promise(resolve => setTimeout(resolve, 25));
  const until = async (condition, message) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (condition()) return;
      await tick();
    }
    throw new Error(message);
  };
  const sockets = [];
  let painted = 0;
  let answerSnapshot = null;
  const peer = 'a'.repeat(64);
  const ok = value => Promise.resolve({ ok: true, value });
  const dmHandlers = {
    snapshot: () => new Promise(resolve => { answerSnapshot = resolve; }),
    pendingPeers: () => ok([]),
    onEvent: () => () => {},
  };
  const unsubscribe = () => () => {};
  window.api = {
    getIdentityStatus: async () => ({ state: 'ready' }),
    getIdentity: async () => ({ clientId: 'fixture-client', publicKey: 'fixture-public-key' }),
    signChallenge: async nonce => ({ signature: `fixture-signature:${nonce}` }),
    getClientLogConfig: async () => ({ enabled: false }),
    writeClientLog: async () => {},
    onAppBeforeQuit: unsubscribe,
    onTrayToggleMute: unsubscribe,
    onTrayToggleDeafen: unsubscribe,
    onTrayLeaveCall: unsubscribe,
    updateTrayVoiceStatus: async () => {},
    setWindowInServer: async () => {},
    stopLanDiscovery: async () => {},
    startLanDiscovery: async () => {},
    onLanDiscoveryFound: unsubscribe,
    onLanDiscoveryLost: unsubscribe,
    hostServerStatus: async () => ({ servers: [] }),
    onHostServerStatusChanged: unsubscribe,
    setLanguage: async () => {},
    setMinimizeToTray: async () => {},
    signalRendererReady: () => { painted++; },
    maximize: async () => {},
    getAppVersion: async () => '0.0.0-fixture',
    openExternal: async () => {},
    dm: new Proxy({}, { get: (_target, name) => dmHandlers[name] ?? (() => ok({})) }),
  };
  localStorage.clear();
  localStorage.setItem('monky_saved_servers', JSON.stringify([{
    host: 'first.test', port: 5101, name: 'First', serverId: 'server-5101', lastConnected: 1, password: '',
  }]));
  localStorage.setItem('monky_nickname', 'Fixture');
  localStorage.setItem('monky_settings', JSON.stringify({ onboardingCompleted: true, autoConnectServers: true, autoEntryServerKeys: [] }));
  window.fetch = async () => new Response(JSON.stringify({ name: 'Preview', userCount: 1, voiceUserCount: 0, users: [], voiceUsers: [] }), { status: 200 });
  window.WebSocket = class {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    constructor(url) { if (new URL(url).hostname === 'first.test') sockets.push(url); }
    send() {}
    close() { this.readyState = 3; }
  };
  navigator.mediaDevices.enumerateDevices = async () => [];

  const { HomeTestApp } = await import('/main.ts');
  new HomeTestApp();
  await until(() => !!document.querySelector('#home-view'), 'Home was not drawn while direct messages were opening');
  check(!!document.querySelector('#home-dm-list .loading-skeleton[role="status"]') && !document.querySelector('#home-dm-list .home-dm-empty'),
    'the DM list shows placeholders, not "no conversations", while the store opens');
  await until(() => painted === 1, 'the painted Home was not reported while direct messages were opening');
  check(typeof answerSnapshot === 'function', 'the DM snapshot is being loaded');
  await new Promise(resolve => setTimeout(resolve, 150));
  check(sockets.length === 0, 'auto-entry waits until the DM transport listens');

  answerSnapshot({ ok: true, value: {
    me: { publicKey: 'f'.repeat(64) },
    peers: [{ publicKey: peer, nickname: 'Friend', avatar: null, relation: 'friend', blocked: false, friendSince: 1, requestedAt: null, maxFileBytes: 1024 }],
    conversations: [{ peer, lastMessageAt: 2, lastMessagePreview: 'Oi', lastMessageAuthor: peer, unread: 1, hidden: false, readOnly: false }],
    settings: { maxFileBytes: 1024 },
  } });
  await until(() => !!document.querySelector(`#home-dm-list .home-dm-item[data-dm-id="${peer}"]`)
    && !document.querySelector('#home-dm-list .loading-skeleton'), 'the conversations did not replace the placeholders');
  await until(() => sockets.length === 1, 'auto-entry did not start once direct messages were up');
  check(painted === 1, 'Home is reported painted once');

  // Where a friend is (servers in common) shows under their name, follows them, and opens that server.
  const [{ dmStore }, { setLanguage }] = await Promise.all([import('/stores/dmStore.ts'), import('/i18n/index.ts')]);
  setLanguage('en');
  let places = [];
  dmStore.isOnline = () => true;
  dmStore.placesOf = () => places;
  const move = next => { places = next; dmStore.bus.emit('presence'); };
  const friendRow = () => document.querySelector(`.friends-row[data-friend-id="${peer}"]`);
  const whereabouts = () => friendRow()?.querySelector('.friends-row-main span')?.textContent;
  const openMenu = () => document.querySelector('.floating-context-menu:not([data-ui-closing])');
  move([]);
  await until(friendRow, 'the online friend is not listed');
  check(whereabouts() === 'Online', 'a friend on no common server is just online');
  move([{ sessionKey: 'a', serverName: '<b>Casa</b>', voice: { channelId: 'room', name: 'Geral' } }]);
  check(whereabouts() === 'In voice in Geral · <b>Casa</b>' && !friendRow().querySelector('.friends-row-main b'),
    `the room and the server show as text: ${whereabouts()}`);
  const kept = friendRow();
  dmStore.bus.emit('presence');
  check(friendRow() === kept, 'an update that changes nothing leaves the row alone');
  const more = friendRow().querySelector('[data-friend-action="menu"]');
  more.focus();
  more.click();
  await until(openMenu, 'the friend menu did not open');
  check(openMenu().textContent.includes('Go to <b>Casa</b>'), 'the friend menu opens the server they are on');
  move([{ sessionKey: 'a', serverName: 'Casa', voice: null }]);
  check(!openMenu() && whereabouts() === 'On the Casa server', 'the menu closes when its row is redrawn');
  check(document.activeElement === friendRow().querySelector('[data-friend-action="menu"]'), 'focus goes back to the same friend');
  return checks;
}
