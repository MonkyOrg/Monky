const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const clientRoot = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const { test } = require('node:test');
  const assert = require('node:assert/strict');
  test('server settings apply immediately and guard every dismissal across tabs and sessions', { timeout: 120000 }, async () => {
    const profile = path.join(clientRoot, 'dist-test', `server-settings-profile-${process.pid}`);
    fs.mkdirSync(profile, { recursive: true });
    const env = { ...process.env, MONKY_SERVER_SETTINGS_PROFILE: profile };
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
  app.setPath('userData', process.env.MONKY_SERVER_SETTINGS_PROFILE);
  app.on('window-all-closed', () => {});
  let vite;
  let browser;
  let timeout;
  const finish = async (code) => {
    clearTimeout(timeout);
    if (browser && !browser.isDestroyed()) browser.destroy();
    if (vite) await vite.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    const { createServer } = await import('vite');
    const fonts = ['material-symbols/outlined.css', '@fontsource/inter/400.css', '@fontsource/inter/600.css']
      .map(id => `<link rel="stylesheet" href="/@fs/${require.resolve(id).replaceAll('\\', '/')}">`).join('');
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'), logLevel: 'error',
      cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
      plugins: [{
        name: 'server-settings-regression-fixture',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url === '/avatars/cover.png') {
              response.setHeader('Content-Type', 'image/svg+xml');
              response.end('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="400"><rect width="1000" height="400" fill="#363586"/><circle cx="700" cy="180" r="170" fill="#6965d9"/></svg>');
              return;
            }
            if (request.url !== '/__server_settings_regression__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end(`<!doctype html><html><head><link rel="stylesheet" href="/styles/theme.css">${fonts}</head><body></body></html>`);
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
    if (!address || typeof address === 'string') throw new Error('Missing Vite address');
    browser = new BrowserWindow({
      show: false, width: 1100, height: 850,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true },
    });
    browser.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    timeout = setTimeout(() => { console.error('Server settings DOM regression timed out'); void finish(1); }, 90000);
    for (const language of ['pt-BR', 'en']) {
      await browser.loadURL(`http://127.0.0.1:${address.port}/__server_settings_regression__`);
      await browser.webContents.executeJavaScript('localStorage.clear(); sessionStorage.clear();', true);
      const sharedModule = '/@fs/' + path.resolve(clientRoot, '..', '..', 'packages', 'shared', 'src', 'index.ts').replace(/\\/g, '/');
      await browser.webContents.executeJavaScript(
        `window.settingsRegression = (${runRegression.toString()})(${JSON.stringify(language)}, ${JSON.stringify(sharedModule)}); void 0`, true);
      for (;;) {
        const step = await browser.webContents.executeJavaScript('window.settingsRegression.next().catch(error => ({ failure: error.stack || String(error) }))', true);
        if (step.failure) throw new Error(step.failure);
        if (step.done) { console.log(`Server settings DOM (${language}): ${step.value} checks passed`); break; }
        const roleClicks = {
          'role-menu-open': '[data-role-menu="editors"]',
          'role-editor-open': '.floating-context-menu:not([data-ui-closing]) [role="menuitem"]:first-child',
          'role-member-picker-open': '#btn-role-add-members',
          'role-create-open': '#btn-role-create-new',
        };
        if (roleClicks[step.value]) {
          const point = await browser.webContents.executeJavaScript(`(() => {
            const element = document.querySelector(${JSON.stringify(roleClicks[step.value])});
            const box = element.getBoundingClientRect();
            const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
            const hit = document.elementFromPoint(point.x, point.y);
            if (hit !== element && !element.contains(hit)) throw new Error('Role control is not clickable: ' + JSON.stringify({ point, hit: hit?.outerHTML, width: innerWidth }));
            return point;
          })()`);
          browser.webContents.sendInputEvent({ type: 'mouseMove', ...point });
          browser.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...point });
          browser.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...point });
        } else if (step.value === 'role-member-picker-escape') {
          browser.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
          browser.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        } else if (step.value === 'role-member-picker-scroll') {
          const point = await browser.webContents.executeJavaScript(`(() => {
            const box = document.querySelector('[data-role-member-picker] .role-dialog-body').getBoundingClientRect();
            return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
          })()`);
          browser.webContents.sendInputEvent({ type: 'mouseMove', ...point });
          browser.webContents.sendInputEvent({ type: 'mouseWheel', ...point, deltaX: 0, deltaY: -420 });
        } else if (step.value === 'viewport-narrow') {
          browser.setSize(360, 680);
        } else if (step.value === 'viewport-normal') {
          browser.setSize(1100, 850);
        }
        if (step.value === 'viewport-normal' || step.value === 'viewport-narrow') {
          const width = step.value === 'viewport-normal' ? 1100 : 360;
          await browser.webContents.executeJavaScript(`new Promise((resolve, reject) => {
            let frames = 0;
            const wait = () => {
              if (innerWidth === ${width}) return requestAnimationFrame(() => requestAnimationFrame(resolve));
              if (++frames > 120) return reject(new Error('Settings viewport did not resize'));
              requestAnimationFrame(wait);
            };
            wait();
          })`);
        }
        await browser.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        if (process.env.MONKY_COMMUNITY_SCREENSHOTS && !['viewport-normal', 'viewport-narrow'].includes(step.value)) {
          await browser.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
          fs.writeFileSync(path.join(process.env.MONKY_COMMUNITY_SCREENSHOTS, `727-${language}-${step.value}.png`),
            (await browser.webContents.capturePage()).toPNG());
        }
      }
    }
    await finish(0);
  }).catch(async (error) => { console.error(error); await finish(1); });
}

