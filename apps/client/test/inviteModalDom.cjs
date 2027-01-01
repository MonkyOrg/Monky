const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { generateKeyPairSync, sign } = require('node:crypto');
const clientRoot = path.resolve(__dirname, '..');

// "Invite friends" copies one invitation with every useful address, and whoever
// opens it signs in only to the address that proves to be the invited server.
if (!process.versions.electron) {
  const { test } = require('node:test');
  test('one invitation carries the useful addresses, and joining picks the one that is the server', { timeout: 120000 }, async (t) => {
    const parent = path.join(clientRoot, 'dist-test');
    fs.mkdirSync(parent, { recursive: true });
    const profile = fs.mkdtempSync(path.join(parent, 'invite-modal-'));
    const env = { ...process.env, MONKY_INVITE_MODAL_PROFILE: profile, MONKY_HOME: path.join(profile, 'cli') };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require('electron'), [__filename], { cwd: clientRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const log = chunk => { output = (output + chunk.toString()).slice(-18000); };
    child.stdout.on('data', log);
    child.stderr.on('data', log);
    const deadline = setTimeout(() => child.kill(), 105000);
    t.after(async () => {
      clearTimeout(deadline);
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    });
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, output);
  });
} else {
  const { app, BrowserWindow } = require('electron');
  const { parseServerInviteLink, serverIdentityProbe } = require('@monky/shared');
  app.disableHardwareAcceleration();
  app.setPath('userData', process.env.MONKY_INVITE_MODAL_PROFILE);
  app.setPath('sessionData', process.env.MONKY_INVITE_MODAL_PROFILE);
  app.on('window-all-closed', () => {});
  let vite;
  let browser;
  let deadline;
  let probeServer;
  const finish = async code => {
    clearTimeout(deadline);
    if (browser && !browser.isDestroyed()) browser.destroy();
    probeServer?.closeAllConnections();
    probeServer?.close();
    await vite?.close();
    app.exit(code);
  };

  const pair = generateKeyPairSync('ed25519');
  const keyOf = keys => keys.publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  const stranger = generateKeyPairSync('ed25519');
  let answering = pair;
  let probes = 0;

  app.whenReady().then(async () => {
    probeServer = http.createServer((request, response) => {
      probes++;
      const nonce = new URL(request.url, 'http://fixture').searchParams.get('nonce') ?? '';
      const serverKey = keyOf(answering);
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({
        serverKey, signature: sign(null, Buffer.from(serverIdentityProbe(nonce, serverKey)), answering.privateKey).toString('hex'),
      }));
    });
    await new Promise(resolve => { probeServer.listen(0, '127.0.0.1', resolve); });
    const probePort = probeServer.address().port;

    const { createServer } = await import('vite');
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'), logLevel: 'error',
      cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
      plugins: [{
        name: 'invite-modal-fixture',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url !== '/__invite_modal__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><html><head><link rel="stylesheet" href="/styles/fonts.css"><link rel="stylesheet" href="/styles/theme.css"></head>'
              + '<body><div id="app"></div></body></html>');
          });
        },
      }],
    });
    await new Promise((resolve, reject) => {
      vite.httpServer.once('error', reject);
      vite.httpServer.listen(0, '127.0.0.1', resolve);
    });
    browser = new BrowserWindow({
      show: false, width: 900, height: 900, useContentSize: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true },
    });
    deadline = setTimeout(() => { console.error('Invite modal DOM timed out'); void finish(1); }, 95000);
    const run = source => browser.webContents.executeJavaScript(source, true);
    const waitFor = async (expression, message) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (await run(expression)) return;
        await run('new Promise(resolve => requestAnimationFrame(resolve))');
      }
      assert.fail(`${message}: ${JSON.stringify(await run('window.fixture.state()'))}`);
    };
    const copied = async () => {
      await run('window.fixture.copied.length = 0; document.querySelector("#btn-copy-invite").click()');
      await waitFor('window.fixture.copied.length === 1', 'the button copies the invitation');
      const parsed = parseServerInviteLink(await run('window.fixture.copied[0]'));
      assert.ok(parsed.ok);
      return parsed.invite;
    };
    const openInvite = async options => {
      await run(`window.fixture.closeAll()`);
      await waitFor('!document.querySelector(".modal-backdrop")', 'the previous dialog closes');
      await run(`window.fixture.openInvite(${JSON.stringify(options)})`);
      await waitFor('document.querySelector("#invite-loading-tag")?.hidden === true', 'the addresses load');
    };
    const press = async (keyCode, char) => {
      browser.webContents.sendInputEvent({ type: 'keyDown', keyCode });
      if (char) browser.webContents.sendInputEvent({ type: 'char', keyCode: char });
      browser.webContents.sendInputEvent({ type: 'keyUp', keyCode });
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    };
    const audiences = () => run('[...document.querySelectorAll("[data-invite-audience]")].map(item => item.dataset.inviteAudience)');

    try {
      await browser.loadURL(`http://127.0.0.1:${vite.httpServer.address().port}/__invite_modal__`);
      const serverKey = keyOf(pair);
      const failure = await run(`(${setupFixture.toString()})(${JSON.stringify(serverKey)}).then(() => null, error => error.stack || String(error))`);
      if (failure) throw new Error(failure);

      // One click is the whole path: every useful address and the password are already in.
      await openInvite({ identityProof: true });
      assert.deepEqual(await audiences(), ['home', 'vpn', 'internet']);
      assert.ok(await run('document.querySelector("#invite-advanced-panel").hidden'), 'addresses stay in the advanced options');
      let invite = await copied();
      assert.deepEqual([invite.host, ...invite.direct.hosts].sort(), ['192.168.0.10', '203.0.113.7', '26.1.2.3'].sort());
      assert.equal(invite.serverKey, serverKey);
      assert.equal(invite.password, 'segredo');
      assert.equal(invite.name, 'Casa <b>x</b>');

      // By keyboard: the advanced options open, a switch takes an address out, and focus stays on it.
      await run('document.querySelector("#invite-advanced-toggle").focus()');
      await press('Enter', '\r');
      await waitFor('!document.querySelector("#invite-advanced-panel").hidden', 'Enter opens the advanced options');
      assert.equal(await run('document.querySelector("#invite-advanced-toggle").getAttribute("aria-expanded")'), 'true');
      await press('Tab');
      const focused = 'document.activeElement?.dataset?.inviteAddress ?? ""';
      const first = await run(focused);
      assert.match(first, /203\.0\.113\.7/);
      await press('Space', ' ');
      assert.equal(await run(focused), first, 'the switch keeps the focus');
      assert.deepEqual(await audiences(), ['home', 'vpn']);
      invite = await copied();
      assert.ok(![invite.host, ...invite.direct?.hosts ?? []].includes('203.0.113.7'));

      // The password leaves with its switch.
      await run('document.querySelector("#chk-invite-password").click()');
      assert.equal((await copied()).password, undefined);

      // Without any address there is nothing to copy, and the dialog says why.
      await run('document.querySelectorAll("input[data-invite-address]:checked").forEach(input => input.click())');
      assert.ok(await run('document.querySelector("#btn-copy-invite").disabled && !!document.querySelector(".invite-audience-problem")'));

      // Another address: an invalid one is refused on its field, a valid one joins the list switched on.
      await run('document.querySelector("#invite-add-toggle").click()');
      await waitFor('document.activeElement?.id === "input-custom-ip"', 'the field gets the focus');
      await run('document.querySelector("#input-custom-ip").value = "not a host"; document.querySelector("#invite-add-panel").requestSubmit()');
      assert.equal(await run('document.querySelector("#input-custom-ip").getAttribute("aria-invalid")'), 'true');
      await run('document.querySelector("#input-custom-ip").value = "casa.example"; document.querySelector("#invite-add-panel").requestSubmit()');
      invite = await copied();
      assert.deepEqual([invite.host, invite.direct], ['casa.example', undefined]);
      assert.equal(await run('document.activeElement?.id'), 'invite-add-toggle');

      // An older server cannot prove itself at several addresses: exactly one is chosen, by cards.
      await openInvite({ identityProof: false });
      await run('document.querySelector("#invite-advanced-toggle").click()');
      assert.equal(await run('document.querySelectorAll("#invite-address-choice [aria-pressed=true]").length'), 1);
      assert.equal((await copied()).direct, undefined);
      await run('[...document.querySelectorAll("button[data-invite-address]")].find(card => card.textContent.includes("26.1.2.3")).click()');
      assert.equal(await run('document.querySelectorAll("#invite-address-choice [aria-pressed=true]").length'), 1);
      invite = await copied();
      assert.deepEqual([invite.host, invite.direct], ['26.1.2.3', undefined]);

      // Joining: the main address never answers, the second one proves to be the server.
      const two = { v: 1, host: 'invite-offline.test', port: 3000, serverKey, password: 'segredo', direct: { port: probePort, hosts: ['127.0.0.1'] } };
      await run(`window.fixture.closeAll()`);
      await waitFor('!document.querySelector(".modal-backdrop")', 'the invite dialog closes');
      const join = async expected => {
        await run('window.fixture.sockets.length = 0; document.querySelector("[data-invite-join]").click()');
        await waitFor(`window.fixture.sockets.includes(${JSON.stringify(expected)})`, `the sign-in opens ${expected}`);
        await waitFor('!document.querySelector("[data-invite-join]").disabled', 'the attempt ends');
        assert.deepEqual(await run('[...new Set(window.fixture.sockets)]'), [expected], 'no other address is signed in to');
      };
      await run(`window.fixture.openJoin(${JSON.stringify(two)})`);
      await waitFor('!!document.querySelector("[data-invite-join]")', 'the review opens');
      assert.equal(probes, 0, 'nothing is contacted before accepting');
      await join(`ws://127.0.0.1:${probePort}`);
      assert.ok(probes > 0);

      // Another server at that address gets neither the password nor the account.
      answering = stranger;
      await join('ws://invite-offline.test:3000');
      console.log('Invite modal DOM passed');
      await finish(0);
    } catch (error) {
      console.error(error);
      await finish(1);
    }
  }).catch(error => { console.error(error); void finish(1); });
}

