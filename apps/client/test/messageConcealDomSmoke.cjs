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
              request.on('end', () => {
                response.setHeader('Content-Type', 'application/json');
                response.end(JSON.stringify({ id: new URL(request.url, 'http://local').searchParams.get('name') }));
              });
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
  const drag = (kind, target, files) => {
    const dataTransfer = new DataTransfer();
    for (const entry of files) dataTransfer.items.add(entry);
    target.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer }));
  };
  const dragging = () => !!document.querySelector('.chat-drag-over') && getComputedStyle(find('.chat-drag-over .chat-drop-overlay')).display !== 'none';
  const trayMedia = () => [...document.querySelectorAll('#chat-attachment-tray .tray-media')];
  const trayNow = () => trayMedia().find(slide => !slide.inert)?.title;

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
    check(!dragging() && trayMedia().length === 1 && !document.querySelector('.tray-carousel [data-carousel-move]'),
      'A single photo shows by itself, with nothing to page through');
    const alone = trayMedia()[0].querySelector('img').getBoundingClientRect();
    check(Math.abs(alone.width / alone.height - 1.8) < 0.05, `The photo keeps its own shape: ${alone.width}x${alone.height}`);
    const feed = find('.chat-messages-feed');
    await until(() => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 2, 'The photo on show covered the newest message');
    yield 'tray-single';
    const kept = trayMedia()[0].querySelector('img');
    drag('drop', find('.chat-messages-feed'), [high, movie, notes]);
    await until(() => document.querySelectorAll('#chat-attachment-tray .tray-done').length === 4, 'The other files were not sent to the server');
    check(trayMedia().length === 3 && trayMedia()[0].querySelector('img') === kept && trayMedia()[2].querySelector('video')
      && find('.tray-file').title === 'notes.pdf', 'Photos and videos share the carousel, other files stay as cards');
    check(trayNow() === 'portrait.png', `The carousel moves to what just arrived: ${trayNow()}`);
    yield 'tray-several';
    find('.tray-carousel .image-carousel-arrow--next').click();
    await until(() => trayNow() === 'trip.webm', 'The arrow did not move the carousel');
    yield 'tray-video';
    find('.tray-media:not([inert]) .tray-media-open').click();
    await settle();
    check(find('.attachment-lightbox .lightbox-counter').textContent.includes('3') && document.querySelector('.attachment-lightbox video'),
      'A click opens the video large, among the others');
    yield 'tray-lightbox';
    find('.attachment-lightbox .lightbox-close').click();
    await until(() => !document.querySelector('.attachment-lightbox'), 'The large video did not close');
    find('.tray-media:not([inert]) [data-tray-remove]').focus();
    document.activeElement.click();
    await settle();
    check(trayMedia().length === 2 && trayNow() === 'portrait.png' && document.activeElement?.matches('.tray-media:not([inert]) [data-tray-remove]'),
      'Removing the last one falls back to the one before it, keeping the keyboard there');
    find('#btn-send-message').click();
    await until(() => sent()?.attachmentIds?.length === 3 || sent()?.attachments?.length === 3, `What is on show is what goes: ${JSON.stringify(sent())}`);
    await until(() => trayMedia().length === 0, 'The tray must empty with the message');
    view.destroy();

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
    const dropped = new ForumView(root, session.client, session.serverStore, 'forum', () => {});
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
    dropped.destroy();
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
    ];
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
      readAttachment: async () => ok({ data: await (await fetch('/attachments/direct-640x420')).arrayBuffer(), mime: 'image/svg+xml' }),
      pendingPeers: () => ok([]),
      onEvent: () => () => {},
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
