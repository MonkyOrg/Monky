const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const clientRoot = path.resolve(__dirname, '..');

// Server sound packs (server-sound-pack): Monky sounds by default, the offer of a server's sounds, the checks before a
// pack sound is used, the person's own sounds first, and both settings screens, over real files served by HTTP.
if (!process.versions.electron) {
  const profile = path.join(clientRoot, 'dist-test', `server-sound-pack-profile-${process.pid}`);
  fs.mkdirSync(profile, { recursive: true });
  const env = { ...process.env, MONKY_SOUND_PACK_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename], { cwd: clientRoot, env, stdio: 'inherit' });
  const cleanup = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  child.once('error', (error) => { console.error(error); cleanup(); process.exitCode = 1; });
  child.once('exit', (code) => { cleanup(); process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', process.env.MONKY_SOUND_PACK_PROFILE);
  app.on('window-all-closed', () => {});
  let vite, window, timeout, sounds;
  const finish = async (code) => {
    clearTimeout(timeout);
    if (window && !window.isDestroyed()) window.destroy();
    await vite?.close();
    sounds?.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    timeout = setTimeout(() => { console.error('Server sound pack smoke timed out'); void finish(1); }, 90_000);
    const files = new Map();
    const pack = {};
    for (const [name, seconds, amplitude] of [['quiet', 0.3, 0.05], ['loud', 0.3, 0.95], ['long', 6, 0.05], ['late', 0.2, 0.05], ['huge', 70, 0.05]]) {
      const bytes = wav(seconds, amplitude);
      const url = `/server-sounds/${crypto.createHash('sha256').update(bytes).digest('hex')}.wav`;
      files.set(url, bytes);
      pack[name] = { url, mimeType: 'audio/wav', sizeBytes: bytes.length, dataUrl: `data:audio/wav;base64,${bytes.toString('base64')}` };
    }
    let latePublished = false;
    sounds = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.url === '/__publish_late') { latePublished = true; res.writeHead(204).end(); return; }
      const bytes = files.get(req.url);
      if (!bytes || (req.url === pack.late.url && !latePublished)) { res.writeHead(bytes ? 503 : 404).end(); return; }
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': bytes.length }).end(bytes);
    });
    await new Promise((resolve) => sounds.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${sounds.address().port}`;

    const { createServer } = await import('vite');
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'),
      logLevel: 'error',
      cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
      plugins: [{ name: 'server-sound-pack-fixture', configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url !== '/__server_sound_pack__') return next();
          res.setHeader('Content-Type', 'text/html');
          res.end(`<!doctype html><html><head>
            <link rel="stylesheet" href="/styles/fonts.css">
            <link rel="stylesheet" href="/styles/theme.css">
            </head><body><div id="app"></div></body></html>`);
        });
      } }],
    });
    const httpServer = vite.httpServer;
    await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', () => { httpServer.removeListener('error', reject); resolve(); });
    });
    window = new BrowserWindow({
      show: false, width: 1280, height: 800, useContentSize: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true, autoplayPolicy: 'no-user-gesture-required' },
    });
    window.webContents.on('console-message', (_event, level, message) => { if (level >= 3) console.error(`[renderer] ${message}`); });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await window.loadURL(`http://127.0.0.1:${httpServer.address().port}/__server_sound_pack__`);
    const checks = await window.webContents.executeJavaScript(
      `(${runServerSoundPackSmoke.toString()})(${JSON.stringify({ base, pack })}).catch((error) => { throw new Error(error.stack); })`, true);
    console.log(`Server sound pack DOM smoke: ${checks} checks passed`);
    await finish(0);
  }).catch(async (error) => { console.error('Server sound pack DOM smoke failed', error); await finish(1); });
}

/** A mono 16-bit WAV: a sine at `amplitude` of full scale, `seconds` long. */
function wav(seconds, amplitude) {
  const rate = 8000;
  const samples = Math.round(seconds * rate);
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF', 0, 'ascii');
  bytes.writeUInt32LE(36 + samples * 2, 4);
  bytes.write('WAVEfmt ', 8, 'ascii');
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36, 'ascii');
  bytes.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) {
    bytes.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * index / rate) * amplitude * 32767), 44 + index * 2);
  }
  return bytes;
}