async function setupFixture(serverKey) {
  localStorage.clear();
  const sockets = [];
  // Records the address and fails like an unreachable server: no network is touched.
  class RecordingWebSocket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(url) {
      super();
      this.readyState = 0;
      sockets.push(url);
      setTimeout(() => {
        this.readyState = 3;
        this.onerror?.(new Event('error'));
        this.onclose?.(new CloseEvent('close', { code: 1006 }));
      }, 0);
    }
    send() {}
    close() { this.readyState = 3; }
  }
  window.WebSocket = RecordingWebSocket;
  const identity = { clientId: 'c'.repeat(32), publicKey: 'p'.repeat(88) };
  window.api = { getIdentity: async () => identity, maximize: async () => {} };
  const copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { copied.push(text); } } });
  const [language, { connectionStore }, { joinInviteModal }, { inviteModal }, { sessionManager }, { serverStore }, { getActiveNetworkClient }] = await Promise.all([
    import('/i18n/index.ts'), import('/stores/connectionStore.ts'), import('/views/JoinInviteModal.ts'), import('/views/InviteModal.ts'),
    import('/core/SessionManager.ts'), import('/stores/serverStore.ts'), import('/core/NetworkClient.ts'),
  ]);
  language.setLanguage('pt-BR');
  sessionManager.install();
  connectionStore.setIdentity(identity);
  connectionStore.saveUserProfile('Tester');
  const realActive = sessionManager.getActive.bind(sessionManager);
  const restore = [];
  const closeAll = () => {
    inviteModal.close();
    joinInviteModal.close();
    restore.splice(0).forEach(undo => undo());
  };
  window.fixture = {
    sockets, copied, closeAll,
    openInvite: ({ identityProof }) => {
      const client = getActiveNetworkClient();
      const { sendRequest, getCurrentServerUrl, getHttpBaseUrl } = client;
      restore.push(() => { Object.assign(client, { sendRequest, getCurrentServerUrl, getHttpBaseUrl }); sessionManager.getActive = realActive; });
      const address = { host: '192.168.0.10', port: 3000 };
      connectionStore.pinServerKey(address, serverKey);
      sessionManager.getActive = () => ({ ...address, password: 'segredo' });
      serverStore.serverDetails = { id: 'server', name: 'Casa <b>x</b>', hasPassword: true };
      client.getCurrentServerUrl = () => 'ws://192.168.0.10:3000';
      client.getHttpBaseUrl = () => '';
      client.sendRequest = async () => ({
        serverName: 'Casa <b>x</b>', port: 3000, ...(identityProof ? { identityProof: true } : {}),
        networkInterfaces: [
          { name: 'Wi-Fi', address: '192.168.0.10', family: 'IPv4', type: 'lan', description: 'Wi-Fi' },
          { name: 'Radmin VPN', address: '26.1.2.3', family: 'IPv4', type: 'vpn', description: 'Radmin VPN' },
          { name: 'IP Público', address: '203.0.113.7', family: 'IPv4', type: 'public', description: 'IP Público' },
          { name: 'Loopback', address: '127.0.0.1', family: 'IPv4', type: 'loopback', description: 'Loopback' },
        ],
      });
      void inviteModal.open();
    },
    openJoin: invite => { void joinInviteModal.open(invite); },
    state: () => ({ sockets, copied, focus: document.activeElement?.id, audience: document.querySelector('#invite-audience')?.textContent,
      join: document.querySelector('[data-invite-join]')?.textContent, toasts: [...document.querySelectorAll('[role=alert]')].map(item => item.textContent) }),
  };
}