async function* runRegression(language, sharedModule) {
  const { setLanguage, t } = await import('/i18n/index.ts');
  setLanguage(language);
  const [{ ServerSettingsModal }, stores, network, { appEvents }] = await Promise.all([
    import('/views/ServerSettingsModal.ts'), import('/stores/serverStore.ts'),
    import('/core/NetworkClient.ts'), import('/core/EventBus.ts'),
  ]);
  const { Permission, PROTOCOL_VERSION } = await import(sharedModule);
  const { createCommunityFeed } = await import('/core/CommunityFeed.ts');
  const { sessionManager } = await import('/core/SessionManager.ts');
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  const copiedVersions = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async value => { copiedVersions.push(value); } },
  });
  const listenerCount = () => [...appEvents.listeners.values()].reduce((total, listeners) => total + listeners.size, 0);
  const initialListeners = listenerCount();
  const flush = async () => {
    for (let index = 0; index < 20; index++) await Promise.resolve();
    await Promise.allSettled(document.getAnimations().filter(animation =>
      animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished));
  };
  const settle = async (predicate, message) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(message);
  };
  const member = (id) => ({ id, clientId: `${id}-key`, sessionId: `${id}-session`, nickname: id, status: 'ONLINE', joinedAt: 1 });
  const store = new stores.ServerStore();
  const role = { id: 'editors', serverId: 'server-a', name: 'Editors', color: '#5865f2', position: 1, permissions: 16, deny: 0, isDefault: false, createdAt: 1 };
  const botInfo = (overrides = {}) => ({
    id: 'bot-a',
    name: 'Helper',
    createdAt: 1,
    createdByUserId: 'admin',
    avatarUrl: null,
    online: false,
    bound: true,
    profilePending: false,
    ...overrides,
  });
  const botSettingsSnapshot = (botId) => {
    const bot = bots.find((entry) => entry.id === botId);
    if (!bot) throw new Error(`Unknown bot snapshot: ${botId}`);
    return {
      bot: {
        botId,
        name: bot.name,
        avatarUrl: bot.profilePending ? null : bot.avatarUrl,
        online: bot.online,
        capabilities: { downloadsSound: false },
        schemaRevision: 1,
        revision: 1,
        hasServerSettings: false,
        hasUserSettings: false,
        canConfigure: true,
      },
      definition: {},
    };
  };
  store.setServerDetails({
    id: 'server-a', name: 'Server A', serverVersion: '44.7.9-beta', createdAt: 1, maxUsers: 0, hasPassword: false,
    iconUrl: 'data:image/png;base64,AA==', voiceMode: 'p2p', turnEnabled: false,
    turnAvailability: { supported: false, reason: 'not-installed', autoInstallable: true },
    allowSoundboard: true, recentSoundCacheEnabled: true, recentSoundCacheLimit: 20, dmRelayEnabled: true,
    allowEveryoneMention: true, allowMessageEdit: true, showRoleBadgesToEveryone: true,
    messageDeleteUndoSeconds: 60, protocol: { version: 36, minimumVersion: 35, features: ['message-delete-undo', 'recent-sounds', 'dm-relay', 'role-deny', 'role-grants', 'afk-channel'] },
    afkChannelId: null, afkTimeoutSeconds: 900,
    channels: [], members: [member('admin'), member('bob')],
    knownMembers: [member('admin'), member('bob'), { ...member('carol'), status: 'DISCONNECTED' }, { ...member('helper'), isBot: true }],
    voiceStates: {}, roles: [role], userRoles: [], ownerId: 'admin', myPermissions: 0xFFFFFFFF,
    attachmentStorage: { usedBytes: 0, maxFileBytes: 25 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024 },
  }, member('admin'));
  const client = new network.NetworkClient();
  client.sessionKey = 'server-a';
  client.getStatus = () => 'CONNECTED';
  client.getCurrentServerUrl = () => 'wss://server-a.example/';
  client.getHttpBaseUrl = () => window.location.origin;
  const requests = [];
  const communitySnapshot = { settings: { eventsEnabled: true, bannerUrl: null }, events: [], liveActions: [] };
  let bots = [botInfo()];
  client.sendRequest = (type, payload) => {
    if (type === 'COMMUNITY_GET') return Promise.resolve(structuredClone(communitySnapshot));
    if (type === 'BOT_LIST') return Promise.resolve({ bots: structuredClone(bots) });
    if (type === 'BOT_SETTINGS_GET') return Promise.resolve(botSettingsSnapshot(payload.botId));
    return new Promise((resolve, reject) => { requests.push({ type, payload: structuredClone(payload), resolve, reject, done: false }); });
  };
  const pendingRequest = (type) => {
    const request = requests.find((entry) => !entry.done && entry.type === type);
    if (!request) throw new Error(`No pending ${type}: ${JSON.stringify(requests.map((entry) => [entry.type, entry.done]))}`);
    return request;
  };
  const acknowledge = (type) => {
    const request = pendingRequest(type);
    request.done = true;
    const payload = request.payload;
    let result = {};
    if (type === 'IDENTITY_BANS_GET') result = { bans: [] };
    if (type === 'SERVER_UPDATE_SETTINGS') {
      const s = store.serverDetails;
      for (const key of ['name', 'maxUsers', 'allowSoundboard', 'recentSoundCacheEnabled', 'recentSoundCacheLimit', 'dmRelayEnabled', 'allowEveryoneMention', 'allowMessageEdit', 'showRoleBadgesToEveryone', 'turnEnabled', 'voiceMode', 'messageDeleteUndoSeconds']) {
        if (payload[key] !== undefined) s[key] = payload[key];
      }
      if (payload.allowSoundboard === false) s.recentSoundCacheEnabled = false;
      if (payload.voiceMode === 'sfu') s.turnEnabled = false;
      // The AFK channel is an ordinary voice room created, renamed and deleted by these settings.
      if (payload.afkChannelEnabled === true && !s.afkChannelId) {
        s.afkChannelId = 'afk';
        s.channels = [...s.channels, { id: 'afk', serverId: s.id, name: payload.afkChannelName, type: 'VOICE', position: 0,
          createdAt: 1, isPrivate: false, allowedRoleIds: [], botCommandsEnabled: true, maxParticipants: 0 }];
      } else if (payload.afkChannelEnabled === false) {
        s.channels = s.channels.filter((channel) => channel.id !== s.afkChannelId);
        s.afkChannelId = null;
      } else if (payload.afkChannelName !== undefined) {
        s.channels = s.channels.map((channel) => channel.id === s.afkChannelId ? { ...channel, name: payload.afkChannelName } : channel);
      }
      if (payload.afkTimeoutSeconds !== undefined) s.afkTimeoutSeconds = payload.afkTimeoutSeconds;
      if (payload.turnEnabled) s.turnAvailability = { supported: true };
      if ('password' in payload) s.hasPassword = Boolean(payload.password);
      if ('iconBase64' in payload) s.iconUrl = payload.iconBase64;
      if (payload.maxAttachmentFileBytes !== undefined) s.attachmentStorage.maxFileBytes = payload.maxAttachmentFileBytes;
      if (payload.maxAttachmentStorageBytes !== undefined) s.attachmentStorage.maxTotalBytes = payload.maxAttachmentStorageBytes;
      result = { ...s };
      appEvents.emit('server.updated');
    } else if (type === 'COMMUNITY_UPDATE_SETTINGS') {
      if (payload.eventsEnabled !== undefined) communitySnapshot.settings.eventsEnabled = payload.eventsEnabled;
      if ('bannerBase64' in payload) communitySnapshot.settings.bannerUrl = payload.bannerBase64;
      void community.load();
    } else if (type === 'MEMBER_KICK' || type === 'IDENTITY_BAN') {
      store.removeMemberCompletely(payload.targetUserId);
    } else if (type === 'ROLE_UPDATE') {
      const { roleId, ...patch } = payload;
      store.updateRoles(store.roles.map((entry) => entry.id === roleId ? { ...entry, ...patch } : entry), store.userRoles,
        roleId === '@everyone' ? patch.permissions : undefined);
    } else if (type === 'ROLE_ASSIGN' || type === 'ROLE_UNASSIGN') {
      const roleIds = store.getUserRoleIds(payload.userId).filter((id) => id !== payload.roleId);
      if (type === 'ROLE_ASSIGN') roleIds.push(payload.roleId);
      const next = [...store.userRoles.filter((entry) => entry.userId !== payload.userId), { userId: payload.userId, roleIds }];
      store.updateRoles(store.roles, next);
    } else if (type === 'ROLE_CREATE') {
      store.updateRoles([...store.roles, { ...role, ...payload, id: 'created-role' }], store.userRoles);
    } else if (type === 'ROLE_DELETE') {
      store.updateRoles(store.roles.filter((entry) => entry.id !== payload.roleId), store.userRoles);
    } else if (type === 'BOT_REVOKE') bots = bots.filter((entry) => entry.id !== payload.botId);
    else if (type === 'BOT_CREATE') {
      const bot = botInfo({ id: 'created-bot', name: 'Bot', online: false, bound: false, profilePending: true });
      bots.push(bot);
      result = { bot, token: 'non-secret-test-token' };
    } else if (type === 'BOT_INSTALL_PREVIEW') {
      result = {
        previewId: 'bot-review-preview', expiresAt: Date.now() + 60000,
        manifest: { name: 'Manifest helper', requestedCapabilities: ['commands', 'publish_voice', 'local_execution'],
          registrationUrl: 'https://example.invalid/register' },
      };
    }
    request.resolve(result);
    return payload;
  };
  const reject = (type, message) => {
    const request = pendingRequest(type);
    request.done = true;
    request.reject(new Error(message));
  };
  stores.setActiveServerStore(store);
  network.setActiveNetworkClient(client);
  const community = createCommunityFeed(client, store);
  await community.load();
  const { connectionStore } = await import('/stores/connectionStore.ts');
  const originalGetActive = sessionManager.getActive;
  // A hosted server of this device, so the saved and created entries carry the password (#881).
  connectionStore.saveCreatedServer({ id: 'password-test-hosted', name: 'Server A', port: 47123, voiceChannel: 'Voz',
    textChannel: 'geral', createdAt: 1, lastStarted: 1 });
  const activeSession = { community, client, host: '127.0.0.1', port: 47123 };
  const storedPasswords = () => ({
    saved: connectionStore.findSavedServer(activeSession)?.password,
    created: connectionStore.createdServers.find((server) => server.id === 'password-test-hosted')?.password,
    persisted: JSON.parse(localStorage.getItem('monky_saved_servers') || '[]')
      .find((server) => server.host === '127.0.0.1' && server.port === 47123)?.password,
  });
  sessionManager.getActive = () => activeSession;
  const modal = new ServerSettingsModal();
  const field = (id) => [...document.querySelectorAll(id)].find(element => !element.closest('[data-ui-closing]'));
  const change = (id, value) => {
    const input = field(id);
    if (!input) throw new Error(`Missing ${id}`);
    if (typeof value === 'boolean') input.checked = value;
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const tab = (name) => field(`[data-tab="${name}"]`).click();
  const openRoleEditor = (roleId) => {
    field(`[data-role-menu="${roleId}"]`).click();
    field('.floating-context-menu [role="menuitem"]').click();
  };
  const locked = () => field('#btn-done')?.disabled === true;
  // Refused edits are explained in the shared alert toast (#490), never in a banner of the modal.
  const failure = () => field('.chat-copy-toast--danger');
  const failed = (text) => failure()?.getAttribute('role') === 'alert' && failure().textContent.includes(text)
    && !field('#server-settings-banner') && !field('.role-dialog-errors');
  const clearToasts = () => document.querySelectorAll('.chat-copy-toast').forEach(toast => toast.remove());
  const mainBackdrop = () => field('.server-settings-modal-card')?.closest('.modal-backdrop');
  modal.open();
  await flush();
  check(!field('[data-tab="community"]') && !field('#tab-panel-community'), 'Events and banner have no standalone settings category');
  const general = field('#tab-panel-general');
  const profile = field('[data-settings-section="server-profile"]');
  check(profile.contains(field('#community-server-banner')) && profile.contains(field('#server-icon-wrapper')),
    'Banner belongs to the same General profile card as the server name and photo');
  check(general.contains(field('#community-events-enabled'))
    && field('#community-events-enabled').closest('[data-settings-section="server-events"]').textContent.includes(t('community.enabled')),
  'The master Events and Live Actions switch is in General with localized copy');
  const bannerItems = () => [...document.querySelectorAll('.floating-context-menu:not([data-ui-closing]) button')];
  const openBannerMenu = async () => { field('#community-banner-menu').click(); await flush(); return bannerItems(); };
  const closeBannerMenu = async () => { field('#community-banner-menu').click(); await flush(); };
  const emptyBannerMenu = await openBannerMenu();
  check(emptyBannerMenu.map(item => item.disabled).join() === 'true,false,true'
    && emptyBannerMenu[1].textContent.includes(t('community.bannerChoose')) && emptyBannerMenu[0].textContent.includes(t('community.bannerEmpty')),
  'Without a banner its menu keeps every option and says why viewing and removing are off');
  await closeBannerMenu();
  check(!bannerItems().length && field('.server-cover-empty').getBoundingClientRect().height > 0, 'The pencil closes its own menu and the cover says there is no banner');
  const switchEdge = (selector) => field(selector).closest('.toggle-switch').getBoundingClientRect().right;
  for (const selector of ['#community-events-enabled', '#toggle-message-limit', '#checkbox-limit-members']) {
    const edge = switchEdge(selector);
    check(Math.abs(edge - switchEdge('#checkbox-limit-members')) < 1, `${selector} lines up with the other switches: ${edge}`);
  }
  const limitTitle = getComputedStyle(field('#message-limit-label')), otherTitle = getComputedStyle(field('#member-limit-label'));
  check(limitTitle.fontSize === otherTitle.fontSize && limitTitle.textTransform === otherTitle.textTransform
    && field('#message-limit-label').getBoundingClientRect().left === field('#member-limit-label').getBoundingClientRect().left,
  'The two limits read as the same kind of option');
  check(field('#toggle-message-limit').disabled && field('#message-limit-desc').textContent === t('chat.featureUpdateRequired'),
    'A server that cannot limit messages keeps the option in sight and says why it is off');
  yield 'settings-general';
  change('#community-events-enabled', false);
  await flush();
  check(locked() && pendingRequest('COMMUNITY_UPDATE_SETTINGS').payload.eventsEnabled === false, 'General event switch applies immediately with the normal dismissal guard');
  acknowledge('COMMUNITY_UPDATE_SETTINGS');
  await flush();
  check(!locked() && !field('#community-events-enabled').checked, 'Event acknowledgement refreshes the persisted switch');
  change('#community-events-enabled', true);
  await flush();
  reject('COMMUNITY_UPDATE_SETTINGS', 'Events update failed');
  await flush();
  check(!field('#community-events-enabled').checked && failed('Events update failed'),
    'Rejected event changes restore persisted state and display the failure');
  store.myPermissions = Permission.MANAGE_EVENTS;
  appEvents.emit('server.updated');
  check(field('#community-events-enabled').matches(':disabled') && field('#input-server-name').matches(':disabled') &&
    (await openBannerMenu())[1].disabled && bannerItems()[1].textContent.includes(t('serverSettings.manageOnly')), 'Event managers cannot change the server-wide master switch');
  await closeBannerMenu();
  store.myPermissions = Permission.MANAGE_SERVER;
  appEvents.emit('server.updated');
  check(!field('#community-events-enabled').matches(':disabled') && !field('#input-server-name').matches(':disabled') &&
    !(await openBannerMenu())[1].disabled, 'Server managers can change the master switch and server profile');
  await closeBannerMenu();
  store.myPermissions = 0xFFFFFFFF;
  appEvents.emit('server.updated');
  change('#community-events-enabled', true);
  await flush();
  acknowledge('COMMUNITY_UPDATE_SETTINGS');
  await flush();
  communitySnapshot.settings.bannerUrl = '/avatars/cover.png';
  await community.load();
  await settle(() => field('#community-server-banner').complete && field('#community-server-banner').naturalWidth > 0,
    'The server banner preview did not finish loading');
  const cover = field('#community-server-banner').getBoundingClientRect();
  const card = profile.getBoundingClientRect();
  const picture = field('#server-icon-wrapper').getBoundingClientRect();
  check(cover.height > 0 && cover.height <= 140 && cover.left >= card.left && cover.right <= card.right && cover.top >= card.top,
    'The banner is a low cover inside the name and photo card, and updates without rebuilding the form');
  check(picture.top < cover.bottom && picture.bottom > cover.bottom && picture.bottom <= card.bottom
    && document.elementFromPoint(picture.left + picture.width / 2, picture.top + 8)?.closest('#server-icon-wrapper'),
  'The server picture stands on the edge of the cover, over it');
  field('#community-server-banner').click();
  await flush();
  check(!field('.attachment-lightbox') && !bannerItems().length && getComputedStyle(field('#community-server-banner')).cursor === 'auto',
    'Clicking the cover itself does nothing: only its button acts');
  yield 'settings-banner';
  check((await openBannerMenu()).every(item => !item.disabled) && bannerItems()[1].textContent.includes(t('community.bannerChange')),
    'With a banner its menu offers viewing, changing and removing it');
  yield 'settings-banner-menu';
  bannerItems()[0].click();
  await flush();
  check(field('.attachment-lightbox .lightbox-media--image')?.src, 'The banner opens large from its menu');
  field('.attachment-lightbox .lightbox-close').click();
  await settle(() => !field('.attachment-lightbox'), 'The large banner did not close');
  (await openBannerMenu())[2].click();
  await flush();
  check(locked() && pendingRequest('COMMUNITY_UPDATE_SETTINGS').payload.bannerBase64 === null, 'Removing the profile banner preserves immediate persistence');
  acknowledge('COMMUNITY_UPDATE_SETTINGS');
  await flush();
  check(field('#community-server-banner').hidden && (await openBannerMenu())[2].disabled,
    'Removing the banner clears its preview and disables a second removal');
  await closeBannerMenu();
  tab('members');
  const memberIds = () => [...document.querySelectorAll('#tab-panel-members .member-actions-trigger')].map(button => button.dataset.userId);
  const memberRow = id => field(`#tab-panel-members .member-actions-trigger[data-user-id="${id}"]`)?.closest('[data-member-id]');
  const memberMenu = () => field('.floating-context-menu:not([data-ui-closing])');
  const memberMenuItem = label => [...memberMenu().querySelectorAll('button')].find(button => button.textContent.includes(label));
  const openMemberMenu = id => field(`.member-actions-trigger[data-user-id="${id}"]`).click();
  const chooseMemberRole = (id, label) => {
    openMemberMenu(id);
    memberMenuItem(t('userMenu.rolesSubmenu')).click();
    const submenu = field('.floating-context-submenu:not([data-ui-closing])');
    [...submenu.querySelectorAll('button')].find(button => button.textContent.includes(label)).click();
  };
  check(memberIds().join() === 'admin,bob,carol', 'Members settings list every human member once, including persisted offline members, in alphabetical order');
  check(memberRow('carol').querySelector('.member-badge-offline')?.textContent === t('roles.offlineBadge'),
    'Offline members use the existing localized badge');
  check(!memberRow('bob').querySelector('.member-badge-offline'), 'Online members are not labelled offline');
  openMemberMenu('admin');
  check(memberMenuItem(t('userMenu.kickMember')).disabled, 'The owner remains protected');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check(document.activeElement === field('.member-actions-trigger[data-user-id="admin"]'),
    'Escape restores focus to the member action button');
  chooseMemberRole('carol', 'Editors');
  await flush();
  check(pendingRequest('ROLE_ASSIGN').payload.userId === 'carol', 'Offline members can be assigned roles from their action menu');
  acknowledge('ROLE_ASSIGN');
  await flush();
  check(memberRow('carol').querySelector('.member-role-tag')?.textContent === 'Editors', 'Offline role changes refresh without reopening settings');
  chooseMemberRole('carol', 'Editors');
  await flush();
  acknowledge('ROLE_UNASSIGN');
  await flush();
  check(!memberRow('carol').querySelector('.member-role-tag'), 'Offline role removal refreshes the member row');
  store.addMember({ ...member('carol'), nickname: 'Carol connected' });
  await flush();
  check(memberIds().length === 3 && memberRow('carol').textContent.includes('Carol connected')
    && !memberRow('carol').querySelector('.member-badge-offline'), 'Reconnecting updates the member without duplicating the persisted entry');
  store.removeMember('carol');
  await flush();
  check(memberIds().length === 3 && memberRow('carol').querySelector('.member-badge-offline'),
    'Disconnecting keeps the member listed and changes its presence even if the cached summary was online');
  store.addMember({ ...member('carol'), invisible: true });
  await flush();
  check(memberRow('carol').querySelector('.member-badge-offline'), 'Invisible presence remains masked as offline in settings');
  store.removeMember('carol');
  await flush();
  const kicksBeforeConfirmation = requests.filter(request => request.type === 'MEMBER_KICK').length;
  openMemberMenu('carol');
  memberMenuItem(t('userMenu.kickMember')).click();
  await flush();
  let kickDialog = field('.dialog-card:not([data-ui-closing])');
  check(kickDialog && kickDialog.textContent.includes(t('roles.confirmKickMember', { name: 'carol' }))
    && document.activeElement === kickDialog.querySelector('[data-action="cancel"]')
    && requests.filter(request => request.type === 'MEMBER_KICK').length === kicksBeforeConfirmation,
    'Removing membership explains the consequences, focuses Cancel and sends nothing before consent');
  kickDialog.querySelector('[data-action="cancel"]').click();
  await flush();
  check(!locked() && memberIds().includes('carol')
    && requests.filter(request => request.type === 'MEMBER_KICK').length === kicksBeforeConfirmation,
    'Cancelling membership removal preserves the member and sends no request');
  openMemberMenu('carol');
  memberMenuItem(t('userMenu.kickMember')).click();
  await flush();
  kickDialog = field('.dialog-card:not([data-ui-closing])');
  store.myPermissions = Permission.MANAGE_ROLES;
  appEvents.emit('server.updated');
  check(!field('.dialog-card:not([data-ui-closing])'), 'Revoking removal permission immediately cancels the confirmation');
  await flush();
  check(!locked() && requests.filter(request => request.type === 'MEMBER_KICK').length === kicksBeforeConfirmation,
    'A revoked confirmation cannot send a late membership removal');
  store.myPermissions = 0xFFFFFFFF;
  appEvents.emit('server.updated');
  await flush();
  openMemberMenu('carol');
  memberMenuItem(t('userMenu.kickMember')).click();
  await flush();
  field('.dialog-card:not([data-ui-closing]) [data-action="confirm"]').click();
  await flush();
  check(pendingRequest('MEMBER_KICK').payload.targetUserId === 'carol', 'Offline membership can still be removed');
  acknowledge('MEMBER_KICK');
  await flush();
  check(memberIds().join() === 'admin,bob', 'An expelled offline member disappears immediately');
  const search = () => field('#server-members-search');
  const searchClear = () => search().closest('.search-field').querySelector('.search-field-clear');
  const shownIds = () => memberIds().filter(id => !memberRow(id).hidden);
  check(search() && !document.getElementById('members-search-input'), 'Member search lives in Server settings > Members');
  check(!document.querySelector('#tab-panel-members table, #tab-panel-roles table'),
    'Members and roles are lists of cards, never tables that scroll sideways on a phone');
  const searchBox = search().getBoundingClientRect();
  const memberListBox = field('#server-members-list').getBoundingClientRect();
  check(searchBox.left + parseFloat(getComputedStyle(search()).paddingLeft)
    >= field('#tab-panel-members .search-field-icon').getBoundingClientRect().right, 'The search text starts after its icon');
  check(Math.abs(searchBox.width - memberListBox.width) < 1 && Math.abs(searchBox.left - memberListBox.left) < 1,
    'The member search fills its row, as wide as the list it filters');
  change('#server-members-search', 'BÓB');
  check(shownIds().join() === 'bob' && !searchClear().hidden
    && field('[data-server-members-count]').textContent === t('roles.membersShown', { shown: 1, total: 2 }),
    'Member search ignores case and accents and reports how many rows match');
  searchClear().click();
  check(search().value === '' && shownIds().join() === 'admin,bob' && searchClear().hidden
    && field('[data-server-members-count]').hidden && document.activeElement === search(),
    'The clear button empties the search, lists everyone again and leaves the focus in the field');
  change('#server-members-search', 'BÓB');
  search().focus();
  const rolesBeforeSearch = store.roles;
  const extraRole = (id, name, position) => ({ ...role, id, name, position });
  store.updateRoles([...rolesBeforeSearch, extraRole('mods', 'Mods', 4), extraRole('vip', 'VIP', 3), extraRole('djs', 'DJs', 2)],
    [{ userId: 'bob', roleIds: ['editors', 'djs', 'vip', 'mods'] }]);
  await flush();
  check(document.activeElement === search() && search().value === 'BÓB' && shownIds().join() === 'bob',
    'Refreshing the member rows keeps the search text, its focus and the filter');
  const bobTrigger = field('.member-actions-trigger[data-user-id="bob"]');
  openMemberMenu('bob');
  const visibleMemberMenu = memberMenu();
  const kickButton = memberMenuItem(t('userMenu.kickMember'));
  const menuRect = visibleMemberMenu.getBoundingClientRect();
  const kickRect = kickButton.getBoundingClientRect();
  const hit = document.elementFromPoint(kickRect.left + kickRect.width / 2, kickRect.top + kickRect.height / 2);
  check(shownIds().length === 1 && visibleMemberMenu.parentElement === document.body
    && menuRect.left >= 0 && menuRect.right <= innerWidth && menuRect.top >= 0 && menuRect.bottom <= innerHeight
    && (hit === kickButton || kickButton.contains(hit)),
    'With exactly one visible member, the floating actions remain on screen and actually clickable');
  check(bobTrigger.getAttribute('aria-expanded') === 'true' && visibleMemberMenu.contains(document.activeElement),
    'Opening the member menu exposes its state and focuses an action');
  bobTrigger.closest('.settings-content-body').dispatchEvent(new Event('scroll'));
  check(!memberMenu() && bobTrigger.getAttribute('aria-expanded') === 'false',
    'Scrolling the settings closes the floating member menu');
  const bobTags = [...memberRow('bob').querySelectorAll('.member-role-tag')].map(tag => tag.textContent);
  const more = memberRow('bob').querySelector('.member-role-more');
  check(bobTags.join() === 'Mods,VIP' && more?.textContent === '+2' && more.dataset.tooltip === 'DJs\nEditors'
    && more.tabIndex === 0, 'Only the highest roles show; the rest collapse into a focusable +N listing them on hover');
  change('#server-members-search', 'nobody');
  check(shownIds().length === 0 && !field('[data-server-members-empty]').hidden, 'A search without matches says so');
  search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check(search().value === '' && shownIds().join() === 'admin,bob' && field('[data-server-members-empty]').hidden
    && searchClear().hidden && field('[data-server-members-count]').hidden && mainBackdrop(),
    'Escape clears a typed search before it may close the settings');
  yield 'viewport-narrow';
  tab('members');
  await flush();
  const nameField = field('#input-server-name');
  const narrowSearch = getComputedStyle(search());
  const narrowSearchBox = search().getBoundingClientRect();
  const narrowListBox = field('#server-members-list').getBoundingClientRect();
  check(narrowSearchBox.width > 0 && Math.abs(narrowSearchBox.width - narrowListBox.width) < 1
    && narrowSearch.fontSize === '16px' && narrowSearch.fontSize === getComputedStyle(nameField).fontSize
    && narrowSearch.paddingTop === getComputedStyle(nameField).paddingTop,
    'On a phone the member search fills its row with the same text size as every other field');
  const narrowBody = field('#tab-panel-members').closest('.settings-content-body');
  check(narrowBody.scrollWidth <= narrowBody.clientWidth + 1 && [...document.querySelectorAll('#tab-panel-members .member-actions-trigger')]
    .every(button => button.getBoundingClientRect().width > 0 && button.getBoundingClientRect().right <= innerWidth),
    'On a phone every member, with its actions button, fits the screen without sideways scrolling');
  const textSizes = selector => {
    const elements = [...mainBackdrop().querySelectorAll(selector)];
    return elements.length > 1 ? [...new Set(elements.map(element => getComputedStyle(element).fontSize))].join() : 'missing';
  };
  const optionTitles = textSizes('.input-mode-card-title, .settings-card-item .settings-card-title, .server-password-title, .server-setting-card:not([data-settings-section="voice-mode"], [data-settings-section="server-info"], [data-settings-section="bots"]) .server-setting-title');
  const optionHints = textSizes('.input-mode-card-description, .settings-card-desc, .settings-group-desc, .server-password-desc, .server-setting-desc, .form-group > small');
  check(optionTitles === '14px' && optionHints === '12px',
    `On a phone every option shares one title size and one description size (${optionTitles} / ${optionHints})`);
  yield 'viewport-normal';
  tab('members');
  await flush();
  store.updateRoles(rolesBeforeSearch, []);
  await flush();
  const memberPermissions = store.myPermissions;
  const memberProtocol = store.serverDetails.protocol;
  store.myPermissions = Permission.MANAGE_SERVER;
  appEvents.emit('server.updated');
  store.addMember({ ...member('bob'), nickname: 'Bob refreshed' });
  await flush();
  check(memberRow('bob').textContent.includes('Bob refreshed'),
    'Member updates still refresh for a server manager who cannot edit roles');
  check(field('[data-tab="members"]').hidden && memberRow('bob').querySelector('button').matches(':disabled'),
    'A legacy server does not offer identity bans or enable a member menu without any permitted actions');
  const bansSection = () => field('#tab-panel-members [data-settings-section="identity-bans"]');
  const bansReason = () => field('#tab-panel-members [data-bans-reason]');
  check(!bansSection().hidden && field('#btn-identity-bans').disabled
    && bansReason().textContent === t('chat.featureUpdateRequired')
    && field('#btn-identity-bans').getAttribute('aria-describedby') === bansReason().id,
    'On a server without identity bans the card stays listed, its button disabled, explaining that the server needs an update');
  store.serverDetails.protocol = { ...memberProtocol, version: PROTOCOL_VERSION,
    features: [...memberProtocol.features, 'identity-bans'] };
  appEvents.emit('server.updated');
  await flush();
  check(!field('[data-tab="members"]').hidden
    && !field('#tab-panel-members fieldset').disabled
    && !memberRow('bob').querySelector('button').matches(':disabled')
    && memberRow('admin').querySelector('button').matches(':disabled'),
    'Identity moderation alone enables Members and the target menu, but protects owner and self');
  tab('members');
  check(!bansSection().hidden && bansSection().contains(field('#btn-identity-bans')) && !field('#btn-identity-bans').disabled
    && bansReason().textContent === t('identity.bansDescription')
    && !document.querySelector('#tab-panel-roles #btn-identity-bans'),
    'Ban management belongs to Members, never Roles, and requires only server management');
  const listsBefore = requests.filter(request => request.type === 'IDENTITY_BANS_GET').length;
  field('#btn-identity-bans').click();
  await flush();
  check(document.querySelectorAll('.identity-bans-card').length === 1
    && requests.filter(request => request.type === 'IDENTITY_BANS_GET').length === listsBefore + 1,
    'Refreshed Members opens exactly one ban list without duplicating its listener');
  acknowledge('IDENTITY_BANS_GET');
  await flush();
  const bansCard = field('.identity-bans-card');
  const noBans = bansCard.querySelector('[data-bans] .settings-group-empty');
  check(!bansCard.querySelector('[data-refresh]')
    && ![...bansCard.querySelectorAll('button')].some(button => button.textContent.trim() === t('common.refresh'))
    && bansCard.querySelector('[data-bans-footer]').hidden,
    'The ban list has no refresh button: it already reloads after an unban and on every scope change');
  check(noBans?.textContent === t('identity.noBans')
    && [noBans, bansCard.querySelector('.settings-group-desc')].every(text => parseFloat(getComputedStyle(text).fontSize) <= 13),
    'The ban list hint and empty state use the app text sizes, never the browser default 16 px');
  field('.identity-bans-card').querySelector('[data-modal-close]').click();
  await flush();
  openMemberMenu('bob');
  check(memberMenu().querySelectorAll('button').length === 1 && memberMenuItem(t('identity.banAction'))
    && !memberMenuItem(t('userMenu.kickMember')) && !memberMenuItem(t('userMenu.rolesSubmenu')),
    'A manager without role or kick permission is offered only identity ban');
  const bansBeforeConfirmation = requests.filter(request => request.type === 'IDENTITY_BAN').length;
  memberMenuItem(t('identity.banAction')).click();
  await flush();
  let banForm = field('[data-ban-form]');
  check(banForm && document.activeElement === field('#identity-ban-reason')
    && !field('#identity-ban-show').checked
    && requests.filter(request => request.type === 'IDENTITY_BAN').length === bansBeforeConfirmation,
    'The member action opens the shared ban dialog with a private reason and sends nothing before submission');
  store.addMember({ ...member('bob'), nickname: 'Bob refreshed again' });
  await flush();
  check(field('[data-ban-form]') === banForm,
    'A permitted ban dialog survives member refresh even without role-management permission');
  banForm.querySelector('[data-modal-close]').click();
  await flush();
  check(!field('[data-ban-form]') && memberIds().includes('bob')
    && requests.filter(request => request.type === 'IDENTITY_BAN').length === bansBeforeConfirmation,
    'Cancelling the shared member ban leaves the identity and requests untouched');
  openMemberMenu('bob');
  memberMenuItem(t('identity.banAction')).click();
  await flush();
  store.serverDetails.protocol = memberProtocol;
  appEvents.emit('server.updated');
  check(!field('[data-ban-form]') && field('[data-tab="members"]').hidden && !bansSection().hidden
    && field('#btn-identity-bans').disabled && bansReason().textContent === t('chat.featureUpdateRequired'),
    'Losing ban support immediately revokes its dialog and the manager-only Members tab, and disables the bans button with its reason');
  await flush();
  store.serverDetails.protocol = { ...memberProtocol, version: PROTOCOL_VERSION,
    features: [...memberProtocol.features, 'identity-bans'] };
  appEvents.emit('server.updated');
  await flush();
  tab('members');
  openMemberMenu('bob');
  memberMenuItem(t('identity.banAction')).click();
  await flush();
  banForm = field('[data-ban-form]');
  field('#identity-ban-reason').value = '  Membership regression  ';
  banForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  const banRequest = pendingRequest('IDENTITY_BAN').payload;
  check(banRequest.targetUserId === 'bob' && banRequest.reason === 'Membership regression'
    && banRequest.showReason === false && banRequest.durationSeconds === null,
    'The shared member ban sends the selected identity and the explicit private permanent-ban payload');
  acknowledge('IDENTITY_BAN');
  await flush();
  check(!memberIds().includes('bob') && !field('[data-ban-form]'),
    'Acknowledged identity moderation removes the member and closes its dialog');
  store.serverDetails.protocol = memberProtocol;
  store.myPermissions = memberPermissions;
  store.addMember(member('bob'));
  await flush();
  store.removeMemberCompletely('helper');
  tab('general');
  check(field('#server-settings-version').textContent === '44.7.9-beta',
    'Server settings display the remote runtime version rather than the desktop version');
  field('#server-settings-version').click();
  await flush();
  check(copiedVersions.length === 1 && copiedVersions[0] === '44.7.9-beta',
    'The server version reuses the accessible copy interaction');
  check(!field('#btn-save') && field('#btn-done'), 'Save is replaced with one Done button');
  check(field('[data-settings-section="server-profile"]').contains(field('#input-server-name')) &&
    field('#server-voice-mode-cards').children.length === 2, 'Profile and selectable-card markup retain their expected layout boundaries');
  const original = mainBackdrop();
  const requestsBeforeTyping = requests.length;
  field('#input-server-name').focus();
  field('#input-server-name').value = 'First rename';
  field('#input-server-name').dispatchEvent(new Event('input', { bubbles: true }));
  check(requests.length === requestsBeforeTyping, 'Typing does not persist until editing finishes');
  check(modal.close() === false && locked(), 'Public close commits the focused edit before checking the lock');
  await flush();
  check(Object.keys(pendingRequest('SERVER_UPDATE_SETTINGS').payload).join() === 'name', 'Rename sends only its own field');
  for (const dismiss of [
    () => field('#btn-done').click(),
    () => field('#modal-close').click(),
    () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
    () => original.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })),
    () => modal.close(),
    () => modal.open('storage'),
  ]) {
    dismiss();
    check(mainBackdrop() === original && locked(), 'Every dismissal and reopen path respects the same pending guard');
  }
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(!locked() && mainBackdrop() === original, 'Acknowledgement unlocks without dismissing the modal');
  change('#input-server-name', 'Rapid one');
  change('#input-server-name', 'Rapid two');
  tab('voice_video');
  check(field('#checkbox-recent-sounds').checked && field('#input-recent-sounds-limit').value === '20',
    'Recent audio cache settings are shown for compatible servers');
  check(field('#checkbox-dm-relay-enabled').checked &&
    field('[data-settings-section="dm-relay"]').textContent.includes(t('serverSettings.dmRelayEnabled')),
  'DM relay setting is shown as a localized switch for compatible servers');
  change('#checkbox-allow-soundboard', false);
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.name === 'Rapid one', 'First rapid edit is not replaced by a later DOM value');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(locked() && field('#input-server-name').value === 'Rapid two', 'Earlier acknowledgement never overwrites a newer edit');
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.name === 'Rapid two', 'Second rapid edit is serialized');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.allowSoundboard === false, 'Changing tabs preserves queued settings');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(!locked() && store.serverDetails.allowSoundboard === false, 'All queued changes finish before dismissal unlocks');
  check(store.serverDetails.recentSoundCacheEnabled === false, 'Disabling soundboard also disables its recent audio cache');
  check(field('#checkbox-recent-sounds').disabled && field('#input-recent-sounds-limit').disabled,
    'Disabling soundboard also disables recent audio cache controls');
  change('#checkbox-dm-relay-enabled', false);
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.dmRelayEnabled === false, 'DM relay switch persists through server settings');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(store.serverDetails.dmRelayEnabled === false && !field('#checkbox-dm-relay-enabled').checked,
    'Acknowledged DM relay setting refreshes the switch');
  const afkOptionsHidden = () => {
    const options = document.querySelector('#server-afk-options');
    return !options || options.hidden || options.hasAttribute('data-ui-closing');
  };
  check(field('[data-settings-section="afk-channel"]').textContent.includes(t('serverSettings.afkChannel'))
    && !field('#checkbox-afk-channel').checked && afkOptionsHidden(), 'The AFK channel starts off, with its options hidden');
  check(Boolean(field('#checkbox-afk-channel').closest('.toggle-switch')), 'The AFK channel uses a switch, not a bare checkbox');
  change('#checkbox-afk-channel', true);
  await flush();
  check(JSON.stringify(pendingRequest('SERVER_UPDATE_SETTINGS').payload) === JSON.stringify({
    afkChannelEnabled: true, afkChannelName: t('serverSettings.afkChannelDefaultName'),
  }), 'Turning the AFK channel on creates it with the default name');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(field('#checkbox-afk-channel').checked && !afkOptionsHidden()
    && field('#input-afk-channel-name').value === t('serverSettings.afkChannelDefaultName')
    && field('#select-afk-timeout').value === '900', 'Enabling reveals the name and the idle time, 15 minutes by default');
  check([...field('#select-afk-timeout').options].map((option) => option.value).join() === '60,300,900,1800,3600',
    'The idle time offers 1, 5, 15, 30 and 60 minutes');
  change('#input-afk-channel-name', 'Dormindo');
  await flush();
  check(JSON.stringify(pendingRequest('SERVER_UPDATE_SETTINGS').payload) === JSON.stringify({ afkChannelName: 'Dormindo' }),
    'Renaming the AFK channel sends only its name');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  change('#select-afk-timeout', '300');
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.afkTimeoutSeconds === 300, 'The idle time applies immediately');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  const beforeInvalidAfk = requests.length;
  change('#input-afk-channel-name', 'x');
  await flush();
  check(requests.length === beforeInvalidAfk && field('#input-afk-channel-name').value === 'Dormindo'
    && failed(t('serverSettings.afkChannelNameInvalid')) && field('#input-afk-channel-name').getAttribute('aria-invalid') === 'true',
  'A too short AFK name is refused without sending, marked, and the persisted name returns');
  change('#input-afk-channel-name', 'Dormindo agora');
  await flush();
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(!field('#input-afk-channel-name').hasAttribute('aria-invalid'), 'Correcting the AFK name clears its error');
  change('#checkbox-afk-channel', false);
  await flush();
  check(locked() && document.querySelector('.dialog-card')?.textContent.includes('Dormindo agora'),
    'Turning the AFK channel off first asks, naming the room it deletes');
  document.querySelector('.dialog-card [data-action="cancel"]').click();
  await flush();
  check(!locked() && field('#checkbox-afk-channel').checked && store.serverDetails.afkChannelId === 'afk'
    && !requests.some((request) => !request.done && request.type === 'SERVER_UPDATE_SETTINGS'), 'Declining keeps the AFK channel');
  change('#checkbox-afk-channel', false);
  await flush();
  document.querySelector('.dialog-card [data-action="confirm"]').click();
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.afkChannelEnabled === false, 'Confirming turns the AFK channel off');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(!field('#checkbox-afk-channel').checked && afkOptionsHidden() && !locked(), 'The AFK options hide again once it is off');
  change('#checkbox-turn-enabled', true);
  await flush();
  appEvents.emit('message.TURN_INSTALL_PROGRESS', { stage: 'configuring', percent: 100 });
  check(locked() && !field('#turn-install-progress').hidden, '100% install progress is not the TURN activation acknowledgement');
  reject('SERVER_UPDATE_SETTINGS', 'TURN failed to bind');
  await flush();
  check(!locked() && !field('#checkbox-turn-enabled').checked, 'Rejected TURN activation restores persisted false and releases the guard');
  check(failed('TURN failed') && field('#checkbox-turn-enabled').getAttribute('aria-invalid') === 'true',
    'The actual activation error remains explicit');
  change('#checkbox-turn-enabled', true);
  await flush();
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(field('#checkbox-turn-enabled').checked && !locked(), 'TURN can be retried after failure');
  tab('storage');
  const beforeInvalid = requests.length;
  change('#input-attach-file-mb', '200');
  await flush();
  check(requests.length === beforeInvalid && field('#input-attach-file-mb').value === '25', 'Invalid storage changes never send and restore the persisted quota');
  change('#input-attach-file-mb', '20');
  await flush();
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(!field('#input-attach-file-mb').hasAttribute('aria-invalid'), 'Correcting a rejected field clears its error');
  tab('notifications');
  check(field('#input-delete-undo').value === '60' && !field('#input-delete-undo').disabled, 'Undo starts at the persisted server default');
  change('#input-delete-undo', '90');
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.messageDeleteUndoSeconds === 90 && locked(), 'Changing the undo window applies immediately with an acknowledgement guard');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  const beforeInvalidUndo = requests.length;
  change('#input-delete-undo', '0');
  await flush();
  check(requests.length === beforeInvalidUndo && field('#input-delete-undo').value === '90', 'Invalid undo windows restore the acknowledged value without sending');
  change('#input-delete-undo', '120');
  await flush();
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  store.serverDetails.messageDeleteUndoSeconds = 30;
  appEvents.emit('server.updated');
  await flush();
  check(field('#input-delete-undo').value === '30', 'An external administrator update synchronizes the visible undo window');
  tab('general');
  change('#checkbox-limit-members', true);
  await flush();
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  change('#input-max-users', '1');
  await flush();
  check(Number(field('#input-max-users').value) === store.serverDetails.maxUsers && !locked(), 'A member cap below registered membership is rejected without trapping');
  change('#input-max-users', '2');
  await flush();
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  change('#checkbox-limit-members', false);
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.maxUsers === 0, 'Disabling the cap explicitly persists unlimited');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  tab('security');
  // #881: the password is a status card with Show, Copy, Change and Remove, never an open field.
  const passwordForm = () => field('#server-password-form');
  const passwordFormClosed = () => passwordForm().hidden || passwordForm().hasAttribute('data-ui-closing');
  const unsentPassword = () => !requests.some((request) => !request.done && request.type === 'SERVER_UPDATE_SETTINGS');
  check(field('#server-password-card').dataset.state === 'off'
    && field('#password-status-title').textContent === t('serverSettings.statusOpen')
    && !field('#btn-password-set').hidden && field('#btn-password-change').hidden && field('#btn-password-remove').hidden
    && field('#btn-password-reveal').hidden && field('#server-password-value-row').hidden && passwordFormClosed()
    && !field('#server-password-card input[type="checkbox"]'),
  'Without a password the card says so and only offers to set one');
  field('#btn-password-set').click();
  await flush();
  check(!passwordFormClosed() && field('#btn-password-set').getAttribute('aria-expanded') === 'true',
    'Set password expands the inline form');
  clearToasts();
  const beforeMismatch = requests.length;
  change('#input-server-pass', 'New access secret');
  change('#input-server-pass-confirm', 'New access secrex');
  field('#btn-password-save').click();
  await flush();
  check(requests.length === beforeMismatch && failed(t('serverSettings.passwordMismatch'))
    && field('#input-server-pass-confirm').getAttribute('aria-invalid') === 'true',
  'Mismatched confirmation is refused in the shared alert without sending');
  change('#input-server-pass-confirm', 'New access secret');
  field('#btn-password-save').click();
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.password === 'New access secret' && locked()
    && field('#btn-password-save').disabled, 'Saving a confirmed password applies it with the acknowledgement guard');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(store.serverDetails.hasPassword && field('#server-password-card').dataset.state === 'on'
    && field('#password-status-title').textContent === t('serverSettings.statusProtected')
    && passwordFormClosed() && field('#input-server-pass').value === '' && field('#input-server-pass-confirm').value === ''
    && activeSession.password === 'New access secret' && !field('#btn-password-change').hidden && !field('#btn-password-remove').hidden
    && field('#btn-password-set').hidden, 'The acknowledged password turns the card on and clears the secret fields');
  check(Object.values(storedPasswords()).every((password) => password === 'New access secret'),
    'The saved and hosted server entries keep the new password, so the next start signs in with it');
  check(field('#server-password-value').textContent !== 'New access secret' && !field('#btn-password-reveal').disabled
    && field('#server-password-unknown').hidden, 'The known password starts masked');
  field('#btn-password-reveal').click();
  check(field('#server-password-value').textContent === 'New access secret'
    && field('#btn-password-reveal').getAttribute('aria-pressed') === 'true'
    && field('#btn-password-reveal [data-label]').textContent === t('serverSettings.passwordHide'), 'Show reveals the password');
  field('#btn-password-reveal').click();
  check(field('#server-password-value').textContent !== 'New access secret'
    && field('#btn-password-reveal').getAttribute('aria-pressed') === 'false', 'Hide masks it again');
  field('#btn-password-copy').click();
  await flush();
  check(copiedVersions.at(-1) === 'New access secret', 'Copy writes the password to the clipboard');
  delete activeSession.password;
  activeSession.host = 'password-test.invalid';
  appEvents.emit('server.updated');
  await flush();
  check(field('#btn-password-reveal').disabled && field('#btn-password-copy').disabled && !field('#server-password-unknown').hidden
    && !field('#btn-password-change').disabled, 'A password this device does not know cannot be shown or copied, only changed');
  activeSession.host = '127.0.0.1';
  field('#btn-password-change').click();
  await flush();
  change('#input-server-pass', 'Second secret');
  change('#input-server-pass-confirm', 'Second secret');
  field('#input-server-pass-confirm').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.password === 'Second secret', 'Enter in the form saves the changed password');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(activeSession.password === 'Second secret' && passwordFormClosed() && !field('#btn-password-copy').disabled
    && Object.values(storedPasswords()).every((password) => password === 'Second secret'),
  'The changed password becomes the known and stored one');
  field('#btn-password-remove').click();
  await flush();
  check(locked() && document.querySelector('.dialog-card'), 'Removing the password first asks for confirmation');
  document.querySelector('.dialog-card [data-action="cancel"]').click();
  await flush();
  check(!locked() && store.serverDetails.hasPassword && unsentPassword(), 'Declining keeps the password');
  field('#btn-password-remove').click();
  await flush();
  document.querySelector('.dialog-card [data-action="confirm"]').click();
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.password === null && locked(), 'Confirming removes the password');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(!store.serverDetails.hasPassword && field('#server-password-card').dataset.state === 'off'
    && activeSession.password === undefined && !field('#btn-password-set').hidden, 'The card returns to no password');
  check(Object.values(storedPasswords()).every((password) => password === undefined),
    'Removal also empties the saved and hosted server password');
  connectionStore.removeCreatedServer('password-test-hosted');
  connectionStore.removeSavedServer('127.0.0.1', 47123);
  tab('general');
  field('#server-icon-wrapper').click();
  await flush();
  const pictureMenu = () => [...document.querySelectorAll('.floating-context-menu:not([data-ui-closing]) button')];
  check([t('serverSettings.iconView'), t('settings.avatarChange'), t('settings.avatarRemove')]
    .every((label, index) => pictureMenu()[index]?.textContent.includes(label)), 'Clicking the server picture offers viewing, changing and removing it');
  pictureMenu()[0].click();
  await flush();
  check(field('.attachment-lightbox .lightbox-media--image')?.src, 'The server picture opens large from its settings');
  field('.attachment-lightbox .lightbox-close').click();
  await settle(() => !field('.attachment-lightbox'), 'The large picture did not close');
  field('#server-icon-wrapper').click();
  await flush();
  pictureMenu()[2].click();
  await flush();
  check(pendingRequest('SERVER_UPDATE_SETTINGS').payload.iconBase64 === null && locked(), 'Server icon removal is immediately persisted');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(field('#general-capacity').hidden, 'P2P has no SFU capacity question');
  field('[data-mode="sfu"]').click();
  await flush();
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(field('[data-mode="sfu"]').getAttribute('aria-pressed') === 'true' && field('#checkbox-turn-enabled').disabled, 'SFU cards retain persisted selection and disable incompatible TURN');
  check(!field('#general-capacity').hidden && field('#general-capacity-panel').hidden, 'SFU offers the capacity question, closed');
  field('[data-mode="p2p"]').click();
  await flush();
  check(locked() && document.querySelector('.dialog-card'), 'SFU departure confirmation is part of the pending operation');
  document.querySelector('.dialog-card [data-action="cancel"]').click();
  await flush();
  check(!locked() && field('[data-mode="sfu"]').getAttribute('aria-pressed') === 'true', 'Declining a prerequisite never changes persisted mode');
  check(!field('#general-capacity').hidden, 'Declining to leave SFU keeps its capacity question');
  tab('roles');
  check(!field('#role-editor-name'), 'Role settings do not render an inline editor below the list');
  const everyoneRow = field('[data-role-menu="@everyone"]').closest('[data-role-id]');
  check(everyoneRow === everyoneRow.parentElement.firstElementChild && !everyoneRow.hasAttribute('draggable'),
    'Everyone is fixed first and cannot be reordered with real roles');
  check(!store.roles.some(role => role.id === '@everyone'), 'Everyone never enters assignable roles');
  openRoleEditor('@everyone');
  await flush();
  check(!field('#role-editor-name') && !field('[data-role-editor-tab="members"]') &&
    !field('[data-role-editor-tab="general"]') && !field('#role-editor-tab-general') &&
    !field('#role-editor-tab-members') && !field('#btn-role-delete'),
    'Everyone has permission switches but no name, members, color or deletion controls');
  const { display: everyoneDisplay, flexDirection: everyoneDirection, gap: everyoneGap } =
    getComputedStyle(field('#role-editor-tab-permissions'));
  check(field('[data-role-editor] .role-editor-tab-btn.active')?.textContent === t('roles.permissionsTab') &&
    field('[data-role-editor]').querySelectorAll('.role-editor-tab-btn').length === 1 &&
    everyoneDisplay === 'flex' && everyoneDirection === 'column' && everyoneGap === '10px',
  'Everyone uses the normal role editor layout with only its active Permissions tab');
  yield 'role-everyone-editor';
  change('.role-permission-switch[data-permission="256"]', false);
  await flush();
  check(pendingRequest('ROLE_UPDATE').payload.roleId === '@everyone', 'Everyone edits its server setting, not a real role');
  acknowledge('ROLE_UPDATE');
  await flush();
  check((store.everyonePermissions & 256) === 0, 'Everyone permission changes persist in the store');
  // The footer's Done, not the header's X: each one has to close the dialog on its own.
  field('[data-role-editor] .modal-footer [data-role-dialog-close]').click();
  await flush();
  check(!field('[data-role-editor]') && !mainBackdrop().inert, 'Done in the footer closes the Everyone editor');
  yield 'role-menu-open';
  await flush();
  const roleMenu = field('.floating-context-menu');
  const roleMenuItem = label => [...roleMenu.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.includes(label));
  check(!field('[data-role-open]') && field('[data-role-menu="editors"]').getAttribute('aria-expanded') === 'true' &&
    roleMenu.querySelectorAll('[role="menuitem"]').length === 4 &&
    roleMenu.textContent.includes(t('roles.editRole')) && roleMenu.textContent.includes(t('roles.deleteRole')),
    'The role row uses a three-dot menu with Edit role, Move up, Move down and Delete role');
  check(roleMenuItem(t('categories.moveUp')).disabled && roleMenuItem(t('categories.moveDown')).disabled,
    'The only role can move neither up nor down, and its menu says so instead of hiding the options');
  check(getComputedStyle(field('[data-role-menu="editors"]')).cursor === 'pointer',
    'The three-dot button has a clickable cursor');
  yield 'role-row-menu';
  yield 'role-editor-open';
  await flush();
  const roleEditor = field('[data-role-editor]');
  check(roleEditor && roleEditor.closest('[data-modal-step]') && document.querySelectorAll('.modal-backdrop:not([data-ui-closing])').length === 1,
    'A real Edit click opens the editor as a step of the settings, not a second modal');
  check(field('.server-settings-modal-card .settings-main-container > :not([data-modal-step])').inert,
    'The settings content waits out of reach behind the editor');
  check(document.activeElement === field('#role-editor-name'), 'The editor focuses the role name without scrolling the settings list');
  check(field('[data-role-editor-tab="general"]').textContent === t('roles.generalTab') &&
    field('#role-editor-tab-general .role-delete-section #btn-role-delete') &&
    !field('[data-role-editor] .modal-footer #btn-role-delete'),
    'General replaces Display and contains deletion in its own section, outside the footer');
  yield 'role-editor-modal';
  change('#role-editor-name', 'New role name');
  await flush();
  check(locked() && pendingRequest('ROLE_UPDATE').payload.name === 'New role name', 'Existing role names apply without a role Save button');
  acknowledge('ROLE_UPDATE');
  await flush();
  check(store.getRole('editors').name === 'New role name' && field('#btn-role-save').hidden, 'Role editor remains open at the acknowledged state');
  field('[data-role-editor-tab="members"]').click();
  check(!field('.role-editor-member-switch') && !field('[data-bulk-assign]') &&
    field('[data-role-editor] [data-role-members-empty]').textContent === t('roles.noAssignedMembers'),
  'Membership lists only assigned people, without switches or filtered bulk actions');
  yield 'role-member-picker-open';
  await flush();
  const memberPicker = field('[data-role-member-picker]');
  check(memberPicker && roleEditor.inert && document.activeElement === field('#role-add-members-search'),
    'Add members opens a separate searchable dialog and suspends the editor');
  check(memberPicker.querySelectorAll('[data-role-member-action="add"]').length === 2 &&
    memberPicker.querySelector('[data-user-id="bob"]') && !memberPicker.querySelector('[data-user-id="helper"]'),
    'Only remaining human members are candidates');
  change('#role-add-members-search', 'not-a-member');
  check(!memberPicker.querySelector('[data-role-members-empty]').hidden &&
    memberPicker.querySelector('[data-role-members-empty]').textContent === t('roles.noMatchingMembers'),
    'An unmatched candidate search has an explicit empty state');
  change('#role-add-members-search', 'BOB');
  check([...memberPicker.querySelectorAll('[data-role-members-list] [data-member-name]')].filter(row => !row.hidden).length === 1 &&
    memberPicker.querySelector('[data-role-members-count]').textContent === t('roles.membersShown', { shown: 1, total: 2 }),
  'Candidate search filters names case-insensitively with an accurate count');
  const addBob = () => field('[data-role-member-action="add"][data-user-id="bob"]').click();
  const beforeAddToast = field('.chat-copy-toast');
  const pickerFooterTop = memberPicker.querySelector('.modal-footer').getBoundingClientRect().top;
  addBob();
  addBob();
  await flush();
  const applyingStatus = memberPicker.querySelector('.role-dialog-status');
  check(field('.chat-copy-toast') === beforeAddToast && getComputedStyle(applyingStatus).clipPath === 'inset(50%)' &&
    !memberPicker.querySelector('.modal-footer').textContent.includes(t('serverSettings.applying', { count: 1 })) &&
    Math.abs(memberPicker.querySelector('.modal-footer').getBoundingClientRect().top - pickerFooterTop) < 1,
    'Pending membership changes keep the footer stable with no visible loading text or premature success toast');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  memberPicker.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  check(field('[data-role-member-picker]') === memberPicker && locked() &&
    requests.filter(request => !request.done && request.type === 'ROLE_ASSIGN').length === 1,
    'Assignments block duplicate clicks, Escape and backdrop dismissal until acknowledged');
  reject('ROLE_ASSIGN', 'Assignment denied');
  await flush();
  check(failed('Assignment denied') && !field('.chat-copy-toast:not(.chat-copy-toast--danger)'),
    'Rejected assignments are explained in the alert toast, never as a success');
  check(!field('[data-role-member-action="add"][data-user-id="bob"]').disabled && !locked(), 'Role assignment failure keeps the candidate available for retry');
  clearToasts();
  addBob();
  await flush();
  acknowledge('ROLE_ASSIGN');
  await flush();
  check(field('.chat-copy-toast-label')?.textContent === t('roles.memberAdded', { name: 'bob', role: 'New role name' }) &&
    field('.chat-copy-toast .material-symbols-outlined')?.textContent === 'check_circle',
    'Acknowledged assignment shows a localized success toast naming the member and role');
  check(!memberPicker.querySelector('[data-user-id="bob"]') &&
    roleEditor.querySelector('[data-role-member-action="remove"][data-user-id="bob"]'),
  'Acknowledged additions leave the candidate list and appear in current membership');
  check(field('#role-add-members-search').value === 'BOB', 'Acknowledgements preserve the candidate search');
  check(document.activeElement === field('#role-add-members-search'), 'The candidate search keeps the focus while people are added');
  yield 'role-member-picker-escape';
  await flush();
  check(field('[data-role-member-picker]') === memberPicker && field('#role-add-members-search').value === ''
    && memberPicker.querySelectorAll('[data-role-members-list] [data-member-name]:not([hidden])').length === 1,
    'Like every search box in a dialog, a real Escape first empties the typed candidate search');
  yield 'role-member-picker-escape';
  await flush();
  check(!field('[data-role-member-picker]') && !roleEditor.inert && !!field('[data-role-editor]') &&
    document.activeElement === field('#btn-role-add-members'),
    'Real Escape closes only the picker and restores focus to Add members');
  field('[data-role-editor-tab="permissions"]').click();
  const normalPanelStyle = getComputedStyle(field('#role-editor-tab-permissions'));
  check(normalPanelStyle.display === everyoneDisplay && normalPanelStyle.gap === everyoneGap,
    'Normal roles and Everyone use the same permission panel layout and spacing');
  const roleSwitch = (permission) => field(`[data-role-editor] .role-permission-switch[data-permission="${permission}"]`);
  const switchRole = (permission, enabled) => change(`[data-role-editor] .role-permission-switch[data-permission="${permission}"]`, enabled);
  check(!field('[data-role-editor] [data-role-permission-bit]') && !field('[data-role-editor] .permission-three-state'),
    'Normal roles use on/off switches like Everyone, not Deny/Inherit/Allow');
  for (const permission of [Permission.MANAGE_BOTS, Permission.USE_BOT_COMMANDS, Permission.VIEW_SERVER_MONITOR]) {
    check(roleSwitch(permission)?.type === 'checkbox' && roleSwitch(permission).getAttribute('role') === 'switch' && roleSwitch(permission).closest('.toggle-switch'),
      `The opened role editor exposes permission ${permission} as an on/off switch`);
  }
  check(roleSwitch(Permission.SPEAK).checked && !roleSwitch(Permission.MANAGE_BOTS).checked,
    'Role switches reflect the permissions the role grants');
  check(roleSwitch(Permission.VIEW_SERVER_MONITOR).getAttribute('aria-label') === t('permissions.viewServerMonitor'),
    'The monitor permission in the actual role dialog has a localized accessible label');
  check(!roleSwitch(Permission.VIEW_AUDIT_LOG), 'Servers without an audit log do not offer its permission');
  check(field('[data-role-editor] #role-editor-tab-permissions').textContent.includes(t('roles.permissionSwitchesHint')),
    'Normal roles explain that a switch only grants on top of Everyone');
  const managementCopy = roleSwitch(8192).closest('.toggle-switch').parentElement.textContent;
  check(managementCopy.includes(t('permissions.manageBotsDesc')) && managementCopy.includes('token') &&
    !/editar o perfil|editing their profiles/i.test(managementCopy),
  'MANAGE_BOTS permission copy no longer claims admins can edit bot profiles');
  switchRole(32, true);
  await flush();
  check(Object.keys(pendingRequest('ROLE_UPDATE').payload).sort().join() === 'permissions,roleId' &&
    pendingRequest('ROLE_UPDATE').payload.permissions === 48,
    'Turning a switch on grants only that bit, with no denial involved');
  acknowledge('ROLE_UPDATE');
  await flush();
  switchRole(16, false);
  await flush();
  check(pendingRequest('ROLE_UPDATE').payload.permissions === 32 && !('deny' in pendingRequest('ROLE_UPDATE').payload) &&
    !roleSwitch(16).checked, 'Turning a switch off only stops granting the bit');
  acknowledge('ROLE_UPDATE');
  await flush();
  check(store.getRole('editors').permissions === 32 && roleSwitch(32).checked,
    'Acknowledged role grants persist in the store and the editor');
  const grantFeatures = store.serverDetails.protocol.features;
  store.serverDetails.protocol.features = grantFeatures.filter(feature => feature !== 'role-grants');
  store.updateRoles(store.roles.map(entry => entry.id === 'editors' ? { ...entry, deny: 16 } : entry), store.userRoles);
  await flush();
  switchRole(16, true);
  await flush();
  check(pendingRequest('ROLE_UPDATE').payload.permissions === 48 && pendingRequest('ROLE_UPDATE').payload.deny === 0,
    'On a 36.1 server a switch turned on also lifts the stored denial of that bit');
  acknowledge('ROLE_UPDATE');
  await flush();
  switchRole(16, false);
  await flush();
  check(pendingRequest('ROLE_UPDATE').payload.permissions === 32 && pendingRequest('ROLE_UPDATE').payload.deny === 0,
    'On a 36.1 server a switch turned off never becomes a denial');
  acknowledge('ROLE_UPDATE');
  await flush();
  store.serverDetails.protocol.features = grantFeatures;
  field('[data-role-editor-tab="general"]').click();
  field('#role-editor-color').click();
  field('[data-color-preset="#57f287"]').click();
  field('#role-editor-name').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
  await flush();
  check(Object.keys(pendingRequest('ROLE_UPDATE').payload).sort().join() === 'color,roleId', 'Color changes do not submit stale role fields');
  check(pendingRequest('ROLE_UPDATE').payload.color === '#57f287' && !document.querySelector('.color-picker-popover'),
    'The shared role picker preserves its immutable selected color when dismissed outside');
  acknowledge('ROLE_UPDATE');
  await flush();
  field('#role-editor-color').click();
  const roleColorInput = field('[data-color-hex]');
  roleColorInput.value = '#3158AF';
  roleColorInput.dispatchEvent(new Event('input', { bubbles: true }));
  field('#role-editor-name').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
  await flush();
  check(pendingRequest('ROLE_UPDATE').payload.color === '#3158af',
    'Role colors accept arbitrary normalized HEX, not only the former preset palette');
  acknowledge('ROLE_UPDATE');
  await flush();
  field('#role-editor-color').click();
  const colorOwner = field('#role-editor-color').closest('[data-modal-step], .modal-backdrop');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check(colorOwner.isConnected && !field('.color-picker-popover'),
    'Escape closes the role color picker before the server settings capture-phase handler');
  field('#role-editor-color').click();
  field('[data-color-preset="#ed4245"]').click();
  field('#role-editor-name').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
  await flush();
  reject('ROLE_UPDATE', 'Color update denied');
  await flush();
  check(field('#role-editor-color').value === '#3158af' && store.getRole('editors').color === '#3158af'
    && failed('Color update denied') && !locked(),
    'A rejected color change restores the acknowledged role color and reports the failure');
  clearToasts();
  change('#role-editor-is-default', true);
  await flush();
  acknowledge('ROLE_UPDATE');
  await flush();
  check(store.getRole('editors').isDefault, 'Role auto-assignment is immediately persisted');
  field('[data-role-editor-tab="members"]').click();
  const beforeRemoveToast = field('.chat-copy-toast');
  field('[data-role-member-action="remove"][data-user-id="bob"]').click();
  await flush();
  reject('ROLE_UNASSIGN', 'Removal denied');
  await flush();
  check(!field('.chat-copy-toast:not(.chat-copy-toast--danger)'), 'Rejected removals do not produce a success toast');
  check(field('[data-role-member-action="remove"][data-user-id="bob"]') && failed('Removal denied'),
    'Failed removal keeps acknowledged membership and explains its error');
  clearToasts();
  field('[data-role-member-action="remove"][data-user-id="bob"]').click();
  await flush();
  acknowledge('ROLE_UNASSIGN');
  await flush();
  check(field('.chat-copy-toast-label')?.textContent === t('roles.memberRemoved', { name: 'bob', role: 'New role name' }),
    'Acknowledged removal shows its own localized success toast');
  check(!field('[data-role-member-action="remove"][data-user-id="bob"]'), 'Removal drops only the acknowledged member from the role list');
  field('#btn-role-add-members').click();
  await flush();
  check(field('[data-role-member-action="add"][data-user-id="bob"]'), 'A removed member can be added again in the candidate dialog');
  const currentKnownMembers = new Map(store.knownMembers);
  for (let index = 0; index < 20; index++) {
    store.knownMembers.set(`offline-${index}`, { ...member(`offline-${index}`), nickname: `QA Jo\u00e3o ${index}`, status: 'DISCONNECTED' });
  }
  appEvents.emit('server.updated');
  await flush();
  check(field('[data-role-member-action="add"][data-user-id="offline-0"]').closest('[data-member-id]').querySelector('.member-badge-offline'),
    'The add dialog includes registered offline members');
  yield 'role-members-candidates';
  const candidateBody = field('[data-role-member-picker] .role-dialog-body');
  check(candidateBody.scrollHeight > candidateBody.clientHeight, 'Long candidate lists scroll inside the modal');
  yield 'role-member-picker-scroll';
  await settle(() => candidateBody.scrollTop > 0, 'Candidate wheel did not scroll the dialog');
  check(field('[data-role-member-picker]') && candidateBody.scrollTop > 0, 'A real wheel scrolls candidates without dismissing the modal');
  change('#role-add-members-search', 'joao 0');
  check([...field('[data-role-member-picker]').querySelectorAll('[data-role-members-list] [data-member-name]')].filter(row => !row.hidden).length === 1,
    'Candidate search ignores accents in offline member names');
  field('[data-role-member-action="add"][data-user-id="offline-0"]').click();
  await flush();
  acknowledge('ROLE_ASSIGN');
  await flush();
  check(field('[data-role-member-action="remove"][data-user-id="offline-0"]') &&
    !field('[data-role-member-action="add"][data-user-id="offline-0"]') && field('#role-add-members-search').value === 'joao 0',
    'Offline assignment updates both lists without resetting the search');
  change('#role-add-members-search', '');
  yield 'viewport-narrow';
  await flush();
  const candidateSearch = field('#role-add-members-search');
  check(field('[data-role-member-picker] .role-dialog-card').getBoundingClientRect().right <= innerWidth &&
    candidateBody.scrollWidth <= candidateBody.clientWidth + 1 && !field('[data-role-member-picker] table')
    && Math.abs(candidateSearch.getBoundingClientRect().width - field('#role-add-members-search-list').getBoundingClientRect().width) < 1
    && getComputedStyle(candidateSearch).fontSize === '16px',
    'The candidate dialog fits a narrow window as a list of cards, its search as wide as the list and sized like every field');
  yield 'viewport-normal';
  await flush();
  store.knownMembers = currentKnownMembers;
  store.updateRoles(store.roles, store.userRoles.filter(entry => !entry.userId.startsWith('offline-')));
  await flush();
  const currentAssignments = structuredClone(store.userRoles);
  store.updateRoles(store.roles, [...store.userRoles.filter(entry => entry.userId !== 'bob'), { userId: 'bob', roleIds: ['editors'] }]);
  await flush();
  check(!field('[data-role-member-action="add"][data-user-id="bob"]') &&
    field('[data-role-member-action="remove"][data-user-id="bob"]'),
    'External membership changes update both dialogs without reopening them');
  store.updateRoles(store.roles, ['admin', 'bob'].map(userId => ({ userId, roleIds: ['editors'] })));
  await flush();
  check(!field('[data-role-member-picker] [data-role-member-action]') &&
    field('[data-role-member-picker] [data-role-members-empty]').textContent === t('roles.noAvailableMembers'),
    'The add dialog explains when everyone already has the role');
  store.updateRoles(store.roles, currentAssignments);
  await flush();
  field('[data-role-member-picker] .modal-footer [data-role-dialog-close]').click();
  await flush();
  check(!field('[data-role-member-picker]') && field('[data-role-editor]') && !field('[data-role-editor]').inert
    && document.activeElement === field('#btn-role-add-members'),
  'Done, the only button of the member picker footer, closes just the picker and returns to Add members');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await flush();
  check(!field('[data-role-editor]') && !mainBackdrop().inert && document.activeElement === field('[data-role-menu="editors"]'),
    'Closing the role editor restores settings and its three-dot button');
  yield 'role-create-open';
  await flush();
  check(field('[data-role-editor]') && field('.role-delete-section').hidden &&
    !field('[data-role-editor] .modal-footer [data-role-dialog-close]') &&
    field('[data-role-editor] .modal-header [data-role-dialog-close]') &&
    field('#role-editor-title').textContent === t('roles.editorNewTitle'), 'Create role opens a fresh dedicated modal without a delete action');
  yield 'role-create-clean-footer';
  field('#btn-role-save').click();
  await flush();
  check(field('[data-role-editor]') && failed(t('serverSettings.roleNameInvalid')) &&
    !requests.some(request => !request.done && request.type === 'ROLE_CREATE'),
    'Invalid creation stays in the modal with actionable validation');
  clearToasts();
  change('#role-editor-name', 'Created role');
  field('#btn-role-save').click();
  await flush();
  check(locked(), 'Explicit role creation remains tracked');
  check(pendingRequest('ROLE_CREATE').payload.permissions === 0 && !('deny' in pendingRequest('ROLE_CREATE').payload),
    'New roles start granting nothing beyond Everyone');
  acknowledge('ROLE_CREATE');
  await flush();
  check(store.getRole('created-role') && field('[data-role-menu="created-role"]') && !field('[data-role-editor]') && !mainBackdrop().inert,
    'Successful creation closes its dialog and refreshes the existing settings list');
  const roleCard = id => field(`#roles-list [data-role-id="${id}"]`);
  const roleCardOrder = () => [...document.querySelectorAll('#roles-list [draggable="true"]')].map(card => card.dataset.roleId).join();
  const dragged = roleCard('created-role');
  const destination = roleCard('editors');
  dragged.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() }));
  destination.dispatchEvent(new DragEvent('dragover', { bubbles: true, clientY: destination.getBoundingClientRect().top + 1 }));
  dragged.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
  await flush();
  check(locked() && pendingRequest('ROLE_UPDATE').payload.roleId === 'created-role', 'Role reordering applies the current dragged order');
  acknowledge('ROLE_UPDATE');
  await flush();
  check(locked(), 'Role reordering waits for every role position acknowledgement');
  acknowledge('ROLE_UPDATE');
  await flush();
  check(!locked() && roleCardOrder() === 'created-role,editors', 'Acknowledged role ordering is preserved');
  field('[data-role-menu="created-role"]').click();
  const reorderMenu = field('.floating-context-menu');
  const reorderItem = label => [...reorderMenu.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.includes(label));
  check(reorderItem(t('categories.moveUp')).disabled && !reorderItem(t('categories.moveDown')).disabled,
    'The highest role can only move down');
  reorderItem(t('categories.moveDown')).click();
  await flush();
  check(locked() && roleCardOrder() === 'editors,created-role'
    && pendingRequest('ROLE_UPDATE').payload.roleId === 'editors' && pendingRequest('ROLE_UPDATE').payload.position === 2,
    'Move down in the role menu, the way to reorder without dragging, moves the card at once and saves the new order');
  acknowledge('ROLE_UPDATE');
  await flush();
  acknowledge('ROLE_UPDATE');
  await flush();
  check(!locked() && roleCardOrder() === 'editors,created-role' && store.getRole('created-role').position === 1
    && document.activeElement === field('[data-role-menu="created-role"]'),
    'The acknowledged move keeps the new order and the focus on the moved role');
  openRoleEditor('created-role');
  field('#btn-role-delete').click();
  await flush();
  check(field('.dialog-card').textContent.includes('Created role') && locked() &&
    !requests.some(request => !request.done && request.type === 'ROLE_DELETE'),
    'General deletion asks for confirmation before sending a destructive request');
  field('.dialog-card [data-action="cancel"]').click();
  await flush();
  check(store.getRole('created-role') && field('[data-role-editor]') && !locked(),
    'Cancelling deletion preserves the role and its editor');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await flush();
  field('[data-role-menu="created-role"]').click();
  field('.floating-context-menu .danger').click();
  await flush();
  check(field('.dialog-card').textContent.includes('Created role') && !field('[data-role-editor]'),
    'Delete role in the three-dot menu uses the same confirmation without opening the editor');
  field('.dialog-card [data-action="confirm"]').click();
  await flush();
  reject('ROLE_DELETE', 'Role deletion denied');
  await flush();
  check(store.getRole('created-role') && failed('Role deletion denied') && !locked(),
    'Rejected role deletion remains explicit and keeps the role');
  clearToasts();
  openRoleEditor('created-role');
  field('#btn-role-delete').click();
  await flush();
  field('.dialog-card [data-action="confirm"]').click();
  await flush();
  acknowledge('ROLE_DELETE');
  await flush();
  check(!store.getRole('created-role') && mainBackdrop() === original, 'Role deletion does not reopen or dismiss settings');
  tab('bots');
  await flush();
  check(Array.from(document.querySelectorAll('#server-bots-tab [data-settings-section]')).map((section) => section.dataset.settingsSection).join(',') ===
    'install-bot,manual-link-bot,bots', 'Bot linking keeps the URL flow first and the advanced manual section searchable');
  check(field('.bot-list-item[data-bot-id="bot-a"]').textContent.includes('Helper') &&
    !field('.bot-list-item[data-bot-id="bot-a"]').textContent.includes(t('bots.pendingIdentity')),
  'Existing offline bots keep their published read-only identity');
  bots = [botInfo({ requiredProtocolVersion: 16, lastProtocolVersion: 15 })];
  appEvents.emit('server.members_updated');
  await settle(() => document.querySelector('.bot-compatibility-warning')?.textContent ===
    t('bots.compatibilityMismatch', { previous: 15, protocol: 16 }), 'Incompatible bot SDK warning did not appear');
  check(field('.bot-compatibility-warning').getAttribute('role') === 'status', 'Persistent compatibility warning is accessible');
  bots = [botInfo({ requiredProtocolVersion: 16, lastProtocolVersion: null })];
  appEvents.emit('server.members_updated');
  await settle(() => document.querySelector('.bot-compatibility-warning')?.textContent ===
    t('bots.compatibilityUnchecked', { protocol: 16 }), 'Legacy bot compatibility must remain explicitly unchecked');
  bots = [botInfo({ requiredProtocolVersion: 16, lastProtocolVersion: 16 })];
  appEvents.emit('server.members_updated');
  await settle(() => !document.querySelector('.bot-compatibility-warning'), 'Warning did not clear after verified compatible connection');
  check(field('#manual-bot-link-panel').hidden && field('#btn-toggle-manual-link').getAttribute('aria-expanded') === 'false',
    'Manual link starts collapsed behind an advanced disclosure');
  check(!document.querySelector('#bot-name-input, #bot-profile-editor, #bot-profile-name, [data-bot-edit], [data-photo-target], [data-photo-remove]'),
    'Bot management no longer renders admin identity editors or manual name/avatar inputs');
  field('[data-bot-configure="bot-a"]').click();
  await settle(() => document.querySelector('.bot-settings-modal .bot-settings-name')?.textContent === 'Helper',
    'Bot settings did not open from the management row');
  check(document.querySelector('.bot-settings-modal .bot-settings-name')?.textContent === 'Helper',
    'Behavior settings remain reachable from bot management without exposing profile editing');
  document.querySelector('.bot-settings-modal [data-settings-close]').click();
  await flush();
  field('#btn-toggle-manual-link').click();
  check(!field('#manual-bot-link-panel').hidden && field('#btn-toggle-manual-link').getAttribute('aria-expanded') === 'true',
    'Advanced manual link can be revealed on demand');
  field('#btn-create-bot').click();
  await flush();
  check(field('.dialog-card').textContent.includes(t('botPermissions.manualPending')),
    'Manual linking explains that the token grants no unreviewed capability');
  field('.dialog-card [data-action="confirm"]').click();
  await flush();
  check(locked() && JSON.stringify(pendingRequest('BOT_CREATE').payload) === '{}',
    'Advanced manual linking sends only an empty token-reservation payload after confirmation');
  acknowledge('BOT_CREATE');
  await flush();
  const createdBot = field('.bot-list-item[data-bot-id="created-bot"]');
  check(field('#bot-token-value').textContent === 'non-secret-test-token' && createdBot.textContent.includes(t('bots.pendingIdentity')) &&
    !createdBot.textContent.includes('Bot') && field('[data-bot-configure="created-bot"]').matches(':disabled'),
  'Manual linking reveals the token once while pending bots show a generic waiting identity');
  bots = bots.map((entry) => entry.id === 'created-bot' ? {
    ...entry, name: 'Published helper', avatarUrl: 'data:image/png;base64,BB==', online: true, bound: true, profilePending: false,
  } : entry);
  appEvents.emit('server.members_updated');
  await flush();
  check(field('.bot-list-item[data-bot-id="created-bot"]').textContent.includes('Published helper') &&
    !field('.bot-list-item[data-bot-id="created-bot"]').textContent.includes(t('bots.pendingIdentity')) &&
    field('.bot-list-item[data-bot-id="created-bot"] img').src.startsWith('data:image/png;base64,BB==') &&
    !field('[data-bot-configure="created-bot"]').matches(':disabled'),
  'Pending manual links update live to the bot-provided name and avatar when the profile is published');
  field('[data-bot-revoke="created-bot"]').click();
  await flush();
  check(locked(), 'Bot revocation confirmation is tracked');
  document.querySelector('.dialog-card [data-action="confirm"]').click();
  await flush();
  acknowledge('BOT_REVOKE');
  await flush();
  check(!document.querySelector('[data-bot-configure="created-bot"]') && !locked(), 'Acknowledged unlinking updates the list');
  check(field('#bot-token-reveal').hidden && field('#bot-token-value').textContent === '',
    'Unlinking a manually linked bot takes its token off the screen');
  const beforeManifest = requests.length;
  field('#btn-install-bot').click();
  await flush();
  check(failed(t('bots.manifestUrlRequired')) && field('#bot-manifest-url').getAttribute('aria-invalid') === 'true'
    && requests.length === beforeManifest && !document.querySelector(':is(.modal-backdrop:not([data-ui-closing]), [data-modal-step]) .dialog-card'),
  'An empty manifest URL is explained in the alert toast, on the marked field, without a request');
  change('#bot-manifest-url', 'ftp://example.invalid/bot.json');
  field('#btn-install-bot').click();
  await flush();
  check(failed(t('bots.manifestUrlInvalid')) && requests.length === beforeManifest, 'A manifest URL that is not on the web is refused the same way');
  clearToasts();
  change('#bot-manifest-url', 'https://example.invalid/bot.json');
  field('#btn-install-bot').click();
  await flush();
  check(locked() && pendingRequest('BOT_INSTALL_PREVIEW').payload.manifestUrl.endsWith('bot.json'),
    'Manifest installation first requests a bound preview without creating a bot');
  acknowledge('BOT_INSTALL_PREVIEW');
  await flush();
  check(locked() && field('.bot-permission-review') &&
    ![...document.querySelectorAll('[data-bot-capability]')].some(input => input.checked),
  'Manifest review owns the operation lock and all requested capabilities start off');
  field('[data-bot-permissions-all]').click();
  field('[data-bot-capability="local_execution"]').click();
  field('[data-review-confirm]').click();
  await flush();
  check(JSON.stringify(pendingRequest('BOT_INSTALL').payload) === JSON.stringify({
    previewId: 'bot-review-preview', grantedCapabilities: ['commands', 'publish_voice'],
  }), 'Manifest installation sends exactly the reviewed subset and the server preview, never a fresh unreviewed URL');
  acknowledge('BOT_INSTALL');
  await flush();
  check(!locked() && field('#bot-manifest-url').value === '', 'Successful installation releases the guard after acknowledgement');
  change('#bot-manifest-url', 'https://example.invalid/bot.json');
  field('#btn-install-bot').click();
  await flush();
  acknowledge('BOT_INSTALL_PREVIEW');
  await flush();
  store.myPermissions = 0;
  appEvents.emit('server.updated');
  await flush();
  check(!document.querySelector('.bot-permission-review') && !locked() &&
    !requests.some(request => request.type === 'BOT_INSTALL' && !request.done),
  'Losing bot-management permission aborts review instead of allowing a late installation');
  store.myPermissions = 0xFFFFFFFF;
  appEvents.emit('server.updated');
  await flush();
  // A token already on screen: losing the permission removes it in the same tick, with no exit animation.
  tab('bots');
  await flush();
  field('#btn-create-bot').click();
  await flush();
  field('.dialog-card [data-action="confirm"]').click();
  await flush();
  acknowledge('BOT_CREATE');
  await flush();
  const tokenReveal = field('#bot-token-reveal');
  check(!tokenReveal.hidden && tokenReveal.checkVisibility() && field('#bot-token-value').textContent === 'non-secret-test-token',
    'An acknowledged manual link shows its token');
  store.myPermissions = 0;
  appEvents.emit('server.updated');
  check(tokenReveal.hidden && !tokenReveal.checkVisibility() && field('#bot-token-value').textContent === '',
    'Permission loss removes a visible token in the same tick, without waiting for any animation');
  await flush();
  // The token was revoked with the permission: the server no longer lists that bot.
  bots = bots.filter((entry) => entry.id !== 'created-bot');
  store.myPermissions = 0xFFFFFFFF;
  appEvents.emit('server.updated');
  await flush();
  field('#btn-create-bot').click();
  await flush();
  field('.dialog-card [data-action="confirm"]').click();
  await flush();
  const revokedCreate = pendingRequest('BOT_CREATE');
  store.myPermissions = 0;
  appEvents.emit('server.updated');
  await flush();
  check(field('#bot-token-reveal').hidden && field('#bot-token-value').textContent === '',
    'Permission loss with a link still pending leaves no token area');
  revokedCreate.done = true;
  revokedCreate.resolve({ bot: botInfo({ id: 'created-bot', name: 'Bot', bound: false, profilePending: true }), token: 'revoked-secret-token' });
  await flush();
  check(!locked() && field('#bot-token-value').textContent === '' && !document.querySelector('.bot-list-item[data-bot-id="created-bot"]'),
    'Revoked bot-management permission prevents late manual-link tokens and pending identities from leaking into the stale tab');
  store.myPermissions = 0xFFFFFFFF;
  appEvents.emit('server.updated');
  await flush();
  field('#btn-create-bot').click();
  await flush();
  field('.dialog-card [data-action="confirm"]').click();
  await flush();
  const pendingBotCreate = pendingRequest('BOT_CREATE');
  const previousToken = field('#bot-token-value').textContent;
  const otherBotStore = new stores.ServerStore();
  otherBotStore.setServerDetails({ ...store.serverDetails, id: 'server-bots-b', name: 'Server B' }, member('admin'));
  const otherBotClient = new network.NetworkClient();
  otherBotClient.getStatus = () => 'CONNECTED';
  otherBotClient.sendRequest = () => Promise.resolve({});
  stores.setActiveServerStore(otherBotStore);
  network.setActiveNetworkClient(otherBotClient);
  appEvents.emit('session.changed', { key: 'server-bots-b' });
  check(locked() && modal.close() === false, 'A pending manual link still owns the dismissal lock during session replacement');
  pendingBotCreate.done = true;
  pendingBotCreate.resolve({ bot: botInfo({ id: 'created-bot', name: 'Bot', bound: false, profilePending: true }), token: 'late-secret-token' });
  await flush();
  check(!locked() && field('#bot-token-value').textContent === previousToken &&
    !document.querySelector('.bot-list-item[data-bot-id="created-bot"]'),
    'A replaced view cannot leak a late manual-link token or apply its stale pending identity');
  check(!requests.some((request) => request.type === 'BOT_UPDATE_PROFILE'),
    'No admin bot-management path sends BOT_UPDATE_PROFILE anymore');
  bots = bots.filter((entry) => entry.id !== 'created-bot');
  check(modal.close() === true && !mainBackdrop(), 'The stale manual-link view can close after its acknowledgement settles');
  stores.setActiveServerStore(store);
  network.setActiveNetworkClient(client);
  otherBotClient.dispose();
  modal.open('notifications');
  await flush();
  check(!field('#select-server-chat-sound') && !!field('#input-delete-undo'),
    'The server settings hold only server rules: the personal message sound lives in the server menus');
  const { settingsStore } = await import('/stores/settingsStore.ts');
  settingsStore.setServerChatSoundOverride('server-a', 'none');
  const peer = document.createElement('iframe');
  peer.src = 'about:blank';
  document.body.appendChild(peer);
  const peerWindow = peer.contentWindow;
  check(peerWindow !== null, 'A separate same-origin window is available for storage-event regression');
  let refreshes = 0;
  const offSettings = appEvents.on('settings.updated', () => { refreshes++; });
  const waitForStorage = async (mutate) => {
    let handle;
    let listener;
    const received = new Promise((resolve, reject) => {
      listener = () => resolve();
      window.addEventListener('storage', listener, { once: true });
      handle = setTimeout(() => reject(new Error('Missing cross-window storage event')), 3000);
    });
    try {
      mutate();
      await received;
      await flush();
    } finally {
      clearTimeout(handle);
      window.removeEventListener('storage', listener);
    }
  };
  try {
    const external = JSON.parse(localStorage.getItem('monky_settings'));
    external.chatSoundServerOverrides['server-a'] = 'mentions';
    await waitForStorage(() => peerWindow.localStorage.setItem('monky_settings', JSON.stringify(external)));
    check(refreshes === 1 && settingsStore.getServerChatSoundOverride('server-a') === 'mentions', 'An actual external-window localStorage update rehydrates the local preference');
    await waitForStorage(() => peerWindow.localStorage.setItem('unrelated-test-setting', 'ignored'));
    check(refreshes === 1, 'Unrelated storage keys do not reload settings');
    await waitForStorage(() => peerWindow.sessionStorage.setItem('monky_settings', '{}'));
    check(refreshes === 1 && settingsStore.getServerChatSoundOverride('server-a') === 'mentions', 'Session storage cannot overwrite the local preference');
    await waitForStorage(() => peerWindow.localStorage.removeItem('monky_settings'));
    check(refreshes === 2 && settingsStore.getServerChatSoundOverride('server-a') === 'inherit', 'Removing the settings in another window restores inherited server sound');
    await waitForStorage(() => peerWindow.localStorage.setItem('monky_settings', JSON.stringify(external)));
    await waitForStorage(() => peerWindow.localStorage.clear());
    check(refreshes === 4 && settingsStore.getServerChatSoundOverride('server-a') === 'inherit' && !locked(), 'A real external clear also refreshes without a feedback loop or pending lock');
  } finally {
    offSettings();
    peer.remove();
  }
  tab('general');
  store.ownerId = 'other';
  store.myPermissions = 2;
  appEvents.emit('server.updated');
  check(!field('[data-tab="roles"]').hidden && !field('#checkbox-show-role-badges').matches(':disabled') &&
    field('#btn-role-create-new').matches(':disabled'), 'Server managers can change server-wide badges without being granted role management');
  store.myPermissions = 4;
  appEvents.emit('server.updated');
  check(field('#checkbox-show-role-badges').matches(':disabled') && !field('#btn-role-create-new').matches(':disabled'),
    'Role management does not grant server-wide settings permission');
  tab('members');
  check(!field('[data-tab="members"]').hidden && !bansSection().hidden && bansSection().checkVisibility()
    && field('#btn-identity-bans').disabled && bansReason().textContent === t('identity.bansNoPermission'),
    'Without Manage server the bans card stays visible, its button disabled with the missing permission in place');
  tab('roles');
  field('[data-role-menu="editors"]').click();
  check(field('.floating-context-menu .danger').disabled, 'The menu preserves protection of auto-assigned roles for non-owners');
  field('.floating-context-menu [role="menuitem"]').click();
  check(field('#btn-role-delete').disabled, 'General uses the same role-deletion protection as the menu');
  field('[data-role-editor-tab="members"]').click();
  field('#btn-role-add-members').click();
  await flush();
  check(field('[data-role-member-picker]'), 'A role manager can open both role dialogs without managing server settings');
  store.myPermissions = 0;
  appEvents.emit('server.updated');
  check(!field('[data-role-editor]') && !field('[data-role-member-picker]') && !mainBackdrop().inert,
    'Permission revocation immediately retires both dialogs and restores settings');
  check(field('#input-server-name').matches(':disabled') && field('[data-tab="bots"]').hidden, 'Permission changes immediately disable management controls');
  store.ownerId = 'admin';
  store.myPermissions = 0xFFFFFFFF;
  appEvents.emit('server.updated');
  check(!field('#input-server-name').matches(':disabled'), 'Restored permission enables corrections without reopening');
  change('#input-server-name', 'Old session update');
  change('#input-attach-file-mb', '15');
  await flush();
  tab('roles');
  openRoleEditor('editors');
  field('[data-role-editor-tab="members"]').click();
  field('#btn-role-add-members').click();
  await flush();
  const otherStore = new stores.ServerStore();
  otherStore.setServerDetails({ ...store.serverDetails, id: 'server-b', name: 'Server B' }, member('admin'));
  const otherClient = new network.NetworkClient();
  otherClient.getStatus = () => 'CONNECTED';
  let wrongRequests = 0;
  otherClient.sendRequest = () => { wrongRequests++; return Promise.resolve({}); };
  stores.setActiveServerStore(otherStore);
  network.setActiveNetworkClient(otherClient);
  appEvents.emit('session.changed', { key: 'server-b' });
  check(!field('[data-role-editor]') && !field('[data-role-member-picker]'), 'Session changes immediately remove role dialogs with no stale controls');
  check(locked() && modal.close() === false, 'Session switching cannot dismiss an operation still awaiting its original server');
  acknowledge('SERVER_UPDATE_SETTINGS');
  await flush();
  check(!locked() && wrongRequests === 0 && otherStore.serverDetails.name === 'Server B', 'Queued edits never leak into another session');
  check(!requests.some((entry) => !entry.done), 'All submitted operations were explicitly settled');
  check(modal.close() === true && !mainBackdrop(), 'The modal can close after stale operations settle');
  stores.setActiveServerStore(store);
  network.setActiveNetworkClient(client);
  modal.open();
  change('#input-server-name', 'Interrupted edit');
  await flush();
  client.getStatus = () => 'RECONNECTING';
  appEvents.emit('network.status', 'RECONNECTING');
  reject('SERVER_UPDATE_SETTINGS', 'Connection closed');
  await flush();
  check(!locked() && field('#input-server-name').matches(':disabled'), 'Disconnect rejection releases pending work without enabling stale edits');
  client.getStatus = () => 'CONNECTED';
  appEvents.emit('network.connected');
  check(field('#input-server-name').matches(':disabled'), 'A reconnect does not revive the old editing session');
  modal.open();
  check(!field('#input-server-name').matches(':disabled') && field('#input-server-name').value === store.serverDetails.name, 'Reopening after reconnect uses newly persisted truth');
  modal.close();
  check(listenerCount() === initialListeners, 'Closing removes every modal-owned EventBus subscription after retries and reconnects');
  store.serverDetails.serverVersion = null;
  modal.open();
  check(!field('#server-settings-version') &&
    field('#server-settings-version-unavailable').textContent === t('serverSettings.serverVersionUnavailable'),
  'Missing server metadata is explicit and never replaced with the local app version');
  modal.close();
  community.dispose();
  sessionManager.getActive = originalGetActive;
  client.dispose();
  otherClient.dispose();
  return checks;
}