async function runServerSoundPackSmoke({ base, pack }) {
  const [{ settingsStore: settings }, { serverStore: server }, { sessionManager }, { soundEffects }, { serverSoundPack },
    { appEvents }, { setLanguage, t }, { NotificationsTab }, { ServerSoundsTab }, { ServerSettingsOperations },
    { serverSoundPackOffer, ServerSoundPackOffer }, { bindServerStateEvents }] = await Promise.all([
    import('/stores/settingsStore.ts'), import('/stores/serverStore.ts'), import('/core/SessionManager.ts'),
    import('/core/SoundEffects.ts'), import('/core/serverSoundPack.ts'), import('/core/EventBus.ts'), import('/i18n/index.ts'),
    import('/views/settings/tabs/NotificationsTab.ts'), import('/views/serverSettings/tabs/ServerSoundsTab.ts'),
    import('/views/serverSettings/ServerSettingsOperations.ts'), import('/core/serverSoundPackOffer.ts'), import('/core/serverStateEvents.ts'),
  ]);
  setLanguage('pt-BR');
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  const until = async (condition, message) => {
    const deadline = performance.now() + 10_000;
    while (!condition()) {
      if (performance.now() > deadline) throw new Error(`Timed out: ${message}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const playing = (key) => soundEffects['playing'][key];
  const cache = serverSoundPack['cache'];
  const entry = ({ url, mimeType, sizeBytes }) => ({ url, mimeType, sizeBytes });

  const decoded = [];
  const decode = OfflineAudioContext.prototype.decodeAudioData;
  OfflineAudioContext.prototype.decodeAudioData = function (bytes, ...rest) {
    decoded.push(bytes.byteLength);
    return decode.call(this, bytes, ...rest);
  };
  Object.assign(settings, { serverSoundPackMode: 'off', serverSoundPackPinned: null, serverSoundPackOfferMuted: [], customSounds: {} });
  soundEffects.init();
  sessionManager.install();
  bindServerStateEvents({ reconnect: { settingsUpdated() {} } });
  const self = { id: 'self', sessionId: 'self-s', clientId: 'self-c', nickname: 'Self', status: 'ONLINE', joinedAt: 1 };
  const join = (host, port, name, soundPack) => {
    const session = sessionManager.create(host, port, 'Self');
    sessionManager.activate(session.key);
    session.client.getStatus = () => 'CONNECTED';
    session.client.getHttpBaseUrl = () => base;
    server.setServerDetails({
      id: `${host}-id`, name, createdAt: 1, maxUsers: 10, voiceStates: {}, channels: [], members: [self], knownMembers: [self],
      roles: [], userRoles: [], myPermissions: 2147483647, ownerId: self.id, soundPack, iconUrl: `/avatars/${host}.png`,
      protocol: { version: 41, minimumVersion: 35, features: ['server-sound-pack'] },
    }, self);
    return session;
  };
  const toast = () => document.querySelector('.chat-copy-toast:not([data-ui-closing])');
  const answer = async (index) => {
    toast().querySelectorAll('[data-toast-action]')[index].click();
    await flush();
  };
  const friends = join('friends.test', 7001, 'Amigos', {
    join_voice: entry(pack.quiet), mic_mute: entry(pack.loud), leave_voice: entry(pack.long), deafen: entry(pack.late),
    attention: { url: pack.huge.url, mimeType: 'audio/wav', sizeBytes: 1024 },
  });
  serverSoundPack.start();
  await flush();

  // Monky's own sounds by default, even on a server that has its own.
  check(serverSoundPack.soundUrl('join_voice') === null && cache['entries'].size === 0, 'Monky sounds by default, nothing fetched');
  soundEffects.play('join_voice');
  check(!playing('join_voice')?.src.startsWith('blob:'), 'the app default plays on a server with its own sounds');

  // Connecting to it offers its sounds, once per app run.
  serverSoundPackOffer.consider(friends.key);
  check(toast()?.textContent.includes(t('serverSounds.offerTitle', { name: 'Amigos' }))
    && toast().textContent.includes(t('serverSounds.offerMessage')), 'the offer names the server and where to change it later');
  check([...toast().querySelectorAll('[data-toast-action]')].map((button) => button.textContent).join('|')
    === [t('serverSounds.offerUse'), t('serverSounds.offerLater'), t('serverSounds.offerNever')].join('|'), 'use, not now, never again');
  await answer(0);
  check(settings.serverSoundPackMode === 'pinned' && settings.serverSoundPackPinned?.sessionKey === friends.key
    && settings.serverSoundPackPinned.serverName === 'Amigos', 'using them chooses that server');
  serverSoundPackOffer.consider(friends.key);
  check(!toast()?.textContent.includes(t('serverSounds.offerMessage')), 'sounds in use are not offered again');

  await until(() => cache.ready(base + pack.quiet.url) && cache.ready(base + pack.loud.url)
    && cache['entries'].get(base + pack.long.url)?.state === 'invalid' && cache['entries'].get(base + pack.huge.url)?.state === 'invalid'
    && cache['entries'].get(base + pack.late.url)?.state === 'unreachable', 'the chosen pack loads');
  check(!decoded.includes(pack.long.sizeBytes), 'a sound longer than allowed is refused by its header, never decoded');
  check(!decoded.includes(pack.huge.sizeBytes), 'a body past 1 MB is refused while it arrives, whatever the pack said');
  soundEffects.play('deafen');
  check(!playing('deafen')?.src.startsWith('blob:'), 'a sound that could not be reached plays the app default meanwhile');
  await fetch(`${base}/__publish_late`);
  serverSoundPack['refresh']();
  await until(() => cache.ready(base + pack.late.url), 'a sound that could not be reached is fetched again when wanted again');

  // The chosen pack plays, checked first: a sound too long is left out, a loud one turned down.
  check(serverSoundPack.soundUrl('join_voice') === base + pack.quiet.url, 'the chosen server gives its pack');
  soundEffects.play('join_voice');
  check(playing('join_voice')?.src.startsWith('blob:'), 'a pack sound plays from what was loaded, never fetched when it should sound');
  check(Math.abs(playing('join_voice').volume - 0.6) < 0.001, 'a quiet pack sound keeps the cue volume');
  soundEffects.play('mic_mute');
  check(playing('mic_mute').volume < 0.15, 'a loud pack sound is turned down for everyone');
  soundEffects.play('leave_voice');
  check(!playing('leave_voice')?.src.startsWith('blob:'), 'a pack sound longer than allowed plays the app default instead');
  soundEffects.play('undeafen');
  check(!playing('undeafen')?.src.startsWith('blob:'), 'a sound the server left out plays the app default');

  // The person's own sound always comes first.
  settings.customSounds = { join_voice: pack.quiet.dataUrl };
  soundEffects.reloadSound('join_voice', pack.quiet.dataUrl);
  soundEffects.play('join_voice');
  check(playing('join_voice').src.startsWith('data:'), 'a custom sound outranks the server pack');
  settings.customSounds = {};
  soundEffects.reloadSound('join_voice');

  // Other servers: the chosen one keeps playing; "not now" lasts the app run, "never again" that server for good.
  const work = join('work.test', 7002, 'Trabalho', {});
  await flush();
  check(serverSoundPack.soundUrl('join_voice') === base + pack.quiet.url, 'the chosen server plays on another server');
  serverSoundPackOffer.consider(work.key);
  check(!toast()?.textContent.includes(t('serverSounds.offerMessage')), 'a server without sounds of its own offers nothing');
  const club = join('club.test', 7003, 'Clube', { join_voice: entry(pack.loud) });
  const band = join('band.test', 7004, 'Banda', { join_voice: entry(pack.loud) });
  serverSoundPackOffer.consider(club.key);
  await answer(2);
  serverSoundPackOffer.consider(band.key);
  await answer(1);
  check(settings.serverSoundPackOfferMuted.join() === 'club.test-id' && settings.serverSoundPackPinned.sessionKey === friends.key,
    'never again is kept for that server, and neither answer changes the sounds');
  serverSoundPackOffer.consider(band.key);
  check(!toast()?.textContent.includes('Banda'), 'not now is not asked again while the app is open');
  const nextRun = new ServerSoundPackOffer();
  nextRun.consider(club.key);
  check(!toast()?.textContent.includes('Clube'), 'never again holds after the app opens again');
  nextRun.consider(band.key);
  check(toast()?.textContent.includes(t('serverSounds.offerTitle', { name: 'Banda' })), 'not now asks again once the app opens again');
  toast().querySelector('.chat-copy-toast-close').click();
  sessionManager.remove(club.key);
  sessionManager.remove(band.key);

  // A change of the pack reaches the store of its server and plays from then on.
  sessionManager.activate(friends.key);
  appEvents.emit('message.SERVER_SOUND_PACK_UPDATED', { soundPack: { ...server.serverDetails.soundPack, join_voice: entry(pack.loud) } });
  appEvents.emit('message.SERVER_SOUND_PACK_UPDATED', { soundPack: { join_voice: { url: '/avatars/x.png', mimeType: 'audio/wav', sizeBytes: 1 } } });
  await flush();
  check(server.serverDetails.soundPack.join_voice.url === pack.loud.url, 'an update applies, and one that is not a pack is ignored');
  check(serverSoundPack.soundUrl('join_voice') === base + pack.loud.url, 'the updated pack plays');

  // The settings: the two choices, the chosen server and what comes from it now.
  const container = document.getElementById('app');
  const tab = new NotificationsTab();
  container.innerHTML = tab.renderHtml();
  tab.attachEvents(container);
  const cards = [...container.querySelectorAll('[data-sound-pack-mode]')];
  check(cards.map((card) => card.dataset.soundPackMode).join() === 'off,pinned'
    && cards[1].getAttribute('aria-pressed') === 'true', 'Monky sounds or one server, the chosen one pressed');
  check(!container.querySelector('input[type="radio"], input[type="checkbox"]:not([role="switch"])'), 'no native radio or checkbox');
  check(!container.querySelector('[data-server-sound-badge="join_voice"]').hidden, 'a sound from the server is marked so');
  check(container.querySelector('[data-server-sound-badge="mic_unmute"]').hidden, 'a sound the server left out is not');
  const select = container.querySelector('#select-server-sound-pack');
  check(!container.querySelector('#server-sound-pack-server').hidden && select.value === friends.key, 'the chosen server is selected');
  check([...select.options].map((option) => option.textContent).join(',') === 'Amigos,Trabalho', 'the connected servers can be chosen');
  check([...select.options].every((option) => option.dataset.initial === option.textContent[0]
    && option.dataset.image === `${base}/avatars/${option.textContent === 'Amigos' ? 'friends' : 'work'}.test.png`),
    'each server is listed with its picture over its initial');
  const fieldPicture = () => container.querySelector('[data-server-sound-pack-field] > .initial-picture');
  check(fieldPicture()?.querySelector('img')?.getAttribute('src') === `${base}/avatars/friends.test.png`
    && fieldPicture().textContent === 'A', 'the closed field shows the chosen server picture');

  cards[0].click();
  await flush();
  check(settings.serverSoundPackMode === 'off' && serverSoundPack.soundUrl('mic_mute') === null, 'Monky sounds again');
  check(container.querySelector('[data-server-sound-badge="join_voice"]').hidden, 'and nothing is marked as from the server');
  sessionManager.activate(work.key);
  await flush();
  cards[1].click();
  await flush();
  check(settings.serverSoundPackMode === 'pinned' && settings.serverSoundPackPinned.sessionKey === friends.key,
    'choosing a server again brings back the one chosen before');
  sessionManager.remove(friends.key);
  await flush();
  check(serverSoundPack.soundUrl('mic_mute') === base + pack.loud.url, 'it still plays while not connected, as last seen');
  check([...select.options].some((option) => option.value === friends.key), 'and stays in the list while away');
  select.value = work.key;
  select.dispatchEvent(new Event('change'));
  await flush();
  check(settings.serverSoundPackPinned.sessionKey === work.key && serverSoundPack.soundUrl('mic_mute') === null,
    'choosing another server in the list plays its sounds');
  tab.cleanup();

  // The server's own screen: each sound, its preview, a new file and the way back.
  server.setSoundPack({ join_voice: entry(pack.quiet) });
  const soundsTab = new ServerSoundsTab();
  container.innerHTML = soundsTab.renderHtml();
  check(container.querySelectorAll('[data-server-sound]').length === 13, 'every app sound is listed');
  const card = (key) => container.querySelector(`[data-server-sound="${key}"]`);
  check(card('join_voice').querySelector('[data-server-sound-status]').textContent === t('serverSounds.fromServer'),
    'a replaced sound says it is the server one');
  check(!card('join_voice').querySelector('[data-server-sound-action="remove"]').disabled
    && card('ptt_press').querySelector('[data-server-sound-action="remove"]').disabled, 'only a replaced sound can go back');
  const sent = [];
  const failures = [];
  const operations = new ServerSettingsOperations({
    validate() {}, changed() {}, errorMessage: (error) => error.message, failed: (failure) => failures.push(failure),
  });
  const context = {
    client: work.client, store: server, operations, isCurrent: () => true, assertAllowed() {},
    request: async (message) => { sent.push(message); return {}; },
  };
  const abort = new AbortController();
  soundsTab.attach(container, context, abort.signal);
  let picked = pack.quiet.dataUrl;
  window.api = { selectSoundFile: async () => picked };
  card('ptt_press').querySelector('[data-server-sound-action="upload"]').click();
  await until(() => sent.length === 1, 'the chosen file is sent');
  check(sent[0][0] === 'SERVER_SOUND_SET' && sent[0][1].sound === 'ptt_press' && sent[0][1].mimeType === 'audio/wav'
    && sent[0][1].audioBase64 === pack.quiet.dataUrl.split(',')[1], 'the file goes with the type its bytes show');
  picked = pack.long.dataUrl;
  card('ptt_press').querySelector('[data-server-sound-action="upload"]').click();
  await until(() => failures.length === 1, 'a file too long is refused');
  check(sent.length === 1 && failures[0].message === t('serverSounds.invalidFile'), 'before anything is sent, with the reason');
  card('join_voice').querySelector('[data-server-sound-action="remove"]').click();
  await until(() => sent.length === 2, 'going back to the default is sent');
  check(sent[1][0] === 'SERVER_SOUND_REMOVE' && sent[1][1].sound === 'join_voice', 'for that sound only');
  server.setSoundPack({});
  soundsTab.refreshState(container, context);
  check(card('join_voice').querySelector('[data-server-sound-status]').textContent === t('serverSounds.appDefault')
    && card('join_voice').querySelector('[data-server-sound-action="remove"]').disabled, 'the screen follows the pack');
  abort.abort();
  serverSoundPack.dispose();
  return checks;
}
