const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const clientRoot = path.resolve(__dirname, '..');

// Until the reader opens it, a hidden message only leaves its pictures in the
// page, blurred and at their own size: no word or file name of it, in channels,
// direct messages and forum lists; the composer only sends hidden what was
// marked, and forgets the mark once it went out. The same views also take dropped
// photos and videos, which show in the composer before they are sent.
// MONKY_CONCEAL_CAPTURE=<folder> also saves pictures of each surface.
if (!process.versions.electron) {
  const profile = path.join(clientRoot, 'dist-test', `message-conceal-profile-${process.pid}`);
  fs.mkdirSync(profile, { recursive: true });
  const env = { ...process.env, MONKY_CONCEAL_PROFILE: profile, MONKY_HOME: path.join(profile, 'monky-home') };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename, `--user-data-dir=${profile}`], { cwd: clientRoot, env, stdio: 'inherit' });
  const cleanup = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  child.once('error', error => { console.error(error); cleanup(); process.exitCode = 1; });
  child.once('exit', code => { cleanup(); process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow, Menu } = require('electron');
  app.setPath('userData', process.env.MONKY_CONCEAL_PROFILE);
  app.on('window-all-closed', () => {});
  let vite;
  const held = [];
  let window;
  let timeout;
  const finish = async code => {
    clearTimeout(timeout);
    if (window && !window.isDestroyed()) window.destroy();
    await vite?.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    timeout = setTimeout(() => { console.error('Message conceal smoke timed out'); void finish(1); }, 180_000);
    const { createServer } = await import('vite');
    const styles = ['fonts', 'theme', 'dropdowns', 'footerControls', 'messageEditing', 'community', 'responsive']
      .map(name => `<link rel="stylesheet" href="/styles/${name}.css">`).join('');
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'),
      cacheDir: path.join(process.env.MONKY_CONCEAL_PROFILE, 'vite-cache'),
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
      plugins: [{
        name: 'message-conceal-fixture',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url.includes('song.mp3')) {
              const wav = Buffer.alloc(44 + 160_000, 128);
              wav.write('RIFF', 0, 'latin1');
              wav.writeUInt32LE(wav.length - 8, 4);
              wav.write('WAVEfmt ', 8, 'latin1');
              for (const [at, value] of [[16, 16], [24, 8000], [28, 8000], [40, 160_000]]) wav.writeUInt32LE(value, at);
              for (const [at, value] of [[20, 1], [22, 1], [32, 1], [34, 8]]) wav.writeUInt16LE(value, at);
              wav.write('data', 36, 'latin1');
              response.setHeader('Content-Type', 'audio/wav');
              response.end(wav);
              return;
            }
            const picture = /^\/attachments\/[\w-]*?(\d+)x(\d+)$/.exec(request.url);
            if (picture) {
              const [, width, height] = picture;
              response.setHeader('Content-Type', 'image/svg+xml');
              response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice">
                <rect width="400" height="300" fill="#38bdf8"/><circle cx="320" cy="60" r="34" fill="#fde047"/><path d="M0 300V210L130 90l90 90 60-50 120 110v60z" fill="#166534"/>
                <text x="30" y="270" font-size="44" font-family="sans-serif" font-weight="700" fill="#fff">HE DIES</text></svg>`);
              return;
            }
            if (request.method === 'POST' && request.url.startsWith('/attachments?')) {
              request.resume();
              const name = new URL(request.url, 'http://local').searchParams.get('name');
              const answer = () => {
                response.setHeader('Content-Type', 'application/json');
                response.end(JSON.stringify({ id: name }));
              };
              // A slow file is only stored once the test says so.
              request.on('end', () => { if (name.startsWith('slow-')) held.push(answer); else answer(); });
              return;
            }
            if (request.url === '/__finish_uploads__') {
              for (const answer of held.splice(0)) answer();
              response.end();
              return;
            }
            if (request.url !== '/__message_conceal_smoke__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end(`<!doctype html><html><head><meta charset="utf-8">${styles}</head><body><div id="app"></div></body></html>`);
          });
        },
      }],
    });
    await new Promise((resolve, reject) => {
      vite.httpServer.once('error', reject);
      vite.httpServer.listen(0, '127.0.0.1', resolve);
    });
    window = new BrowserWindow({
      show: false, width: 1000, height: 720,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true },
    });
    await window.loadURL(`http://127.0.0.1:${vite.httpServer.address().port}/__message_conceal_smoke__`);
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    window.webContents.focus();
    const evaluate = async source => {
      const result = await window.webContents.executeJavaScript(
        `(async () => { try { return { value: await (${source}) }; } catch (error) { return { error: error.stack ?? String(error) }; } })()`, true);
      if (result.error) throw new Error(result.error);
      return result.value;
    };
    const capture = process.env.MONKY_CONCEAL_CAPTURE;
    await evaluate(`(${installFixture.toString()})()`);
    let checks = 0;
    for (;;) {
      const step = await evaluate('window.concealFixture.next()');
      if (step.done) { checks = step.value; break; }
      // `hover:<message>:<name>` points the real mouse at that cover, for what only :hover brings.
      const [kind, id, name] = step.value.split(':');
      if (kind === 'hover') {
        const { x, y } = await evaluate(`window.concealFixture.centerOf(${JSON.stringify(id)})`);
        await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      }
      if (kind === 'leave') await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
      if (!capture || kind === 'leave') continue;
      await new Promise(resolve => setTimeout(resolve, 500));
      fs.mkdirSync(capture, { recursive: true });
      fs.writeFileSync(path.join(capture, `${name ?? step.value}.png`), (await window.webContents.capturePage()).toPNG());
    }
    console.log(`Message conceal DOM smoke: ${checks} checks passed (channel, direct messages, forum)`);
    await finish(0);
  }).catch(async error => { console.error(error); await finish(1); });
}

async function installFixture() {
  const [{ ChatView }, { DmConversationView }, { ForumView }, { MessageSearch }, { sessionManager }, { dmStore }, language] = await Promise.all([
    import('/views/ChatView.ts'), import('/views/home/DmConversationView.ts'), import('/views/ForumView.ts'), import('/views/MessageSearch.ts'),
    import('/core/SessionManager.ts'), import('/stores/dmStore.ts'), import('/i18n/index.ts'),
  ]);
  language.setLanguage('en');
  const SECRET = 'the butler did it';
  const root = document.getElementById('app');
  root.style.cssText = 'height:100vh;width:100%;display:flex;flex-direction:column;';
  let checks = 0;
  const check = (condition, message) => { if (!condition) throw new Error(message); checks++; };
  const find = selector => {
    const element = document.querySelector(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  };
  const settle = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  };
  const until = async (condition, message) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(message);
  };
  const row = id => find(`.chat-message-row[data-message-id="${id}"]`);
  const toggle = id => row(id).querySelector('[data-conceal-toggle]');
  const marked = () => find('#btn-conceal').getAttribute('aria-pressed') === 'true';
  const panelOpen = () => !find('#chat-conceal-panel').hidden && !find('#chat-conceal-panel').hasAttribute('data-ui-closing');
  const type = async text => {
    const input = find('#chat-message-input');
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const menuItem = label => [...document.querySelectorAll('.floating-context-menu:not([data-ui-closing]) [role="menuitem"]')]
    .find(entry => entry.textContent.includes(label));
  const openMenu = async id => {
    // The feed may still be scrolling to its place, and scrolling closes a menu.
    for (let attempt = 0; attempt < 20; attempt++) {
      row(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200 }));
      await settle();
      if (document.querySelector('.floating-context-menu:not([data-ui-closing])')) return;
    }
    throw new Error(`The menu of ${id} did not stay open`);
  };
  const clipboard = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    write: async items => { clipboard.push(await (await items[0].getType('text/plain')).text()); },
    writeText: async text => { clipboard.push(text); },
  } });

  // A plain member: other people's messages are not theirs to hide.
  const permissions = 2147483647 & ~(1 << 1) & ~(1 << 11);
  const me = { id: 'me', clientId: 'my-device', nickname: 'Me', status: 'ONLINE', joinedAt: 1 };
  const other = { id: 'other', clientId: 'other-device', nickname: 'Other', status: 'ONLINE', joinedAt: 1 };
  sessionManager.install();
  const session = sessionManager.create('message-conceal-local', 49219, me.nickname);
  const details = features => ({
    id: 'conceal-server', name: 'Conceal', createdAt: 1, maxUsers: 10, voiceStates: {}, allowMessageEdit: true,
    channels: [['chat', 'TEXT'], ['second', 'TEXT'], ['forum', 'FORUM']].map(([id, kind], position) => ({
      id, name: id, serverId: 'conceal-server', type: kind, position, createdAt: 1, isPrivate: false, allowedRoleIds: [], botCommandsEnabled: true,
    })),
    members: [me, other], knownMembers: [me, other], roles: [], userRoles: [], myPermissions: permissions, ownerId: 'someone-else',
    protocol: { version: 42, features: ['chat-delivery', ...features] },
  });
  const requests = [];
  session.client.getStatus = () => 'CONNECTED';
  session.client.getCurrentServerUrl = () => session.key;
  session.client.getHttpBaseUrl = () => location.origin;
  session.client.ws = { readyState: WebSocket.OPEN, send() {}, close() {} };
  session.client.send = () => {};
  let posts = [];
  session.client.sendRequest = async (kind, payload) => {
    requests.push({ kind, payload: structuredClone(payload) });
    if (kind === 'FORUM_LIST') return { channelId: payload.channelId, posts: structuredClone(posts), hasMore: false, nextOffset: 0 };
    if (kind === 'CHAT_REQUEST_UPLOAD_TOKEN') return { token: 'upload' };
    if (kind === 'CHAT_CONCEAL') {
      const { concealed: _before, ...original } = session.chatStore.getMessages(payload.channelId).find(entry => entry.id === payload.messageId);
      return { message: { ...original, ...(payload.conceal ? { concealed: payload.conceal } : {}) } };
    }
    if (payload?.clientMessageId) return {
      id: payload.clientMessageId, channelId: payload.channelId, userId: me.id, userNickname: me.nickname, content: payload.content,
      createdAt: Date.now(), isSystem: false, ...(payload.conceal ? { concealed: payload.conceal } : {}),
    };
    return { selectors: [] };
  };
  const sent = () => requests.filter(request => request.payload?.clientMessageId).at(-1)?.payload;
  const base = Date.UTC(2026, 9, 16, 12);
  const message = (id, author, minute, content, extra = {}) => ({
    id, channelId: 'chat', userId: author.id, userNickname: author.nickname, createdAt: base + minute * 60_000, isSystem: false, content, ...extra,
  });
  const file = (id, kind, name, mimeType, size = '640x420') => ({ id: `${id}-${name}`, messageId: id, kind, url: `/attachments/${id}-${size}`, originalName: name, mimeType,
    sizeBytes: 100, createdAt: 1 });

  const picture = async (name, width, height, color) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const paint = canvas.getContext('2d');
    paint.fillStyle = color;
    paint.fillRect(0, 0, width, height);
    paint.fillStyle = '#fde047';
    paint.arc(width * 0.7, height * 0.3, Math.min(width, height) * 0.15, 0, 7);
    paint.fill();
    return new File([await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))], name, { type: 'image/png' });
  };
  // One second of plain green, 320x180 (VP8).
  const CLIP = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAKTEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEzTbuMU6uEHFO7a1OsggJ97AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhAj0AAAAAAABZUrmvYrgEAAAAAAABP14EBc8WIffj7DIFAz/CcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QdzWUA4JGwggFAuoG0moECVbCEVbmBAVXugQDsAQAAAAAAAAIAABJUw2f6c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2My4xLjEwMnNz1WPAi2PFiH34+wyBQM/wZ8igRaOHRU5DT0RFUkSHk0xhdmM2My4xLjEwMiBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z1QMXngQCjQKCBAACAkA8AnQEqQAG0AABHCIWFiIWEiAICAnWqA/gCBoaE9waBZJ9r25snOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnOHsnLgD++7Ar/ylXgsbo8//Ndvmu3zXb/mgwo52BAfQAsQIAARAQABgAGFgv9AAIgAQzX61yT5WAABxTu2uRu4+zgQC3iveBAfGCAbLwgQM=';
  const clip = name => new File([Uint8Array.from(atob(CLIP), letter => letter.charCodeAt(0))], name, { type: 'video/webm' });
  // Twenty seconds of silence: long enough to still be playing while the tray changes.
  const recording = name => {
    const samples = 8000 * 20;
    const wav = new DataView(new ArrayBuffer(44 + samples));
    [...'RIFF'].forEach((letter, index) => wav.setUint8(index, letter.charCodeAt(0)));
    wav.setUint32(4, 36 + samples, true);
    [...'WAVEfmt '].forEach((letter, index) => wav.setUint8(8 + index, letter.charCodeAt(0)));
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, 1, true);
    wav.setUint32(24, 8000, true);
    wav.setUint32(28, 8000, true);
    wav.setUint16(32, 1, true);
    wav.setUint16(34, 8, true);
    [...'data'].forEach((letter, index) => wav.setUint8(36 + index, letter.charCodeAt(0)));
    wav.setUint32(40, samples, true);
    for (let index = 0; index < samples; index++) wav.setUint8(44 + index, 128);
    return new File([wav.buffer], name, { type: 'audio/wav' });
  };
  const drag = (kind, target, files) => {
    const dataTransfer = new DataTransfer();
    for (const entry of files) dataTransfer.items.add(entry);
    target.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer }));
  };
  const dragging = () => !!document.querySelector('.chat-drag-over') && getComputedStyle(find('.chat-drag-over .chat-drop-overlay')).display !== 'none';
  const trayMedia = () => [...document.querySelectorAll('#chat-attachment-tray .tray-media')];
  const strip = () => find('.tray-strip');
  /** Whether the whole item is in sight, not just part of it. */
  const inSight = (item) => {
    const [view, box] = [strip().getBoundingClientRect(), item.getBoundingClientRect()];
    return box.left >= view.left - 1 && box.right <= view.right + 1;
  };
  const arrow = (direction) => find(`#chat-attachment-tray [data-tray-slide="${direction}"]`);
  const trayItem = (name) => [...document.querySelectorAll('#chat-attachment-tray .tray-item')].find(item => item.title === name);

  async function* run() {
    session.serverStore.setServerDetails(details(['message-conceal']), me);
    sessionManager.activate(session.key);
    session.chatStore.setHistory('chat', [
      message('plain', other, 0, 'Have you seen the film?'),
      message('secret', other, 1, SECRET, { concealed: { reason: 'spoiler' },
        attachments: [file('secret', 'image', 'ending.png', 'image/png'), file('secret', 'file', 'script-leak.pdf', 'application/pdf')] }),
      message('answer', other, 2, 'What do you think?', { reply: { messageId: 'secret', userNickname: 'Other', content: '', deleted: false,
        hasAttachments: false, concealed: true, createdAt: base } }),
      message('moderated', me, 3, 'covered by staff', { concealed: { byModerator: true } }),
      message('mine', me, 4, 'my own words'),
      message('photo', other, 5, '', { concealed: { reason: 'surprise' }, attachments: [file('photo', 'image', 'ending.png', 'image/png')] }),
      message('tall', other, 6, '', { concealed: {}, attachments: [file('tall', 'image', 'ending.png', 'image/png', '600x800')] }),
      message('album', other, 7, '', { concealed: { reason: 'spoiler' }, attachments: [
        file('album', 'image', 'ending.png', 'image/png'), file('album', 'image', 'ending.png2', 'image/png', '300x300')] }),
      message('long', other, 8, `${SECRET} `.repeat(20), { concealed: { reason: 'other', text: 'what I think of the ending, after watching it twice' } }),
      message('document', other, 9, '', { concealed: { reason: 'sensitive' }, attachments: [file('document', 'file', 'script-leak.pdf', 'application/pdf')] }),
    ]);
    session.chatStore.setHistory('second', []);
    const view = new ChatView(root);
    view.setChannel('chat');
    await until(() => document.querySelector('.chat-message-row[data-message-id="mine"]'), 'The history did not render');

    const leaks = () => [SECRET, 'ending.png', 'script-leak'].filter(text => root.innerHTML.includes(text));
    check(leaks().length === 0, `Nothing of a hidden message is in the page before it is opened: ${leaks()}`);
    check(toggle('secret').textContent.includes('Spoiler') && toggle('secret').getAttribute('aria-expanded') === 'false',
      'The cover says why the message is hidden');
    const loaded = id => [...row(id).querySelectorAll('img')].filter(image => image.className !== 'chat-avatar' && image.src.includes('/attachments/'))
      .every(image => image.complete && image.naturalWidth > 0);
    await until(() => ['secret', 'photo', 'tall', 'album'].every(loaded), 'The covered pictures did not load');
    // Until the icon font arrives, an icon is the width of its name and stretches the cover.
    await document.fonts.ready;
    yield 'channel-covered-end';
    for (const [id, open] of [['photo', '.chat-attachment-image'], ['tall', '.chat-attachment-image'], ['album', '.chat-attachment-carousel']]) {
      const cover = toggle(id).getBoundingClientRect();
      const picture = row(id).querySelector('.chat-conceal-media > img');
      check(getComputedStyle(picture).filter.includes('blur') && picture.alt === '' && !picture.title, `The picture of ${id} is blurred and nameless`);
      picture.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 200 }));
      await settle();
      check(!menuItem('Copy image'), `The covered picture of ${id} cannot be copied`);
      row(id).querySelector('.chat-conceal-shape').parentElement.click();
      await settle();
      await until(() => loaded(id), `The picture of ${id} did not open`);
      await settle();
      const opened = row(id).querySelector(open).getBoundingClientRect();
      check(Math.abs(cover.width - opened.width) <= 2 && Math.abs(cover.height - opened.height) <= 2,
        `The cover of ${id} takes the room of the picture: ${cover.width}x${cover.height}, opened ${opened.width}x${opened.height}`);
      check(row(id).classList.contains('chat-message-row--unveiling'), `Opening ${id} brings it into focus`);
      toggle(id).click();
      await settle();
    }
    check(row('long').querySelectorAll('.chat-conceal-bar').length > 10 && !row('document').querySelector('.chat-conceal-media'),
      'Words become bars, files become cards');
    // Each reason plays its own scene while pointed at, and only then.
    const moving = id => toggle(id).getAnimations({ subtree: true }).filter(animation => animation instanceof CSSAnimation).map(animation => animation.animationName);
    for (const [id, scene, icon] of [['album', 'chatConcealSway', 'theaters'], ['photo', 'chatConcealConfetti', 'celebration'],
      ['document', 'chatConcealTape', 'warning'], ['long', 'chatConcealWonder', 'visibility_off'], ['tall', 'chatConcealPeek', 'visibility_off']]) {
      document.activeElement?.blur();
      row(id).scrollIntoView({ block: 'center' });
      await settle();
      check(moving(id).length === 0 && row(id).querySelector('.chat-conceal-icon').textContent.trim().startsWith(icon),
        `The cover of ${id} rests, with the icon of its reason: ${moving(id)}`);
      const { x, y } = window.concealFixture.centerOf(id);
      check(document.elementFromPoint(x, y)?.closest('[data-conceal-toggle]') === toggle(id), `The cover of ${id} is under the pointer`);
      yield `hover:${id}:hover-${id}`;
      check(moving(id).includes(scene), `Pointing at ${id} plays its scene: ${moving(id)}`);
      yield 'leave';
    }
    row('secret').scrollIntoView({ block: 'center' });
    yield 'channel-covered';

    await openMenu('secret');
    menuItem('Copy').click();
    await until(() => clipboard.length === 1, 'Copying a covered message did not answer');
    check(!clipboard[0].includes(SECRET), `Copying a covered message keeps its secret: ${clipboard[0]}`);

    toggle('secret').click();
    await settle();
    check(row('secret').textContent.includes(SECRET) && row('secret').innerHTML.includes('ending.png'), 'A click opens the text and the media');
    check(document.activeElement === toggle('secret') && toggle('secret').getAttribute('aria-expanded') === 'true',
      'Focus stays on the control that covers it again');
    yield 'channel-revealed';
    toggle('secret').click();
    await settle();
    check(leaks().length === 0 && document.activeElement === toggle('secret'), 'The same control covers it again, keeping focus');
    toggle('secret').click();
    await settle();
    view.setChannel('second');
    await settle();
    view.setChannel('chat');
    await until(() => document.querySelector('.chat-message-row[data-message-id="secret"]'), 'The channel did not come back');
    check(leaks().length === 0, 'Coming back to the channel covers what was opened');

    await until(() => ['secret', 'photo', 'tall', 'album'].every(loaded), 'The covered pictures did not load again');
    await settle();

    // Who may hide what.
    await openMenu('plain');
    check(!menuItem('Hide message'), 'A member is not offered to hide messages of other people');
    await openMenu('moderated');
    const denied = menuItem('Show to everyone');
    check(denied && denied.disabled && denied.textContent.length > 'Show to everyone'.length,
      `An author sees, disabled and explained, that a moderator hid the message: ${denied?.outerHTML}`);
    yield 'channel-menu';
    await openMenu('mine');
    menuItem('Hide message').click();
    await until(() => document.querySelector('[data-conceal-confirm]'), 'Hiding asks for the reason');
    document.querySelector('.chat-conceal-modal [data-conceal-choice="other"]').click();
    document.querySelector('.chat-conceal-modal input').value = 'birthday <b>gift</b>';
    yield 'reason-modal';
    document.querySelector('[data-conceal-confirm]').click();
    await until(() => toggle('mine'), 'The message did not become hidden');
    check(toggle('mine').textContent.includes('birthday <b>gift</b>') && !toggle('mine').querySelector('b'),
      'The reason typed by the author shows as plain text');
    await openMenu('mine');
    menuItem('Show to everyone').click();
    await until(() => !toggle('mine'), 'The author did not get to show it again');
    check(requests.filter(request => request.kind === 'CHAT_CONCEAL').at(-1).payload.conceal === null, 'Showing it again asks the server for it');

    // Writing a hidden message.
    find('#btn-conceal').click();
    check(marked() && panelOpen(), 'The button marks the next message and opens the reasons');
    find('#chat-conceal-panel [data-conceal-choice="surprise"]').click();
    await type('party on friday');
    yield 'composer-marked';
    view.setChannel('second');
    await settle();
    check(!marked(), 'The mark belongs to its own channel');
    view.setChannel('chat');
    await settle();
    check(marked() && find('#chat-conceal-panel [aria-pressed="true"]').dataset.concealChoice === 'surprise',
      'The mark and its reason wait with the draft');
    find('#btn-send-message').click();
    await until(() => sent()?.content === 'party on friday', 'The message was not sent');
    check(sent().conceal?.reason === 'surprise', `The message goes out hidden: ${JSON.stringify(sent())}`);
    await until(() => !marked(), 'The mark must leave with the message');
    await type('just a hello');
    find('#btn-send-message').click();
    await until(() => sent()?.content === 'just a hello', 'The second message was not sent');
    check(!sent().conceal, 'The next message goes out in the open');

    // Photos and videos show before they are sent.
    const [wide, high, movie] = [await picture('beach.png', 900, 500, '#0284c7'), await picture('portrait.png', 400, 800, '#7c3aed'), clip('trip.webm')];
    const notes = new File(['notes'], 'notes.pdf', { type: 'application/pdf' });
    drag('dragenter', find('.chat-messages-feed'), [wide]);
    check(dragging(), 'The drop area shows while a file is over the chat');
    yield 'tray-drag';
    drag('drop', find('.chat-messages-feed'), [wide]);
    await until(() => trayMedia()[0]?.querySelector('img')?.naturalWidth === 900 && trayMedia()[0].querySelector('.tray-done'), 'The dropped photo did not show');
    check(!dragging() && trayMedia().length === 1 && arrow('previous').hidden && arrow('next').hidden,
      'A single photo shows by itself, with nothing to slide');
    // The row opens with a motion, so its place only settles at the end of it.
    await until(() => find('.chat-composer-surface').contains(strip()) && strip().getBoundingClientRect().bottom <= find('.chat-input-wrapper').getBoundingClientRect().top + 1,
      'The files must wait inside the text box, above the text');
    const alone = trayMedia()[0].querySelector('img').getBoundingClientRect();
    check(Math.abs(alone.width / alone.height - 1.8) < 0.05, `The photo keeps its own shape: ${alone.width}x${alone.height}`);
    const feed = find('.chat-messages-feed');
    await until(() => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 2, 'The photo on show covered the newest message');
    check(alone.height === 120, `The photo stays small enough to write under it: ${alone.height}`);
    yield 'tray-single';
    const kept = trayMedia()[0].querySelector('img');
    drag('drop', find('.chat-messages-feed'), [high, movie, notes]);
    await until(() => document.querySelectorAll('#chat-attachment-tray .tray-done').length === 4, 'The other files were not sent to the server');
    check(trayMedia().length === 3 && trayMedia()[0].querySelector('img') === kept && trayMedia()[2].querySelector('video')
      && find('.tray-file').title === 'notes.pdf', 'Each file has its own place, in the order it came');
    const rows = new Set([...document.querySelectorAll('.tray-item')].map(item => Math.round(item.getBoundingClientRect().top)));
    check(rows.size === 1 && [...document.querySelectorAll('.tray-item')].every(inSight) && arrow('next').hidden,
      'What fits shows side by side, with no arrows');
    yield 'tray-several';
    const film = trayItem('trip.webm').querySelector('video');
    let played = 0;
    film.addEventListener('playing', () => { played++; });
    trayItem('trip.webm').querySelector('.chat-video-big-play').click();
    await until(() => played === 1, 'The video did not play in the tray');
    check(!document.querySelector('.attachment-lightbox'), 'Play runs the video where it is, without opening it large');
    check(!document.querySelector('.tray-item [data-action="fullscreen"]'), 'Fullscreen stays with the full-size player');
    const clipPlayer = trayItem('trip.webm');
    const clipVolume = clipPlayer.querySelector('.chat-video-volume');
    const within = (part, holder) => {
      const box = part.getBoundingClientRect(), frame = holder.getBoundingClientRect();
      return box.width > 0 && box.left >= frame.left && box.right <= frame.right && box.top >= frame.top && box.bottom <= frame.bottom;
    };
    const setVolume = (input, value) => {
      input.value = String(value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    // Every player has the same volume: closed until it is reached, then open to the left of the speaker, moving nothing.
    const opensVolume = async (holder, name, still) => {
      const slider = holder.querySelector('.chat-video-volume'), speaker = holder.querySelector('[data-action="mute"]');
      const places = () => [holder, speaker, ...holder.querySelectorAll(still)].map(part => { const box = part.getBoundingClientRect(); return [box.left, box.top, box.width].map(Math.round).join(); }).join(' ');
      check(slider.getBoundingClientRect().width === 0 && within(speaker, holder), `${name}: only the speaker shows at first`);
      const before = places();
      slider.focus({ focusVisible: true });
      await until(() => slider.getBoundingClientRect().width > 50, `${name}: the volume did not open`);
      check(within(slider, holder) && slider.getBoundingClientRect().right <= speaker.getBoundingClientRect().left && places() === before,
        `${name}: the slider opens whole, left of the speaker, and nothing moves`);
      return slider;
    };
    film.loop = true;
    await film.play();
    yield 'tray-video';
    await opensVolume(clipPlayer, 'Video in the tray', '.chat-video-big-play');
    setVolume(clipVolume, 0.3);
    check(Math.abs(film.volume - 0.3) < 0.01 && within(clipVolume, clipPlayer) && within(clipPlayer.querySelector('[data-action="mute"]'), clipPlayer),
      `A loud video can be turned down before it is sent, with the slider whole: ${film.volume}`);
    await until(() => getComputedStyle(clipPlayer.querySelector('.chat-video-time')).opacity === '0', 'The time stayed under the volume');
    yield 'tray-video-volume';
    clipPlayer.querySelector('[data-action="mute"]').click();
    check(film.muted, 'The video can be muted in the tray');
    clipPlayer.querySelector('[data-action="mute"]').click();
    clipVolume.blur();
    const playToggle = trayItem('trip.webm').querySelector('.chat-video-big-play');
    check(playToggle.textContent.trim() === 'pause' && getComputedStyle(playToggle).pointerEvents === 'auto', 'While it plays, the same button pauses');
    playToggle.click();
    await until(() => film.paused && playToggle.textContent.trim() === 'play_arrow', 'The button did not pause the video');
    trayItem('trip.webm').querySelector('.tray-media-expand').click();
    await settle();
    check(document.querySelector('.attachment-lightbox video') && document.querySelector('.attachment-lightbox [data-action="mute"], .attachment-lightbox .chat-video-volume, .attachment-lightbox video[controls]'),
      'Opened large, the video has its full controls');
    check(Math.abs(document.querySelector('.attachment-lightbox video').volume - 0.3) < 0.01, 'Opened large, the video keeps the volume picked in the tray');
    find('.attachment-lightbox .lightbox-close').click();
    await until(() => !document.querySelector('.attachment-lightbox'), 'The large video did not close');
    await film.play();
    const open = trayItem('portrait.png').querySelector('.tray-media-open');
    check(getComputedStyle(open).cursor === 'pointer', `Over a photo the pointer is the usual hand: ${getComputedStyle(open).cursor}`);
    open.click();
    await settle();
    check(film.paused, 'Opening a photo large stops the video');
    check(find('.attachment-lightbox .lightbox-counter').textContent.includes('3') && document.querySelector('.attachment-lightbox img'),
      'A click opens the photo large, among the others');
    yield 'tray-lightbox';
    find('.attachment-lightbox .lightbox-close').click();
    await until(() => !document.querySelector('.attachment-lightbox'), 'The large photo did not close');

    // Audio plays on its own card, and nothing that happens around it interrupts it.
    await film.play();
    drag('drop', find('.chat-messages-feed'), [recording('voice-memo.wav')]);
    await until(() => document.querySelector('.tray-file--audio .tray-done'), 'The audio was not sent to the server');
    const card = find('.tray-file--audio');
    const audio = card.querySelector('audio');
    await until(() => card.querySelector('.chat-video-time').textContent.includes('00:20'), 'The audio card did not show how long it is');
    card.querySelector('[data-action="play"]').click();
    await until(() => !audio.paused && audio.currentTime > 0, 'The audio did not play in the tray');
    check(film.paused, 'The audio takes over from the video');
    yield 'tray-audio-closed';
    const loudness = await opensVolume(card, 'Audio in the tray', '[data-action="play"], .chat-video-progress-shell');
    setVolume(loudness, 1);
    check(audio.volume === 1, 'The audio volume did not follow its slider');
    const parts = [...card.querySelectorAll('.tray-name, [data-action="play"], [data-action="mute"], .chat-video-volume, .chat-video-progress-shell, .chat-video-time, .tray-remove')];
    check(parts.length === 7 && parts.every(part => within(part, card)), 'Everything on the audio card fits in it');
    setVolume(loudness, 0.2);
    check(Math.abs(audio.volume - 0.2) < 0.01, 'A loud audio can be turned down before it is sent');
    await until(() => inSight(card), 'What just arrived did not come into sight');
    yield 'tray-audio';
    drag('drop', find('.chat-messages-feed'), [new File(['more'], 'more.txt', { type: 'text/plain' })]);
    await until(() => document.querySelectorAll('#chat-attachment-tray .tray-done').length === 6, 'The last file was not sent to the server');
    [...document.querySelectorAll('.tray-file')].find(entry => entry.title === 'more.txt').querySelector('[data-tray-remove]').click();
    await settle();
    check(find('.tray-file--audio') === card && audio.isConnected && !audio.paused, 'Files coming and going leave the audio playing');
    card.querySelector('[data-tray-remove]').click();
    await settle();
    check(audio.paused && !document.querySelector('.tray-file--audio'), 'Removing the audio stops it');
    // A sound this device can't open still goes, as a plain card.
    drag('drop', find('.chat-messages-feed'), [new File(['not a sound'], 'broken.mp3', { type: 'audio/mpeg' })]);
    await until(() => [...document.querySelectorAll('.tray-file:not(.tray-file--audio)')].some(entry => entry.title === 'broken.mp3' && entry.querySelector('.tray-done')),
      'A sound that does not open here became a plain card');
    [...document.querySelectorAll('.tray-file')].find(entry => entry.title === 'broken.mp3').querySelector('[data-tray-remove]').click();

    // More than fits: arrows slide the row, each one only while there is something on its side.
    root.style.width = '430px';
    await until(() => !arrow('next').hidden || !arrow('previous').hidden, 'No arrow showed in a narrow window');
    strip().scrollTo({ left: 0, behavior: 'instant' });
    await until(() => arrow('previous').hidden && !arrow('next').hidden, 'At the start only the next arrow shows');
    yield 'tray-narrow';
    arrow('next').focus();
    for (let press = 0; press < 5 && !arrow('next').hidden; press++) {
      const from = strip().scrollLeft;
      arrow('next').click();
      await until(() => strip().scrollLeft > from, 'The arrow did not slide the row');
      await new Promise(resolve => setTimeout(resolve, 0));
      await until(() => inSight([...strip().children].find(item => item.offsetLeft >= from + strip().clientWidth) ?? strip().lastElementChild) || arrow('next').hidden,
        'The arrow did not bring the files out of sight');
      // Without animation the row is there at once, and the arrows only follow on the next frame.
      await settle();
    }
    check(arrow('next').hidden && inSight(strip().lastElementChild) && document.activeElement === arrow('previous'),
      'At the end the next arrow leaves, and the keyboard goes to the other one');
    drag('drop', find('.chat-messages-feed'), [new File(['z'], 'last.txt', { type: 'text/plain' })]);
    await until(() => trayItem('last.txt') && inSight(trayItem('last.txt')) && trayItem('last.txt').querySelector('.tray-done'), 'A file added to a full row did not come into sight');
    trayItem('last.txt').querySelector('[data-tray-remove]').click();
    root.style.width = '';
    await until(() => arrow('next').hidden && arrow('previous').hidden, 'The arrows stayed with nothing to slide');

    trayItem('trip.webm').querySelector('[data-tray-remove]').focus();
    document.activeElement.click();
    await settle();
    check(trayMedia().length === 2 && document.activeElement?.matches('.tray-item [data-tray-remove]'), 'Removing a file keeps the keyboard in the row');
    find('#btn-send-message').click();
    await until(() => sent()?.attachmentIds?.length === 3 || sent()?.attachments?.length === 3, `What is on show is what goes: ${JSON.stringify(sent())}`);
    await until(() => trayMedia().length === 0, 'The tray must empty with the message');

    // Sent audio plays in the conversation, also when an older server did not say it was audio.
    const song = message('song', other, 20, '', { attachments: [file('song', 'image', 'ending.png', 'image/png', '300x700'),
      { ...file('song', 'file', 'song.mp3', 'application/octet-stream'), url: '/attachments/song.mp3' }] });
    session.chatStore.addMessage(song);
    await until(() => document.querySelector('[data-message-id="song"] .chat-audio-player [data-action="play"]'), 'Sent audio has no player');
    const player = row('song').querySelector('.chat-audio-player');
    const sound = player.querySelector('audio');
    await until(() => row('song').querySelector('.chat-attachment-image')?.naturalHeight > 0 && Number.isFinite(sound.duration), 'The audio did not load');
    player.querySelector('[data-action="play"]').click();
    await until(() => !sound.paused && sound.currentTime > 0, 'Sent audio did not play');
    check(player.getBoundingClientRect().height < 160, `Beside a tall photo the player keeps its height: ${player.getBoundingClientRect().height}`);
    yield 'channel-audio';
    const loud = await opensVolume(player, 'Audio in the channel', '[data-action="play"], .chat-video-progress-shell');
    setVolume(loud, 1);
    check(sound.volume === 1, 'The volume of sent audio follows its slider');
    yield 'channel-audio-volume';
    loud.blur();
    const before = row('song');
    session.chatStore.updateMessage({ ...song, content: 'my new song', editedAt: Date.now() });
    await until(() => row('song') !== before, 'The edit did not redraw the message');
    await settle();
    check(row('song').querySelector('audio') === sound && !sound.paused, 'An edited message leaves its audio playing');
    session.chatStore.addMessage(message('clip', other, 21, '', { attachments: [file('clip', 'video', 'trip.webm', 'video/webm')] }));
    await until(() => row('clip')?.querySelector('.chat-video-player .chat-video-controls'), 'Sent video has no player');
    const sentClip = row('clip').querySelector('.chat-video-player');
    const sentVideo = sentClip.querySelector('video');
    sentVideo.src = URL.createObjectURL(clip('trip.webm'));
    await until(() => sentVideo.readyState > 1, 'The sent video did not load');
    sentClip.scrollIntoView({ block: 'end' });
    await settle();
    const clipLoud = await opensVolume(sentClip, 'Video in the channel', '.chat-video-time, .chat-video-progress-shell, [data-action="play"], [data-action="fullscreen"]');
    setVolume(clipLoud, 0.4);
    check(Math.abs(sentVideo.volume - 0.4) < 0.01, 'The volume of a sent video follows its slider');
    yield 'channel-video-volume';
    clipLoud.blur();

    // Files not sent yet wait with the text: leaving the channel, or closing its chat, loses nothing.
    const staged = () => [...document.querySelectorAll('#chat-attachment-tray .tray-item')].map(item => item.title).join();
    const waiting = () => view.composer.tray.uploading;
    drag('drop', find('.chat-messages-feed'), [wide, clip('trip.webm'), new File(['slow'], 'slow-report.pdf')]);
    await until(() => document.querySelectorAll('#chat-attachment-tray .tray-done').length === 2 && waiting(), 'The files were not staged');
    const leftPlaying = trayItem('trip.webm').querySelector('video');
    await leftPlaying.play();
    view.setChannel('second');
    await settle();
    check(staged() === '' && view.composer.tray.count === 0 && leftPlaying.paused, `The files stay with their own channel, in silence: ${staged()}`);
    drag('drop', find('.chat-messages-feed'), [notes]);
    await until(() => document.querySelectorAll('#chat-attachment-tray .tray-done').length === 1, 'The other channel did not take its own file');
    await fetch('/__finish_uploads__');
    await settle();
    find('#btn-send-message').click();
    await until(() => sent()?.channelId === 'second' && sent().attachmentIds?.join() === 'notes.pdf', `The other channel sent the wrong files: ${JSON.stringify(sent())}`);
    view.setChannel('chat');
    await until(() => staged() === 'beach.png,trip.webm,slow-report.pdf', `The files did not come back: ${staged()}`);
    await until(() => !waiting() && document.querySelectorAll('#chat-attachment-tray .tray-done').length === 3, 'The upload did not go on out of sight');
    await until(() => trayItem('beach.png').querySelector('img').naturalWidth === 900, 'The photo lost its preview');
    yield 'tray-kept';
    // The view is thrown away with the chat, as when a call's chat is closed.
    view.destroy();
    root.innerHTML = '';
    const reopened = new ChatView(root);
    reopened.setChannel('chat');
    await until(() => staged() === 'beach.png,trip.webm,slow-report.pdf' && trayItem('beach.png').querySelector('img').naturalWidth === 900,
      `Closing and opening the chat lost the files: ${staged()}`);
    trayItem('trip.webm').querySelector('[data-tray-remove]').click();
    await settle();
    find('#btn-send-message').click();
    await until(() => sent()?.attachmentIds?.join() === 'beach.png,slow-report.pdf', `The kept files did not go with the message: ${JSON.stringify(sent())}`);
    reopened.setChannel('second');
    await settle();
    reopened.setChannel('chat');
    await settle();
    check(staged() === '', 'What was sent does not come back');
    reopened.setChannel('second');
    await settle();
    drag('drop', find('.chat-messages-feed'), [notes]);
    await until(() => staged() === 'notes.pdf', 'The file was not staged');
    session.chatStore.revokeChannel('second');
    await until(() => reopened.composer.tray.count === 0, 'Losing the channel must let its files go');
    reopened.destroy();

    // A server from before this feature.
    session.serverStore.setServerDetails(details([]), me);
    const old = new ChatView(root);
    old.setChannel('chat');
    await settle();
    const button = find('#btn-conceal');
    button.click();
    await settle();
    check(!marked() && button.getAttribute('aria-disabled') === 'true' && button.title && button.title !== 'Send as a hidden message',
      'Where the server cannot hide, the button stays in place and explains why');
    old.destroy();

    // Search results never open a hidden message by themselves.
    session.serverStore.setServerDetails(details(['message-conceal']), me);
    const result = MessageSearch.prototype.renderResult.call({
      options: { channels: () => session.serverStore.serverDetails.channels, isCurrent: () => true, canRead: () => true, navigate() {} },
      renderResultAttachments: MessageSearch.prototype.renderResultAttachments,
    }, session.chatStore.getMessages('chat').find(entry => entry.id === 'secret'), null);
    check(result.textContent.includes('Spoiler') && !result.innerHTML.includes(SECRET) && !result.innerHTML.includes('ending.png'),
      'A search result only says the message is hidden');

    // Forum.
    const post = (id, extra) => ({ channelId: id, forumId: 'forum', title: `Post ${id}`, authorId: other.id, createdAt: base, updatedAt: base,
      pinned: false, locked: false, closed: false, replyCount: 0, reactionCount: 0, preview: '', firstMessageId: `${id}-first`, thumbnailUrl: null, ...extra });
    posts = [post('hidden-post', { concealed: true }), post('open-post', { preview: 'Open words' })];
    root.innerHTML = '';
    const forum = new ForumView(root, session.client, session.serverStore, 'forum', () => {});
    await until(() => document.querySelector('[data-forum-id="open-post"]'), 'The forum did not render');
    check(find('[data-forum-id="hidden-post"] p').textContent.includes('Hidden message'), 'The list says the post is hidden');
    find('[data-forum-create]').click();
    await settle();
    find('[data-conceal-switch]').click();
    check(find('[data-conceal-switch]').getAttribute('aria-pressed') === 'true', 'The forum button shows it is on');
    find('#forum-conceal-panel [data-conceal-choice="sensitive"]').click();
    find('.forum-composer [name="title"]').value = 'A post';
    find('.forum-composer [name="content"]').value = SECRET;
    yield 'forum-composer';
    find('.forum-composer [type="submit"]').click();
    await until(() => requests.some(request => request.kind === 'FORUM_CREATE_POST'), 'The post was not sent');
    check(requests.find(request => request.kind === 'FORUM_CREATE_POST').payload.conceal?.reason === 'sensitive', 'The post goes out hidden');
    forum.destroy();
    root.innerHTML = '';

    // Files dropped on the forum start a post with them; more can join it.
    const dropped = new ForumView(root, session.client, session.serverStore, 'forum', () => {}, undefined, session.chatStore);
    await until(() => document.querySelector('[data-forum-id="open-post"]'), 'The forum did not render again');
    drag('dragenter', find('[data-forum-id="open-post"]'), [wide]);
    check(dragging(), 'The drop area shows over the forum');
    yield 'forum-drag';
    drag('drop', find('[data-forum-id="open-post"]'), [wide, notes]);
    await until(() => document.querySelector('.forum-composer .forum-media-slide img')?.naturalWidth === 900, 'Dropping on the list did not start a post with the photo');
    drag('drop', find('.forum-composer [name="content"]'), [movie]);
    await until(() => document.querySelectorAll('.forum-composer .forum-media-slide').length === 2, 'The open post did not take another file');
    check(!dragging() && find('.forum-composer').textContent.includes('notes.pdf') && document.querySelectorAll('.forum-composer .forum-media-slide video').length === 1,
      'Photos and videos go to the carousel and the document to the files');
    yield 'forum-dropped';
    // The post being written waits too, whether the form is closed or the forum left.
    const write = (name, text) => {
      const field = find(`.forum-composer [name="${name}"]`);
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    write('title', 'Trip');
    write('content', '\nThe photos <b>and</b> the video');
    find('[data-conceal-switch]').click();
    find('[data-post-close]').click();
    await until(() => !document.querySelector('.forum-composer'), 'The post form did not close');
    dropped.destroy();
    root.innerHTML = '';
    const back = new ForumView(root, session.client, session.serverStore, 'forum', () => {}, undefined, session.chatStore);
    await until(() => document.querySelector('[data-forum-id="open-post"]'), 'The forum did not come back');
    find('[data-forum-create]').click();
    await until(() => document.querySelector('.forum-composer .forum-media-slide img')?.naturalWidth === 900, 'The post lost its photo');
    check(find('.forum-composer [name="title"]').value === 'Trip' && find('.forum-composer [name="content"]').value === '\nThe photos <b>and</b> the video'
      && document.querySelectorAll('.forum-composer .forum-media-slide').length === 2 && find('.forum-composer').textContent.includes('notes.pdf')
      && find('[data-conceal-switch]').getAttribute('aria-pressed') === 'true', 'The post comes back as it was left');
    yield 'forum-kept';
    find('.forum-composer [type="submit"]').click();
    await until(() => requests.filter(request => request.kind === 'FORUM_CREATE_POST').at(-1).payload.title === 'Trip', 'The kept post was not published');
    check(requests.filter(request => request.kind === 'FORUM_CREATE_POST').at(-1).payload.attachmentIds.length === 3, 'The kept files go with the post');
    back.destroy();
    root.innerHTML = '';
    const fresh = new ForumView(root, session.client, session.serverStore, 'forum', () => {}, undefined, session.chatStore);
    await until(() => document.querySelector('[data-forum-id="open-post"]'), 'The forum did not come back');
    find('[data-forum-create]').click();
    await settle();
    check(!find('.forum-composer [name="title"]').value && !document.querySelector('.forum-composer .forum-media-slide'), 'A published post is not offered again');
    fresh.destroy();
    root.innerHTML = '';

    // Direct messages.
    const self = 'f'.repeat(64);
    const peer = 'a'.repeat(64);
    const now = Date.now();
    const direct = (id, author, content, extra = {}) => ({ id, peer, author, content, createdAt: now - 60_000, editedAt: null, deleted: false,
      replyTo: null, reactions: [], attachments: [], delivery: author === self ? 'delivered' : null, ...extra });
    const history = [
      direct('dm-secret', peer, SECRET, { concealed: { reason: 'surprise' },
        attachments: [{ fileId: 'f1', name: 'ending.png', size: 10, mime: 'image/png', state: 'ready', receivedBytes: 10 }] }),
      direct('dm-mine', self, 'my direct words', { createdAt: now - 50_000 }),
      direct('dm-song', peer, '', { createdAt: now - 40_000,
        attachments: [{ fileId: 'f2', name: 'song.mp3', size: 160_044, mime: 'application/octet-stream', state: 'ready', receivedBytes: 160_044 }] }),
    ];
    let emitDirect = () => {};
    const ok = value => Promise.resolve({ ok: true, value });
    const dmSent = [];
    const dmConcealed = [];
    const handlers = {
      snapshot: () => ok({ me: { publicKey: self }, peers: [{ publicKey: peer, nickname: 'Friend', avatar: null, relation: 'friend', blocked: false,
        friendSince: 1, requestedAt: null, maxFileBytes: 50_000_000 }],
      conversations: [{ peer, lastMessageAt: now, lastMessagePreview: '', lastMessageConcealed: true, lastMessageAuthor: peer, unread: 0,
        hidden: false, readOnly: false }], settings: { maxFileBytes: 50_000_000 } }),
      conversation: () => ok({ peer, messages: history, hasMore: false, peerReadAt: 0 }),
      sendMessage: input => { dmSent.push(structuredClone(input)); return ok({}); },
      concealMessage: (...input) => { dmConcealed.push(structuredClone(input)); return ok({}); },
      readAttachment: async (...input) => JSON.stringify(input).includes('f2') ? ok({ data: await recording('song.wav').arrayBuffer(), mime: 'audio/wav' }) : ok({ data: await (await fetch('/attachments/direct-640x420')).arrayBuffer(), mime: 'image/svg+xml' }),
      pendingPeers: () => ok([]),
      onEvent: listener => { emitDirect = listener; return () => {}; },
    };
    window.api = { ...window.api, dm: new Proxy({}, { get: (_target, name) => handlers[name] ?? (() => ok({})) }) };
    await dmStore.init();
    let conversation = new DmConversationView(peer);
    conversation.mount(root);
    await until(() => document.querySelector('.chat-message-row[data-message-id="dm-mine"]'), 'The direct messages did not render');
    check(leaks().length === 0 && toggle('dm-secret').textContent.includes('Surprise'), `A hidden direct message is covered: ${leaks()}`);
    await until(() => row('dm-secret').querySelector('.chat-conceal-media > img')?.naturalWidth > 0, 'The covered direct picture did not load');
    yield 'dm-covered';
    toggle('dm-secret').click();
    await settle();
    check(row('dm-secret').textContent.includes(SECRET) && document.activeElement === toggle('dm-secret'), 'A click opens it, keeping focus');
    toggle('dm-secret').click();
    await settle();
    check(leaks().length === 0, 'And covers it again');
    await openMenu('dm-secret');
    check(!menuItem('Hide message') && !menuItem('Show to everyone'), 'Only the author changes a direct message');
    await openMenu('dm-mine');
    menuItem('Hide message').click();
    await until(() => document.querySelector('[data-conceal-confirm]'), 'Hiding a direct message asks for the reason');
    document.querySelector('[data-conceal-confirm]').click();
    await until(() => dmConcealed.length === 1, 'The direct message was not hidden');
    check(dmConcealed[0].includes('dm-mine') || dmConcealed[0][0]?.messageId === 'dm-mine', JSON.stringify(dmConcealed));

    find('#btn-conceal').click();
    find('#chat-conceal-panel [data-conceal-choice="spoiler"]').click();
    await type('the ending is sad');
    conversation.destroy();
    root.innerHTML = '';
    conversation = new DmConversationView(peer);
    conversation.mount(root);
    await until(() => document.querySelector('.chat-message-row[data-message-id="dm-mine"]'), 'The conversation did not reopen');
    check(marked() && panelOpen() && find('#chat-conceal-panel [aria-pressed="true"]').dataset.concealChoice === 'spoiler',
      'The mark waits with the draft of the conversation');
    find('#btn-send-message').click();
    await until(() => dmSent.length === 1, 'The direct message was not sent');
    check(dmSent[0].conceal?.reason === 'spoiler', `The direct message goes out hidden: ${JSON.stringify(dmSent[0])}`);
    await until(() => !marked(), 'The mark must leave with the direct message');
    drag('drop', find('.chat-messages-feed'), [high]);
    await until(() => trayMedia()[0]?.querySelector('img')?.naturalWidth === 400, 'The photo dropped on a direct message did not show');
    check(!document.querySelector('#chat-attachment-tray .tray-status'), 'A direct message keeps the file until it is sent');
    yield 'dm-tray';

    await until(() => row('dm-song').querySelector('.chat-audio-player audio')?.duration > 0, 'Audio in a direct message did not load');
    const directSound = row('dm-song').querySelector('audio');
    row('dm-song').querySelector('[data-action="play"]').click();
    await until(() => !directSound.paused && directSound.currentTime > 0, 'Audio in a direct message did not play');
    check(!!row('dm-song').querySelector('.chat-audio-download'), 'The audio can still be downloaded');
    yield 'dm-audio';
    const directRow = row('dm-song');
    emitDirect({ type: 'messages', peer, peerReadAt: 0, messages: [{ ...history[2], reactions: [{ emoji: '👍', users: [peer] }] }] });
    await until(() => row('dm-song') !== directRow, 'The reaction did not redraw the direct message');
    await settle();
    check(row('dm-song').querySelector('audio') === directSound && !directSound.paused, 'A reaction leaves the direct audio playing');
    conversation.destroy();
    return checks;
  }
  const steps = run();
  window.concealFixture = {
    next: () => steps.next(),
    centerOf: (id) => {
      const box = toggle(id).getBoundingClientRect();
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    },
  };
}
