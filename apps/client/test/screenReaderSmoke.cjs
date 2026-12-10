const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

/**
 * What a screen reader hears (Accessibility tab): a message from someone else
 * and a person joining the call reach a live region that Chromium exposes in
 * its accessibility tree, the one NVDA, Narrator and VoiceOver read. The
 * switches of the tab silence them.
 */
const clientRoot = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const profile = path.join(clientRoot, 'dist-test', `screen-reader-profile-${process.pid}`);
  fs.mkdirSync(profile, { recursive: true });
  const env = { ...process.env, MONKY_SCREEN_READER_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename], { cwd: clientRoot, env, stdio: 'inherit' });
  const cleanup = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  child.once('error', (error) => { console.error(error); cleanup(); process.exitCode = 1; });
  child.once('exit', (code) => { cleanup(); process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', process.env.MONKY_SCREEN_READER_PROFILE);
  app.on('window-all-closed', () => {});
  let vite;
  let window;
  let timeout;
  const finish = async (code) => {
    clearTimeout(timeout);
    if (window && !window.isDestroyed()) window.destroy();
    if (vite) await vite.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    const { createServer } = await import('vite');
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'),
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
      plugins: [{
        name: 'screen-reader-fixture',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url !== '/__screen_reader__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><html lang="pt-BR"><head><link rel="stylesheet" href="/styles/theme.css"></head><body></body></html>');
          });
        },
      }],
    });
    const httpServer = vite.httpServer;
    if (!httpServer) throw new Error('Missing Vite HTTP server');
    await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', () => { httpServer.removeListener('error', reject); resolve(); });
    });
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Missing Vite listener');
    window = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    timeout = setTimeout(() => { console.error('Screen reader smoke timed out'); void finish(1); }, 45_000);
    await window.loadURL(`http://127.0.0.1:${address.port}/__screen_reader__`);
    const devtools = window.webContents.debugger;
    devtools.attach('1.3');
    // A hidden window has no focus; the conversation on screen is read only in a focused one.
    await devtools.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await devtools.sendCommand('Accessibility.enable');
    /** The live regions as the accessibility tree has them: role, politeness and the words in them. */
    const liveRegions = async () => {
      const { nodes } = await devtools.sendCommand('Accessibility.getFullAXTree');
      const byId = new Map(nodes.map(node => [node.nodeId, node]));
      // The words of a region are its static text, as a screen reader reads them.
      const text = (node) => (node.role?.value === 'StaticText' ? [node.name?.value]
        : (node.childIds ?? []).map(id => byId.get(id)).filter(Boolean).map(text)).filter(Boolean).join(' ').trim();
      return nodes.filter(node => node.properties?.some(property => property.name === 'live'))
        .map(node => ({
          role: node.role?.value,
          live: node.properties.find(property => property.name === 'live').value.value,
          text: text(node),
        }));
    };
    const step = async (name) => {
      const result = await window.webContents.executeJavaScript(`window.screenReaderStep(${JSON.stringify(name)})`, true);
      await new Promise(resolve => setTimeout(resolve, 250));
      return result;
    };
    await window.webContents.executeJavaScript(`(${setupFixture.toString()})()`, true);
    const checks = [];
    const check = (condition, message) => { if (!condition) throw new Error(message); checks.push(message); };
    const polite = async () => (await liveRegions()).find(region => region.role === 'status' && region.live === 'polite');

    check((await polite())?.text === '', 'The polite live region is in the tree, empty, before anything is said');
    await step('message');
    check((await polite())?.text === 'Nina: Bom dia, pessoal', `A message in the open conversation is read with its author: ${JSON.stringify(await polite())}`);
    await step('long-message');
    const long = (await polite())?.text ?? '';
    check(long.startsWith('Nina: ') && long.endsWith('…') && long.length < 300, 'A long message is cut instead of read whole');
    await step('mention-elsewhere');
    check((await polite())?.text === 'Nina mencionou você em planejamento', 'A mention in another channel says who and where');
    await step('own-message');
    check((await polite())?.text === 'Nina mencionou você em planejamento', 'Your own messages are not read back to you');
    await step('joined');
    check((await polite())?.text === 'Rafa entrou na chamada', 'Someone joining the call is announced');
    await step('messages-off');
    check((await polite())?.text === 'Rafa entrou na chamada', 'With "Ler mensagens novas" off, messages are not read');
    await step('calls-off');
    check((await polite())?.text === 'Rafa entrou na chamada', 'With "Ler o que acontece na chamada" off, the call is not announced');
    await step('restore');
    console.log(`Screen reader smoke: ${checks.length} checks passed`);
    await finish(0);
  }).catch(async (error) => { console.error(error); await finish(1); });
}

