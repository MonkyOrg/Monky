/**
 * Nina and Rafa as real web clients of Monky, in a headless browser. The
 * protocol members of `member.js` can talk and vote, but only a real client
 * joins a call and shares a screen.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { repoRoot } from '../qa.js';
import { Page } from './page.js';
import { MONKY_MINIAPPS_URL, MONKY_WEB_APP_URL, QUALITY_PRESET_REVISION } from '../../packages/shared/dist/index.js';

const webRoot = path.join(repoRoot, 'apps', 'client', 'dist-web');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2',
  '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.txt': 'text/plain',
};

function browserPath() {
  const candidates = [
    process.env.MONKY_DOCS_BROWSER,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ];
  const found = candidates.find(candidate => candidate && fs.existsSync(candidate));
  if (!found) throw new Error('No Chrome or Edge found. Set MONKY_DOCS_BROWSER to its executable.');
  return found;
}

/** Serves the web client at `/` and the recordings to share at `/shared/`, both from loopback. */
async function serveFiles(mediaDir) {
  const server = http.createServer((request, response) => {
    const url = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const [root, relative] = url.startsWith('/shared/') ? [mediaDir, url.slice(8)] : [webRoot, url === '/' ? 'index.html' : url.slice(1)];
    const file = path.resolve(root, relative);
    if (!file.startsWith(path.resolve(root) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    const { size } = fs.statSync(file);
    const headers = { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'accept-ranges': 'bytes' };
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    const start = range ? Number(range[1]) : 0;
    const end = range && range[2] ? Number(range[2]) : size - 1;
    response.writeHead(range ? 206 : 200, {
      ...headers, 'content-length': end - start + 1, ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
    });
    fs.createReadStream(file, { start, end }).on('error', () => response.destroy()).pipe(response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

/**
 * Runs in the page before the app: the browser's own capture dialog is the one
 * step nobody can click headless, so it hands over a recording instead. The
 * rest (encoding, transport, watching) is the app's.
 */
function captureRecordings() {
  let next = null;
  window.docsShareNext = (url, label, start, rate) => { next = { url, label, start, rate }; };
  navigator.mediaDevices.getDisplayMedia = async () => {
    if (!next) throw new DOMException('Nothing to share', 'NotAllowedError');
    const { url, label, start, rate } = next;
    next = null;
    const video = document.createElement('video');
    Object.assign(video, { src: url, muted: true, loop: true, playsInline: true });
    video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:.01;pointer-events:none';
    document.body.append(video);
    await new Promise((resolve, reject) => {
      video.addEventListener('loadeddata', resolve, { once: true });
      video.addEventListener('error', () => reject(video.error), { once: true });
    });
    video.currentTime = start ?? 0;
    video.playbackRate = rate ?? 1;
    await video.play();
    const stream = video.captureStream();
    const [track] = stream.getVideoTracks();
    for (const audio of stream.getAudioTracks()) stream.removeTrack(audio);
    Object.defineProperty(track, 'label', { value: label });
    return stream;
  };
}

/**
 * Bots' miniapps only open inside the published web app. This disposable
 * browser is served from loopback, so the miniapps page is told to accept it.
 */
async function allowMiniapps(page, origin) {
  page.listeners.set('Fetch.requestPaused', [async ({ requestId, responseStatusCode, responseHeaders = [] }) => {
    try {
      const { body, base64Encoded } = await page.send('Fetch.getResponseBody', { requestId });
      const html = Buffer.from(body, base64Encoded ? 'base64' : 'utf8').toString('utf8').replaceAll(MONKY_WEB_APP_URL.slice(0, -1), origin);
      await page.send('Fetch.fulfillRequest', {
        requestId, responseCode: responseStatusCode, body: Buffer.from(html).toString('base64'),
        responseHeaders: responseHeaders.filter(({ name }) => !/^(content-security-policy|x-frame-options|content-encoding|content-length)$/i.test(name)),
      });
    } catch (error) {
      console.error(`The miniapps page could not be prepared: ${error.message}`);
    }
  }]);
  await page.send('Fetch.enable', { patterns: [{ urlPattern: `${MONKY_MINIAPPS_URL}*`, requestStage: 'Response' }] });
}

/** Writes the identity the server already knows into the web client's own storage format. */
function storeIdentity(privateKeyBase64, publicKey) {
  return `(async () => {
    const der = Uint8Array.from(atob(${JSON.stringify(privateKeyBase64)}), c => c.charCodeAt(0));
    const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealedPrivateKey = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrappingKey, der);
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('monky', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('records');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const transaction = database.transaction('records', 'readwrite');
      transaction.objectStore('records').put({ version: 1, publicKey: ${JSON.stringify(publicKey)}, wrappingKey, iv, sealedPrivateKey }, 'identity');
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  })()`;
}

class WebMember {
  constructor(page, scene, nickname) {
    Object.assign(this, { page, scene, nickname });
  }

  async joinVoice(key = 'voice') {
    await this.page.click(`.channel-item[data-channel-id="${this.scene.context.channels[key].id}"]`);
    await this.page.waitFor('#stage-participants-area');
  }

  /** Shares one more recording, through the app's own share dialog. */
  async share({ file, label, start = 0, rate = 1 }) {
    const { page } = this;
    await page.eval(`window.docsShareNext(${JSON.stringify(`/shared/${file}`)}, ${JSON.stringify(label)}, ${start}, ${rate})`);
    await page.click('#stage-btn-screen');
    await page.waitFor('.screen-share-picker-card');
    const button = await page.eval(`!!document.querySelector('#btn-share-add')`) ? '#btn-share-add' : '#btn-share';
    await page.waitUntil(`document.querySelector('${button}')?.disabled === false`, `${this.nickname} to be able to share`);
    await page.click(button);
    // From the third screen on, the app asks before adding one more.
    await page.waitUntil(`!document.querySelector('.screen-share-picker-card') || !!document.querySelector('.dialog-card .btn-primary')`, 'the share to go on');
    if (await page.eval(`!!document.querySelector('.dialog-card .btn-primary')`)) await page.click('.dialog-card .btn-primary');
    await page.waitUntil(`!document.querySelector('.screen-share-picker-card')`, `${this.nickname}'s share to start`, 30_000);
  }
}

/** One browser, one isolated context per person. Closes the protocol member each one replaces. */
export async function startWebMembers(run, scene, language, mediaDir, { gamesPort, scale = 1 } = {}) {
  if (!fs.existsSync(path.join(webRoot, 'index.html'))) throw new Error('Build the web client first: npm run build:web --workspace=apps/client');
  const files = await serveFiles(mediaDir);
  const origin = `http://127.0.0.1:${files.address().port}`;
  const profile = path.join(run.root, 'browser');
  const browser = spawn(browserPath(), [
    '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--lang=${language}`, `--force-device-scale-factor=${scale}`,
    '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion,WebRtcHideLocalIpsWithMdns',
    // A page of the internet may not reach loopback, where the bot of the scene serves its games.
    ...(gamesPort ? [`--ip-address-space-overrides=127.0.0.1:${gamesPort}=public`] : []),
    'about:blank',
  ], { stdio: 'ignore' });
  const exited = once(browser, 'exit');
  const close = async () => {
    for (const page of pages) page.close();
    // Asking the browser to close ends every process of its tree; the PID alone would leave some behind.
    await root?.send('Browser.close').catch(() => {});
    root?.close();
    await Promise.race([exited, delay(5_000)]);
    if (browser.exitCode === null) browser.kill();
    files.close();
    files.closeAllConnections();
  };
  let root;
  const pages = [];
  try {
    let port;
    let browserUrl;
    for (let attempt = 0; attempt < 100 && !port; attempt++) {
      await delay(100);
      [port, browserUrl] = await fs.promises.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')
        .then(contents => contents.split('\n'), () => []);
    }
    if (!port) throw new Error('The browser of the web members did not start.');
    root = new Page(`ws://127.0.0.1:${port}${browserUrl.trim()}`);
    await root.opened;
    const members = {};
    for (const [key, member] of Object.entries(scene.members)) {
      const avatar = scene.avatars[key];
      member.close();
      const { browserContextId } = await root.send('Target.createBrowserContext');
      const { targetId } = await root.send('Target.createTarget', { url: 'about:blank', browserContextId, width: 1280, height: 800, newWindow: true });
      const page = new Page(`ws://127.0.0.1:${port}/devtools/page/${targetId}`);
      await page.opened;
      pages.push(page);
      await page.send('Page.enable');
      await page.setViewport(1280, 800);
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${captureRecordings})()` });
      await page.send('Page.navigate', { url: `${origin}/` });
      await page.waitUntil(`location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete'`, 'the web client');
      await page.eval(storeIdentity(member.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), member.publicKey));
      const saved = {
        monky_nickname: member.nickname, monky_avatar: avatar, monky_language: language,
        monky_settings: JSON.stringify({ onboardingCompleted: true, qualityPreset: 'QHD', qualityPresetRevision: QUALITY_PRESET_REVISION }),
        monky_saved_servers: JSON.stringify([{
          host: '127.0.0.1', port: scene.context.port, name: scene.text.server, password: scene.password, lastConnected: Date.now(),
        }]),
      };
      await page.eval(`Object.entries(${JSON.stringify(saved)}).forEach(([key, value]) => localStorage.setItem(key, value))`);
      await page.send('Page.reload');
      await delay(800);
      await allowMiniapps(page, origin);
      members[key] = new WebMember(page, scene, member.nickname);
      await page.click('.server-rail-item, .server-rail-avatar');
      await page.waitFor(`[data-channel-id="${scene.context.channels.voice.id}"]`);
    }
    return { members, close };
  } catch (error) {
    await close();
    throw error;
  }
}