async function setupFixture() {
  const [{ appEvents }, servers, participants, { settingsStore: settings }, { soundEffects: sounds },
    { networkClient: network }, language, { bindChatEvents }, { bindAccessibility }, { announceCallEvent }] = await Promise.all([
    import('/core/EventBus.ts'), import('/stores/serverStore.ts'), import('/core/ParticipantManager.ts'),
    import('/stores/settingsStore.ts'), import('/core/SoundEffects.ts'), import('/core/NetworkClient.ts'),
    import('/i18n/index.ts'), import('/core/chatEvents.ts'), import('/core/accessibility.ts'),
    import('/core/screenReaderAnnouncements.ts'),
  ]);
  language.setLanguage('pt-BR');
  sounds.play = () => {};
  settings.save = () => {};
  network.send = () => {};
  const server = servers.createServerStore();
  const manager = participants.createParticipantManager();
  servers.setActiveServerStore(server);
  participants.setActiveParticipantManager(manager);
  const me = { id: 'me', sessionId: 'me-session', clientId: 'me-client', nickname: 'Marina', status: 'ONLINE', joinedAt: 1 };
  const nina = { ...me, id: 'nina', sessionId: 'nina-session', clientId: 'nina-client', nickname: 'Nina' };
  const rafa = { ...me, id: 'rafa', sessionId: 'rafa-session', clientId: 'rafa-client', nickname: 'Rafa' };
  const channel = (id, name, type = 'TEXT') => ({ id, serverId: 'server', name, type, position: 0, createdAt: 1, isPrivate: false, allowedRoleIds: [] });
  server.setServerDetails({
    id: 'server', name: 'Leitor', createdAt: 1, maxUsers: 10, voiceStates: {},
    channels: [channel('geral', 'geral'), channel('planejamento', 'planejamento'), channel('sala', 'sala', 'VOICE')],
    members: [me, nina, rafa], roles: [], userRoles: [], ownerId: 'me', myPermissions: 0xffffffff,
  }, me);
  manager.addUser(rafa);
  bindAccessibility();
  bindChatEvents({ isViewingTextChannel: channelId => channelId === 'geral' });
  const say = (channelId, content, from = nina) => appEvents.emit('message.CHAT_MESSAGE', {
    id: crypto.randomUUID(), channelId, userId: from.id, userNickname: from.nickname, content, createdAt: Date.now(),
  });
  const original = { ...settings.accessibility };
  window.screenReaderStep = (name) => {
    if (name === 'message') say('geral', 'Bom dia, pessoal');
    else if (name === 'long-message') say('geral', 'longa '.repeat(100));
    else if (name === 'mention-elsewhere') say('planejamento', 'Oi @Marina, vem ver isso');
    else if (name === 'own-message') say('geral', 'Mensagem minha', me);
    else if (name === 'joined') announceCallEvent('joined', 'rafa-session');
    else if (name === 'messages-off') { settings.setAccessibility({ announceMessages: false }); say('geral', 'Não leia'); }
    else if (name === 'calls-off') { settings.setAccessibility({ announceCalls: false }); announceCallEvent('left', 'rafa-session'); }
    else if (name === 'restore') settings.setAccessibility(original);
    return true;
  };
}
