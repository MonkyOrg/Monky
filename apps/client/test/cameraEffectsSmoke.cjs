const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const clientRoot = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const profile = path.join(clientRoot, 'dist-test', `camera-effects-profile-${process.pid}`);
  fs.mkdirSync(profile, { recursive: true });
  const env = { ...process.env, MONKY_CAMERA_EFFECTS_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename, ...process.argv.slice(2)], { cwd: clientRoot, env, stdio: 'inherit' });
  const cleanup = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  child.once('error', error => { console.error(error); cleanup(); process.exitCode = 1; });
  child.once('exit', code => { cleanup(); process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', process.env.MONKY_CAMERA_EFFECTS_PROFILE);
  require('./fixtures/ciGraphics.cjs')(app);
  app.commandLine.appendSwitch('allow-loopback-in-peer-connection');
  const cpuCompositor = process.argv.includes('--cpu-compositor');
  let injectedCpuCompositors = 0;
  let safariWorkers = 0;
  app.on('window-all-closed', () => {});
  let vite, window, timeout;
  let blockModel = false;
  const externalRequests = [];
  const modelRequests = [];
  const deniedModelRequests = [];
  const finish = async code => {
    clearTimeout(timeout);
    if (window && !window.isDestroyed()) window.destroy();
    if (vite) await vite.close();
    app.exit(code);
  };
  app.whenReady().then(async () => {
    const packaged = process.argv.includes('--packaged');
    const { createServer, build } = await import('vite');
    const config = {
      configFile: path.join(clientRoot, 'vite.config.ts'),
      root: clientRoot,
      base: './',
      logLevel: 'error',
      cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
      worker: {
        format: 'es',
        plugins: () => [{
          name: 'camera-compositor-unavailable-fixture',
          enforce: 'pre',
          transform(code, id) {
            if (!cpuCompositor || !id.split('?')[0].endsWith('CameraGpuCompositor.ts')) return null;
            const replaced = code.replace(/const gl = canvas\.getContext\('webgl2', \{[\s\S]*?\}\);/, 'const gl = null;');
            if (replaced === code) throw new Error('CPU compositor fault injection no longer matches the context factory');
            injectedCpuCompositors++;
            return { code: replaced, map: null };
          },
        }],
      },
    };
    let fixture;
    let packagedModel = null;
    if (packaged) {
      const output = path.join(app.getPath('userData'), 'offline-build');
      await build({
        ...config,
        build: {
          outDir: output, emptyOutDir: true, target: 'esnext',
          rollupOptions: { input: path.join(clientRoot, 'test', 'fixtures', 'cameraEffects.html') },
        },
      });
      fixture = path.join(output, 'test', 'fixtures', 'cameraEffects.html');
      const assets = path.join(output, 'assets');
      const assetNames = fs.readdirSync(assets);
      const modelName = assetNames.find(name => name.startsWith('rvm-mobilenetv3-') && name.endsWith('.bin'));
      const manifestName = assetNames.find(name => name.startsWith('rvm-model-') && name.endsWith('.json'));
      if (!modelName || !manifestName || !assetNames.some(name => name.startsWith('RVM-LICENSE-'))
        || !assetNames.some(name => name.startsWith('LICENSE-')) || !assetNames.some(name => name.startsWith('SOURCES-'))) {
        throw new Error(`Offline fixture must include local RVM weights, graph and redistribution notices: ${JSON.stringify(assetNames)}`);
      }
      packagedModel = path.join(assets, modelName);
      const sourceInfo = JSON.parse(fs.readFileSync(
        path.join(clientRoot, 'src', 'renderer', 'assets', 'camera-effects', 'SOURCES.json'), 'utf8'));
      const hash = createHash('sha256').update(fs.readFileSync(packagedModel)).digest('hex');
      if (hash !== sourceInfo.model.sha256) throw new Error('Packaged model differs from the pinned licensed asset');
      const manifestHash = createHash('sha256').update(fs.readFileSync(path.join(assets, manifestName))).digest('hex');
      if (manifestHash !== sourceInfo.model.manifestSha256) throw new Error('Packaged graph differs from the approved model');
      for (const asset of sourceInfo.personModels) {
        for (const [file, expected] of [[asset.file, asset.sha256], [asset.manifest, asset.manifestSha256]]) {
          const { name, ext } = path.parse(file);
          const packed = assetNames.find(candidate => candidate.startsWith(`${name}-`) && candidate.endsWith(ext));
          if (!packed || createHash('sha256').update(fs.readFileSync(path.join(assets, packed))).digest('hex') !== expected) {
            throw new Error(`Packaged ${file} differs from the pinned licensed asset`);
          }
        }
      }
      console.log('CAMERA TEST offline assets ' + JSON.stringify({
        model: modelName, sha256: hash,
        manifest: manifestName, manifestSha256: manifestHash,
        worker: assetNames.filter(name => name.startsWith('cameraEffects.worker-')),
      }));
    } else {
      vite = await createServer({
        ...config,
        server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false,
          watch: { ignored: ['**/dist-test/**'] } },
        plugins: [{
          // Safari is one of the browsers without the track pipeline, and TensorFlow treats it differently inside workers.
          name: 'camera-safari-worker-fixture',
          transform(code, id) {
            if (!process.argv.includes('--without-track-generator') || !id.split('?')[0].endsWith('cameraEffects.worker.ts')) return null;
            safariWorkers++;
            return { code: `${code}\nfor (const [key, value] of [['vendor', 'Apple Computer, Inc.'], ['userAgent', 'Version/18.5 Safari/604.1']]) {
              Object.defineProperty(navigator, key, { configurable: true, value });
            }`, map: null };
          },
        }, {
          name: 'camera-effect-model-fault',
          configureServer(server) {
            server.middlewares.use((request, response, next) => {
              const url = new URL(request.url, 'http://127.0.0.1');
              if (!url.pathname.endsWith('rvm-mobilenetv3.bin') || url.searchParams.has('url')) return next();
              modelRequests.push(url.href);
              response.setHeader('Cache-Control', 'no-store');
              if (!blockModel) return next();
              deniedModelRequests.push(url.href);
              response.statusCode = 404;
              response.end('Camera smoke fixture: local model unavailable');
            });
          },
        }],
      });
      const http = vite.httpServer;
      if (!http) throw new Error('Missing Vite server');
      await new Promise((resolve, reject) => {
        http.once('error', reject);
        http.listen(0, '127.0.0.1', () => { http.removeListener('error', reject); resolve(); });
      });
      fixture = `http://127.0.0.1:${http.address().port}/test/fixtures/cameraEffects.html`;
    }
    window = new BrowserWindow({
      show: false, width: 1000, height: 900,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.setAudioMuted(true);
    window.webContents.on('console-message', (_event, level, message) => {
      if (message.startsWith('CAMERA TEST') || level === 3 || process.argv.includes('--camera-trace')) {
        console.log(`[camera ${packaged ? 'offline' : 'dev'}] ${message}`);
      }
    });
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url);
      const local = url.protocol === 'file:' || url.protocol === 'blob:' || url.protocol === 'data:'
        || url.hostname === '127.0.0.1' || url.hostname === 'localhost';
      if (!local) externalRequests.push(details.url);
      callback({ cancel: !local });
    });
    // The stall and transition phases (#848) made the packaged run longer than 5 minutes on CI runners; 'people' alone takes more than 6.
    timeout = setTimeout(() => { console.error('Camera effects smoke timed out'); void finish(1); },
      process.env.CI === 'true' ? 720000 : 240000);
    if (packaged) await window.loadFile(fixture);
    else await window.loadURL(fixture);
    await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 20000;
      const timer = setInterval(() => {
        if (window.cameraEffectsFixture) { clearInterval(timer); resolve(); }
        else if (Date.now() > deadline) { clearInterval(timer); reject(new Error('Camera fixture import failed')); }
      }, 30);
    })`);
    const ownershipOnly = process.argv.includes('--ownership-only');
    const chromaOnly = process.argv.includes('--chroma-only');
    const transitionsOnly = process.argv.includes('--transitions-only');
    const fpsOnly = process.argv.includes('--fps-only') || process.argv.includes('--quality-only');
    const keyColorsOnly = process.argv.includes('--key-colors-only');
    const gpuOnly = process.argv.includes('--gpu-only');
    const warmUpOnly = process.argv.includes('--warm-up-only');
    const peopleOnly = process.argv.includes('--people-only');
    const normalOnly = process.argv.includes('--normal-only');
    const stallOnly = process.argv.includes('--stall-only');
    const withoutTrackGenerator = process.argv.includes('--without-track-generator');
    if (withoutTrackGenerator) {
      // Exercise the main-thread fallback used where the worker track pipeline is unavailable.
      const removed = await window.webContents.executeJavaScript(
        'delete window.MediaStreamTrackGenerator; typeof window.MediaStreamTrackGenerator');
      if (removed !== 'undefined') throw new Error('The fallback fixture could not remove MediaStreamTrackGenerator');
    }
    const selectedPhases = [
      ...(ownershipOnly ? ['ownership'] : []), ...(keyColorsOnly ? ['key-colors'] : []),
      ...(fpsOnly ? ['quality'] : []), ...(transitionsOnly ? ['transitions'] : []), ...(chromaOnly ? ['chroma'] : []),
      ...(gpuOnly ? ['gpu'] : []), ...(warmUpOnly ? ['warm-up'] : []), ...(peopleOnly ? ['people'] : []),
      ...(normalOnly ? ['normal'] : []), ...(stallOnly ? ['stall'] : []),
      ...(withoutTrackGenerator || process.argv.includes('--browsers-only') ? ['browsers'] : []),
    ];
    // 'people' runs as its own command: software WebGL on CI runners takes minutes on it alone.
    const phases = selectedPhases.length ? selectedPhases
      : cpuCompositor ? ['chroma']
        : ['gpu', 'warm-up', 'ownership', 'key-colors', 'quality', 'transitions', 'stall', 'missing-model', 'normal', 'recovery'];
    let checks = 0;
    for (const phase of phases) {
      blockModel = phase === 'missing-model';
      console.log(`CAMERA TEST ${packaged ? 'offline' : 'dev'} phase ${phase}`);
      if (blockModel) await window.webContents.session.clearCache();
      if (blockModel && packagedModel) fs.renameSync(packagedModel, `${packagedModel}.smoke-missing`);
      try {
        const run = phase === 'gpu' ? runCameraGpuChecks : phase === 'warm-up' ? runMattingWarmUpChecks
          : phase === 'people' ? runPeopleChecks : phase === 'browsers' ? runBrowserDifferenceChecks : runCameraEffectsSmoke;
        checks += await window.webContents.executeJavaScript(`window.cameraEffectsTrace = ${process.argv.includes('--camera-trace')}; (${run.toString()})('${phase}')`, true);
      } finally {
        if (blockModel && packagedModel) fs.renameSync(`${packagedModel}.smoke-missing`, packagedModel);
      }
    }
    if (!selectedPhases.length && !cpuCompositor && !packaged && (!modelRequests.length || !deniedModelRequests.length)) {
      throw new Error('The real local model must be requested and its missing-file failure exercised');
    }
    if (externalRequests.length) throw new Error(`Unexpected external requests: ${externalRequests.join(', ')}`);
    if (withoutTrackGenerator && !safariWorkers) throw new Error('The Safari fixture did not reach the camera worker');
    if (cpuCompositor && !injectedCpuCompositors) throw new Error('CPU fallback fixture did not reach the worker context factory');
    console.log(`Camera effects ${phases.join(' + ')} (${packaged ? 'packaged offline' : 'dev'}${withoutTrackGenerator ? ', main-thread fallback' : ''}) smoke: ${checks} checks passed; no external requests`);
    await finish(0);
  }).catch(async error => { console.error(error); await finish(1); });
}

async function runBrowserDifferenceChecks() {
  const { videoService: service, cameraEffectsStore: store, CameraEffectsControl, RvmPersonMatting, t } = window.cameraEffectsFixture;
  let checks = 0;
  const check = (value, message) => { if (!value) throw new Error(message); checks++; };
  const within = (promise, message) => Promise.race([
    promise, new Promise((_, reject) => setTimeout(() => reject(new Error(message)), 20000)),
  ]);
  const until = async (probe, message) => {
    const end = performance.now() + 20000;
    while (!probe()) {
      if (performance.now() > end) throw new Error(message);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const track = CanvasCaptureMediaStreamTrack.prototype;
  const video = HTMLVideoElement.prototype;
  const requestFrame = Object.getOwnPropertyDescriptor(track, 'requestFrame');
  const original = {
    gum: navigator.mediaDevices.getUserMedia, play: HTMLMediaElement.prototype.play,
    callback: video.requestVideoFrameCallback, page: HTMLCanvasElement.prototype.getContext,
    worker: OffscreenCanvas.prototype.getContext, processor: window.MediaStreamTrackProcessor,
  };
  // Firefox and Safari read the camera through a <video>.
  delete window.MediaStreamTrackProcessor;
  const source = document.createElement('canvas');
  source.width = 160; source.height = 90;
  const context = source.getContext('2d');
  const draw = () => { context.fillStyle = '#00ff00'; context.fillRect(0, 0, 160, 90); };
  draw();
  const painting = setInterval(draw, 40);
  const captures = [];
  navigator.mediaDevices.getUserMedia = async () => {
    const stream = source.captureStream(30);
    captures.push(stream);
    return stream;
  };
  const container = document.createElement('div');
  document.body.append(container);
  let control = null;
  try {
    console.log('CAMERA TEST differences between browsers');
    service.stopCamera();
    await service.setCameraEffects({ mode: 'chroma', keyColor: '#00ff00', backgroundColor: '#1122dd', backgroundSource: 'color' });

    let published = 0;
    delete track.requestFrame;
    MediaStream.prototype.requestFrame = function () {
      published++;
      for (const output of this.getVideoTracks()) requestFrame.value.call(output);
    };
    video.requestVideoFrameCallback = () => 1;
    await within(service.startCamera(), 'The camera did not start with Firefox frames and silent video callbacks');
    await until(() => published > 5, 'Frames stopped when the browser withheld its video callbacks');
    check(true, 'Frames requested from the stream are published without video callbacks');
    service.stopCamera();
    Object.defineProperty(track, 'requestFrame', requestFrame);
    delete MediaStream.prototype.requestFrame;
    video.requestVideoFrameCallback = original.callback;

    let plays = 0;
    HTMLMediaElement.prototype.play = function () { plays++; return new Promise(() => {}); };
    const stuck = service.startCamera().then(() => null, error => error);
    await until(() => plays > 0, 'The effect never tried to play the camera');
    service.stopCamera();
    HTMLMediaElement.prototype.play = original.play;
    check((await within(stuck, 'A video that never plays held the camera'))?.name === 'AbortError', 'Stopping cancels a video that never plays');
    await within(service.startCamera(), 'The camera stayed stuck after a video that never played');
    check(service.getCameraState().status === 'ready', 'The camera opens again after a video that never played');
    service.stopCamera();
    check(captures.every(stream => stream.getTracks().every(item => item.readyState === 'ended')), 'Every capture was released');
    check(!document.querySelector('body > video[aria-hidden="true"]'), 'The processing video leaves the page');

    const withoutGpu = getContext => function (type, attributes) {
      return type === 'webgl2' && attributes?.failIfMajorPerformanceCaveat ? null : getContext.call(this, type, attributes);
    };
    HTMLCanvasElement.prototype.getContext = withoutGpu(original.page);
    OffscreenCanvas.prototype.getContext = withoutGpu(original.worker);
    const failure = await RvmPersonMatting.create().then(() => null, error => error);
    check(failure?.code === 'acceleration', 'Missing hardware acceleration has its own explanation');
    for (const layout of ['full', 'quick']) {
      control = new CameraEffectsControl('', layout);
      container.innerHTML = control.renderHtml();
      control.attachEvents(container);
      const disabled = [...container.querySelectorAll('[data-camera-mode]')].filter(card => card.disabled);
      check(disabled.map(card => card.dataset.cameraMode).sort().join() === 'blur,color,image',
        `Without a GPU the ${layout} layout disables only the effects that find the person`);
      const hint = container.querySelector('[data-camera-acceleration]');
      check(hint.textContent === t('cameraEffects.accelerationHint') && hint.getBoundingClientRect().height > 0
        && disabled.every(card => card.getAttribute('aria-describedby') === hint.id), `The ${layout} layout says why`);
      control.cleanup();
      control = null;
    }
    return checks;
  } finally {
    window.MediaStreamTrackProcessor = original.processor;
    HTMLCanvasElement.prototype.getContext = original.page;
    OffscreenCanvas.prototype.getContext = original.worker;
    HTMLMediaElement.prototype.play = original.play;
    video.requestVideoFrameCallback = original.callback;
    Object.defineProperty(track, 'requestFrame', requestFrame);
    delete MediaStream.prototype.requestFrame;
    control?.cleanup();
    service.stopCamera();
    await store.update({ mode: 'off' });
    clearInterval(painting);
    container.remove();
    navigator.mediaDevices.getUserMedia = original.gum;
  }
}

async function runMattingWarmUpChecks() {
  const { RvmPersonMatting, DEFAULT_CAMERA_EFFECT_SETTINGS: defaults } = window.cameraEffectsFixture;
  let checks = 0;
  const check = (value, message) => { if (!value) throw new Error(message); checks++; };
  const prototype = WebGL2RenderingContext.prototype;
  const { linkProgram, drawElements } = prototype;
  let draws = 0;
  let linksAfterFirstDraw = 0;
  prototype.linkProgram = function (program) { if (draws) linksAfterFirstDraw++; return linkProgram.call(this, program); };
  prototype.drawElements = function (...args) { draws++; return drawElements.apply(this, args); };
  let matting;
  let bitmap;
  try {
    matting = await RvmPersonMatting.create();
    const source = new OffscreenCanvas(256, 144);
    const context = source.getContext('2d');
    context.fillStyle = '#2a6f3a';
    context.fillRect(0, 0, source.width, source.height);
    context.fillStyle = '#d9a37c';
    context.fillRect(96, 24, 64, 120);
    bitmap = await createImageBitmap(source);
    for (let frame = 0; frame < 2; frame++) {
      const output = await matting.render(bitmap, { ...defaults, mode: 'blur' }, null);
      check(output.width === source.width && output.height === source.height, 'Matting must keep the frame size');
      output.close();
    }
    check(draws > 0, 'The matting model must run on WebGL');
    // Compiling ~330 programs serially inside the first inference made the first blur slow (#878).
    // A handful of late programs (compositor, output upload, recurrent shapes) remain expected.
    check(linksAfterFirstDraw <= 16, `RVM programs must be compiled before the first inference: ${linksAfterFirstDraw} linked mid-inference`);
  } finally {
    prototype.linkProgram = linkProgram;
    prototype.drawElements = drawElements;
    bitmap?.close();
    await matting?.dispose();
  }
  return checks;
}

/** Two drawn people whose shoulders touch, then cross, seen by the real models. */
async function runPeopleChecks() {
  const { RvmPersonMatting, DEFAULT_CAMERA_EFFECT_SETTINGS: defaults } = window.cameraEffectsFixture;
  let checks = 0;
  const check = (value, message) => { if (!value) throw new Error(message); checks++; };
  const source = new OffscreenCanvas(640, 360);
  const context = source.getContext('2d');
  const oval = (x, y, width, height, color) => {
    context.fillStyle = color;
    context.beginPath(); context.ellipse(x, y, width, height, 0, 0, Math.PI * 2); context.fill();
  };
  const person = (x, y, size, shirt, skin) => {
    const at = (dx, dy, width, height, color) => oval(x + dx * size, y + dy * size, width * size, height * size, color);
    context.fillStyle = shirt;
    context.beginPath();
    context.roundRect(x - size * 2, y + size * 1.55, size * 4, size * 8, size * 0.9);
    context.fill();
    context.fillStyle = skin[1];
    context.fillRect(x - size * 0.45, y + size * 0.7, size * 0.9, size * 1.1);
    at(0, -0.25, 0.95, 1.2, '#1d1512');
    const light = context.createRadialGradient(x - size * 0.2, y - size * 0.1, size * 0.1, x, y, size * 1.3);
    light.addColorStop(0, skin[0]); light.addColorStop(1, skin[1]);
    at(0, 0.1, 0.78, 1.05, light);
    for (const side of [-1, 1]) {
      at(side * 0.33, -0.05, 0.16, 0.08, '#f4efe9');
      at(side * 0.33, -0.05, 0.075, 0.08, '#22160f');
      at(side * 0.33, -0.27, 0.2, 0.045, '#2a1b14');
      at(side * 0.09, 0.38, 0.05, 0.035, '#7a4a37');
    }
    at(0, 0.3, 0.12, 0.09, skin[1]);
    at(0, 0.66, 0.28, 0.08, '#9c4640');
  };
  const wall = context.createLinearGradient(0, 0, 640, 360);
  wall.addColorStop(0, '#b9c2c9'); wall.addColorStop(1, '#7f8a94');
  context.filter = 'blur(1px)';
  const draw = (main, other) => {
    context.fillStyle = wall; context.fillRect(0, 0, 640, 360);
    person(other, 165, 40, '#5d2f35', ['#d9a688', '#a87054']);
    person(main, 130, 50, '#33262b', ['#e3b294', '#b57d60']);
    context.strokeStyle = '#d5d9dd'; context.lineWidth = 8;
    context.beginPath(); context.ellipse(main, 127, 56, 72, 0, Math.PI, Math.PI * 2); context.stroke();
    for (const side of [-1, 1]) oval(main + side * 58, 132, 14, 25, '#c9ced3');
  };
  draw(260, 420);
  const output = new OffscreenCanvas(source.width, source.height);
  const result = output.getContext('2d', { willReadFrequently: true });
  const settings = { ...defaults, mode: 'color', backgroundColor: '#00ff00' };
  const prototype = WebGL2RenderingContext.prototype;
  const { linkProgram, drawElements } = prototype;
  let draws = 0;
  let lateLinks = 0;
  prototype.linkProgram = function (program) { if (draws) lateLinks++; return linkProgram.call(this, program); };
  prototype.drawElements = function (...args) { draws++; return drawElements.apply(this, args); };
  const matting = await RvmPersonMatting.create();
  let pixels;
  const render = async personFocus => {
    const original = context.getImageData(0, 0, source.width, source.height).data;
    const bitmap = await createImageBitmap(source);
    try {
      const frame = await matting.render(bitmap, { ...settings, personFocus }, null);
      try { result.drawImage(frame, 0, 0); } finally { frame.close(); }
    } finally { bitmap.close(); }
    pixels = result.getImageData(0, 0, output.width, output.height).data;
    return (x, y) => {
      const at = (y * source.width + x) * 4;
      return [0, 1, 2].every(channel => Math.abs(pixels[at + channel] - original[at + channel]) < 40);
    };
  };
  try {
    let kept = await render('all');
    check(kept(260, 140) && kept(420, 170), 'Both people stay when everyone is in focus');
    check(kept(202, 132) && kept(318, 132), 'The headset stays with the person wearing it');
    check(!kept(40, 40) && !kept(600, 40), 'The wall behind them is replaced');
    for (let frame = 0; frame < 2; frame++) kept = await render('main');
    check(kept(260, 140) && kept(260, 330), 'The main person stays, face and body');
    check(!kept(420, 170) && !kept(455, 330), 'Someone touching the main person gets the background effect');
    kept = await render('all');
    check(kept(420, 170), 'Everyone comes back as soon as the choice changes');
    let other = 420;
    for (let main = 260; main < 380; main += 5) {
      draw(main, other -= 12);
      kept = await render('main');
      check(kept(main, 140) && kept(main, 330), `The main person stays while someone crosses behind them (${main})`);
    }
    check(!kept(other, 170) && !kept(other, 330), 'Whoever crossed behind stays out of focus on the other side');
    check(kept(375 - 58, 132) && kept(375 + 58, 132), 'The headset follows its owner');
    for (let frame = 0; frame < 6; frame++) await render('main');
    let changed = 0;
    for (let frame = 0; frame < 4; frame++) {
      const before = pixels;
      await render('main');
      for (let at = 1; at < pixels.length; at += 4) if (Math.abs(pixels[at] - before[at]) > 30) changed++;
    }
    console.log(`CAMERA TEST still image: ${changed} pixels flickered`);
    check(changed < 40, `Nothing may flicker while nobody moves: ${changed} pixels changed`);
    // A lamp next to the camera darkens the room and overexposes the hand held up beside the face.
    const darkRoom = () => {
      context.fillStyle = wall; context.fillRect(0, 0, 640, 360);
      person(300, 130, 50, '#33262b', ['#e3b294', '#b57d60']);
      context.fillStyle = 'rgba(0, 0, 0, 0.87)'; context.fillRect(0, 0, 640, 360);
    };
    const stroke = (width, color, points) => {
      context.strokeStyle = color; context.lineWidth = width;
      context.beginPath(); points.forEach(([x, y]) => context.lineTo(x, y)); context.stroke();
    };
    context.lineCap = 'round';
    darkRoom();
    stroke(40, '#c9a48d', [[452, 350], [446, 235]]);
    oval(446, 205, 34, 38, '#fffaf0');
    for (const [x, y] of [[414, 128], [436, 112], [458, 114], [480, 132]]) {
      stroke(14, '#fffaf0', [[446 + (x - 446) * 0.6, 190], [x, y]]);
    }
    stroke(14, '#fffaf0', [[424, 212], [396, 180]]);
    matting.reset();
    for (let frame = 0; frame < 8; frame++) kept = await render('all');
    // Over the green background, the red channel tells how much of the white palm is left.
    let palm = 0;
    for (let y = 205; y < 230; y++) for (let x = 434; x < 459; x++) palm += pixels[(y * source.width + x) * 4] / 625;
    console.log(`CAMERA TEST strong light: palm ${palm.toFixed(0)} of 255`);
    check(palm > 220, `A hand lit by a strong light stays: ${palm.toFixed(0)} of 255`);
    const sameColors = (x, y) => {
      const at = (y * source.width + x) * 4;
      const original = context.getImageData(x, y, 1, 1).data;
      return [0, 1, 2].every(channel => Math.abs(pixels[at + channel] - original[channel]) < 6);
    };
    check(sameColors(300, 140) && sameColors(300, 330), 'Whoever is in the dark behind that light keeps the camera colors');
    check(!kept(60, 60) && !kept(590, 60), 'The dark room behind that light is replaced');
    darkRoom();
    matting.reset();
    for (let frame = 0; frame < 8; frame++) kept = await render('all');
    check(sameColors(300, 140) && sameColors(300, 330), 'Someone in a dark room without a strong light stays');
    check(!kept(60, 60) && !kept(590, 60), 'The dark room is still replaced');
    check(lateLinks <= 16, `People programs must be compiled before the first inference: ${lateLinks} linked mid-inference`);
  } finally {
    prototype.linkProgram = linkProgram;
    prototype.drawElements = drawElements;
    await matting.dispose();
  }
  return checks;
}

async function runCameraGpuChecks() {
  const { CameraGpuCompositor, CameraCpuBackgroundBlur, DEFAULT_CAMERA_EFFECT_SETTINGS: defaults, applyChromaKey } = window.cameraEffectsFixture;
  let checks = 0;
  const check = (value, message) => { if (!value) throw new Error(message); checks++; };
  const gpu = CameraGpuCompositor.create();
  check(gpu !== null, 'GPU parity requires an actual WebGL2 context');
  const source = new OffscreenCanvas(127, 65);
  const context = source.getContext('2d', { willReadFrequently: true });
  const output = new OffscreenCanvas(source.width, source.height);
  const result = output.getContext('2d', { willReadFrequently: true });
  let bitmap, background;
  const capture = (settings, mask = null, compositor = gpu) => {
    const frame = compositor.render(bitmap, settings, mask, background ?? null);
    output.width = frame.width;
    output.height = frame.height;
    try { result.drawImage(frame, 0, 0); } finally { frame.close(); }
    return result.getImageData(0, 0, output.width, output.height).data;
  };
  const mask = new ImageData(new Uint8ClampedArray([255, 255, 255, 0]), 1, 1);
  try {
    const input = context.createImageData(source.width, source.height);
    let seed = 704;
    for (let offset = 0; offset < input.data.length; offset++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      input.data[offset] = offset % 4 === 3 ? 255 : seed >>> 24;
    }
    context.putImageData(input, 0, 0);
    bitmap = await createImageBitmap(source);
    for (const keyColor of ['#00ff00', '#0000ff', '#ff00ff', '#ff0000', '#000000', '#ffffff', '#808080', '#102010', '#101f10']) {
      for (const [keyTolerance, keySoftness, spillReduction] of [[5, 1, 0], [25, 10, 50], [60, 30, 100]]) {
        const settings = { ...defaults, mode: 'chroma', keyColor, keyTolerance, keySoftness, spillReduction, backgroundColor: '#152a3f' };
        const reference = new Uint8ClampedArray(input.data);
        applyChromaKey(reference, settings);
        const actual = capture(settings);
        let maximum = 0;
        for (let offset = 0; offset < actual.length; offset += 4) {
          const alpha = reference[offset + 3] / 255;
          for (let channel = 0; channel < 3; channel++) {
            const expected = Math.round(reference[offset + channel] * alpha + [21, 42, 63][channel] * (1 - alpha));
            maximum = Math.max(maximum, Math.abs(actual[offset + channel] - expected));
          }
        }
        check(actual.every((value, index) => index % 4 !== 3 || value === 255), 'GPU composition must remain opaque');
        check(maximum <= 2, `GPU/CPU parity, orientation and spill ${keyColor}/${keyTolerance}: maximum error ${maximum}`);
      }
    }
    for (const alpha of [0, 128, 255]) {
      mask.data[3] = alpha;
      const actual = capture({ ...defaults, mode: 'color', backgroundColor: '#152a3f' }, mask);
      let maximum = 0;
      for (let offset = 0; offset < actual.length; offset += 4) {
        for (let channel = 0; channel < 3; channel++) {
          const expected = Math.round(input.data[offset + channel] * alpha / 255 + [21, 42, 63][channel] * (1 - alpha / 255));
          maximum = Math.max(maximum, Math.abs(actual[offset + channel] - expected));
        }
      }
      check(maximum <= 2, `GPU segmentation alpha ${alpha} preserves foreground, background and orientation: ${maximum}`);
    }
    const spatialMask = new ImageData(new Uint8ClampedArray([
      255, 255, 255, 255, 255, 255, 255, 0,
      255, 255, 255, 0, 255, 255, 255, 255,
    ]), 2, 2);
    const spatial = capture({ ...defaults, mode: 'color', backgroundColor: '#152a3f' }, spatialMask);
    for (const [x, y, opaque] of [[0, 0, true], [126, 0, false], [0, 64, false], [126, 64, true]]) {
      const offset = (y * source.width + x) * 4;
      check([0, 1, 2].every(channel => Math.abs(spatial[offset + channel] - (opaque ? input.data[offset + channel] : [21, 42, 63][channel])) <= 1),
        'Scaled spatial mask preserves orientation and full-resolution foreground pixels');
    }
    bitmap.close();
    source.width = source.height = 40;
    context.fillStyle = '#00ff00'; context.fillRect(0, 0, 40, 40);
    bitmap = await createImageBitmap(source);
    const image = new OffscreenCanvas(120, 40);
    const imageContext = image.getContext('2d');
    imageContext.fillStyle = '#0000ff'; imageContext.fillRect(0, 0, 120, 40);
    imageContext.fillStyle = '#bb2200'; imageContext.fillRect(40, 0, 40, 20);
    imageContext.clearRect(40, 20, 40, 20);
    imageContext.fillStyle = 'rgba(187, 34, 0, 0.5)'; imageContext.fillRect(40, 20, 20, 20);
    background = await createImageBitmap(image, { premultiplyAlpha: 'none' });
    mask.data[3] = 0;
    for (const mode of ['chroma', 'image']) {
      const actual = capture({ ...defaults, mode, backgroundSource: 'image', backgroundColor: '#152a3f' }, mask);
      for (const [x, y, expected] of [[3, 3, [187, 34, 0]], [36, 3, [187, 34, 0]], [3, 36, [104, 38, 32]], [36, 36, [21, 42, 63]]]) {
        const offset = (y * 40 + x) * 4;
        check(expected.every((value, index) => Math.abs(actual[offset + index] - value) <= 2),
          `${mode}: image cover, alpha, resize and vertical orientation: ${Array.from(actual.slice(offset, offset + 4))}`);
      }
    }
    background.close(); background = undefined;
    for (const [width, height, blurRadius] of [[32, 18, 4], [128, 72, 16], [256, 144, 32]]) {
      bitmap.close();
      source.width = width; source.height = height;
      context.fillStyle = '#cd3219'; context.fillRect(0, 0, width, height);
      bitmap = await createImageBitmap(source);
      const actual = capture({ ...defaults, mode: 'blur', blurRadius }, mask);
      check(actual.every((value, index) => Math.abs(value - [205, 50, 25, 255][index % 4]) <= 1),
        `Blur ${width}x${height}/${blurRadius} preserves color and clamps edges without transparent borders`);
    }
    bitmap.close();
    context.fillStyle = '#000000'; context.fillRect(0, 0, source.width, source.height);
    context.fillStyle = '#ffffff';
    for (let x = 0; x < source.width; x += 4) context.fillRect(x, 0, 2, source.height);
    bitmap = await createImageBitmap(source);
    const blurred = capture({ ...defaults, mode: 'blur', blurRadius: 32 }, mask);
    const middle = [];
    for (let x = 16; x < source.width - 16; x++) middle.push(blurred[(Math.floor(source.height / 2) * source.width + x) * 4]);
    check(Math.max(...middle) - Math.min(...middle) < 30 && middle.every(value => value > 90 && value < 165),
      'GPU blur actually removes background detail rather than only resampling it');
    bitmap.close();
    context.fillStyle = '#808080'; context.fillRect(0, 0, source.width, source.height);
    context.fillStyle = '#ff0000'; context.fillRect(100, 30, 56, 98);
    bitmap = await createImageBitmap(source);
    const person = new ImageData(source.width, source.height);
    for (let y = 30; y < 128; y++) for (let x = 100; x < 156; x++) person.data[(y * source.width + x) * 4 + 3] = 255;
    const maskCanvas = new OffscreenCanvas(source.width, source.height);
    maskCanvas.getContext('2d').putImageData(person, 0, 0);
    const cpu = new CameraCpuBackgroundBlur();
    const cpuCanvas = new OffscreenCanvas(source.width, source.height);
    const cpuContext = cpuCanvas.getContext('2d', { willReadFrequently: true });
    const originalExtension = WebGL2RenderingContext.prototype.getExtension;
    let gpuBytes;
    try {
      WebGL2RenderingContext.prototype.getExtension = function(name) {
        return name === 'EXT_color_buffer_float' ? null : originalExtension.call(this, name);
      };
      gpuBytes = CameraGpuCompositor.create();
    } finally { WebGL2RenderingContext.prototype.getExtension = originalExtension; }
    try {
      for (const blurRadius of [4, 9, 16, 32]) {
        const settings = { ...defaults, mode: 'blur', blurRadius };
        const gpuPixels = capture(settings, person);
        const bytePixels = capture(settings, person, gpuBytes);
        cpu.draw(cpuContext, bitmap, maskCanvas, settings);
        const cpuPixels = cpuContext.getImageData(0, 0, source.width, source.height).data;
        for (const [backend, pixels] of [['GPU', gpuPixels], ['GPU without float render targets', bytePixels], ['CPU', cpuPixels]]) {
          for (const [x, y] of [[96, 72], [159, 72], [128, 26], [128, 132]]) {
            const offset = (y * source.width + x) * 4;
            const pixel = Array.from(pixels.slice(offset, offset + 4));
            check(pixel.slice(0, 3).every(value => Math.abs(value - 128) <= 3),
              `${backend} blur ${blurRadius} must not expand or smear foreground colors into the background contour: ${pixel}`);
          }
        }
      }
      bitmap.close();
      context.fillStyle = '#000000'; context.fillRect(0, 0, source.width, source.height);
      context.fillStyle = '#ffffff'; context.fillRect(40, 0, 9, source.height);
      bitmap = await createImageBitmap(source);
      maskCanvas.getContext('2d').clearRect(0, 0, source.width, source.height);
      for (const blurRadius of [4, 32]) {
        const settings = { ...defaults, mode: 'blur', blurRadius };
        const gpuPixels = capture(settings, mask);
        cpu.draw(cpuContext, bitmap, maskCanvas, settings);
        const cpuPixels = cpuContext.getImageData(0, 0, source.width, source.height).data;
        for (const [backend, pixels] of [['GPU', gpuPixels], ['CPU', cpuPixels]]) {
          let mass = 0, position = 0;
          for (let x = 0; x < source.width; x++) {
            const value = pixels[(Math.floor(source.height / 2) * source.width + x) * 4];
            mass += value; position += x * value;
          }
          check(mass > 0 && Math.abs(position / mass - 44) <= 1,
            `${backend} blur preserves background registration instead of zooming it: centroid ${position / mass}`);
        }
      }
    } finally { cpu.dispose(); gpuBytes?.dispose(); }
    const gl = gpu.gl;
    const shared = CameraGpuCompositor.forMatting(gl);
    const matte = gl.createTexture();
    const rgba = new Uint8Array(source.width * source.height * 4);
    const alphaMask = new ImageData(source.width, source.height);
    const sourcePixels = new ImageData(source.width, source.height);
    for (let index = 0; index < rgba.length; index += 4) {
      const x = (index / 4) % source.width;
      const y = Math.floor(index / 4 / source.width);
      rgba.set([x % 256, y % 256, 173, [0, 32, 127, 192, 255][(x + y) % 5]], index);
      sourcePixels.data.set([rgba[index], rgba[index + 1], rgba[index + 2], 255], index);
      alphaMask.data.set([255, 255, 255, rgba[index + 3]], index);
    }
    bitmap.close();
    bitmap = await createImageBitmap(sourcePixels);
    background?.close();
    background = await createImageBitmap(new ImageData(new Uint8ClampedArray([13, 91, 189, 128]), 1, 1),
      { premultiplyAlpha: 'none' });
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, matte);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, source.width, source.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    const sharedCapture = async settings => {
      const frame = await shared.renderMatting(bitmap, settings, matte, background ?? null, async () => gl.finish());
      output.width = frame.width; output.height = frame.height;
      try { result.drawImage(frame, 0, 0); } finally { frame.close(); }
      return result.getImageData(0, 0, output.width, output.height).data;
    };
    try {
      for (const mode of ['color', 'image', 'blur']) {
        const settings = { ...defaults, mode, backgroundColor: '#152a3f' };
        const expected = capture(settings, alphaMask);
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
        const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE);
        const actual = await sharedCapture(settings);
        let maximum = 0;
        for (let index = 0; index < actual.length; index++) maximum = Math.max(maximum, Math.abs(actual[index] - expected[index]));
        check(maximum <= 2, `Native RVM alpha preserves orientation, fractional edges and ${mode} composition: error ${maximum}`);
        check(gl.getParameter(gl.CURRENT_PROGRAM) === program && gl.getParameter(gl.VERTEX_ARRAY_BINDING) === vao
          && gl.getParameter(gl.ACTIVE_TEXTURE) === activeTexture,
        'Matting restores the inference context program, VAO and texture unit');
        const legacy = await sharedCapture({ ...settings, personThreshold: 90, edgeSoftness: 0 });
        check(actual.every((value, index) => Math.abs(value - legacy[index]) <= 1),
          'Legacy cutout sliders must not harden or otherwise alter native RVM transparency');
      }
      const actual = await sharedCapture({ ...defaults, mode: 'color', backgroundColor: '#000000' });
      let maximum = 0;
      for (let index = 0; index < actual.length; index += 4) {
        for (let channel = 0; channel < 3; channel++) {
          maximum = Math.max(maximum, Math.abs(actual[index + channel] - Math.round(rgba[index + channel] * rgba[index + 3] / 255)));
        }
      }
      check(maximum <= 1, `Native foreground RGB and alpha match the CPU formula: error ${maximum}`);
    } finally { shared.dispose(); gl.deleteTexture(matte); }
    check(!gl.isContextLost(), 'Disposing a shared compositor must not destroy TensorFlow-owned WebGL');
    let missingMask = false;
    try { capture({ ...defaults, mode: 'color' }); } catch (error) { missingMask = error.code === 'processing'; }
    check(missingMask, 'GPU must reject missing masks instead of emitting raw frames');
    const loss = gpu.gl.getExtension('WEBGL_lose_context');
    check(!!loss, 'Context-loss fixture requires the actual WebGL extension');
    loss.loseContext();
    await new Promise(resolve => setTimeout(resolve, 30));
    let failedClosed = false;
    try { capture({ ...defaults, mode: 'chroma' }); } catch (error) { failedClosed = error.code === 'processing'; }
    check(failedClosed, 'Lost GPU context must fail closed, not return a raw or empty success frame');
  } finally {
    bitmap?.close();
    background?.close();
    gpu.dispose();
    gpu.dispose();
  }
  const recovered = CameraGpuCompositor.create();
  try {
    bitmap = await createImageBitmap(source);
    const frame = recovered.render(bitmap, { ...defaults, mode: 'chroma' }, null, null);
    check(frame.width === source.width && frame.height === source.height, 'A fresh compositor recovers after context loss');
    frame.close();
  } finally { bitmap.close(); recovered.dispose(); }
  return checks;
}

async function runCameraEffectsSmoke(phase) {
  const { videoService: service, cameraEffectsStore: store, CameraEffectsStore, CameraEffectsControl,
    settingsStore: settings, appEvents, t, CameraEffectError } = window.cameraEffectsFixture;
  let checks = 0;
  const check = (condition, message, details) => {
    if (!condition) throw new Error(details ? `${message}: ${JSON.stringify(details())}` : message);
    checks++;
  };
  const tick = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (probe, message, timeout = 12000, details) => {
    const end = performance.now() + timeout;
    while (performance.now() < end) {
      const result = await probe();
      if (result) return result;
      await tick(40);
    }
    throw new Error(details ? `${message}: ${JSON.stringify(details())}` : message);
  };
  const rejected = async (action, message) => {
    let error;
    try { await action(); } catch (reason) { error = reason; }
    check(error instanceof Error, message);
    return error;
  };
  const original = {
    gum: navigator.mediaDevices.getUserMedia,
    Worker: window.Worker,
    createElement: document.createElement,
    camera: settings.selectedCameraId,
    profile: settings.customProfile,
    requestFrame: HTMLVideoElement.prototype.requestVideoFrameCallback,
    cancelFrame: HTMLVideoElement.prototype.cancelVideoFrameCallback,
    storeUpdate: store.update,
    bitmap: window.createImageBitmap,
    visibility: Object.getOwnPropertyDescriptor(document, 'visibilityState'),
  };
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  const workers = new Set();
  const videos = [];
  const callbacks = new Map();
  const captures = [];
  const requests = [];
  const failures = [];
  let pendingCapture = null;
  let captureMode = 'normal';
  let control = null;
  let transitionLease = null;
  let releaseSnapshot = null;
  let peerA = null;
  let peerB = null;
  let sender = null;
  let replaceChain = Promise.resolve();
  window.Worker = class extends original.Worker {
    constructor(...args) {
      super(...args); workers.add(this);
      let revision = null;
      this.addEventListener('message', ({ data }) => {
        if (window.cameraEffectsTrace && (data.type !== 'frame' || data.revision !== revision)) {
          console.log('CAMERA TEST worker response ' + JSON.stringify({
            type: data.type, revision: data.revision, code: data.code,
            frameMs: data.type === 'frame' ? Math.round(performance.now() - this.sentAt) : undefined,
          }));
        }
        if (data.type === 'frame') revision = data.revision;
      });
    }
    postMessage(message, ...transfer) {
      if (window.cameraEffectsTrace && (message.type !== 'frame' || this.tracedRevision !== message.revision)) {
        console.log('CAMERA TEST worker request ' + JSON.stringify({
          type: message.type, revision: message.revision, width: message.bitmap?.width, height: message.bitmap?.height,
        }));
      }
      if (message.type === 'frame') this.tracedRevision = message.revision;
      if (message.type === 'frame') this.sentAt = performance.now();
      super.postMessage(message, ...transfer);
    }
    terminate() { workers.delete(this); super.terminate(); }
  };
  document.createElement = function (name, options) {
    const element = original.createElement.call(this, name, options);
    if (String(name).toLowerCase() === 'video') videos.push(element);
    return element;
  };
  HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
    const video = this;
    let ids = callbacks.get(video);
    if (!ids) { ids = new Set(); callbacks.set(video, ids); }
    const id = original.requestFrame.call(video, (now, metadata) => { ids.delete(id); callback(now, metadata); });
    ids.add(id);
    return id;
  };
  HTMLVideoElement.prototype.cancelVideoFrameCallback = function (id) {
    callbacks.get(this)?.delete(id);
    original.cancelFrame.call(this, id);
  };
  const source = document.createElement('canvas');
  source.width = 320;
  source.height = 180;
  const sourceContext = source.getContext('2d');
  let physicalColor = '#00ff00';
  let foregroundColor = '#e01010';
  const drawSource = () => {
    sourceContext.fillStyle = physicalColor;
    sourceContext.fillRect(0, 0, source.width, source.height);
    sourceContext.fillStyle = foregroundColor;
    sourceContext.fillRect(source.width * 0.375, source.height * 2 / 9, source.width / 4, source.height * 11 / 18);
    for (let x = 0; x < 64; x += 8) {
      sourceContext.fillStyle = x % 16 ? '#ffffff' : '#000000';
      sourceContext.fillRect(x * source.width / 320, 0, source.width / 40, source.height * 4 / 9);
    }
  };
  drawSource();
  const sourceStream = source.captureStream(30);
  const sourceTimer = setInterval(drawSource, 33);
  // A camera produced off the main thread, like real capture, so main-thread stalls do not stop it.
  let workerSource = null;
  const startWorkerSource = (width, height, fps) => {
    const generator = new MediaStreamTrackGenerator({ kind: 'video' });
    const producer = new original.Worker(URL.createObjectURL(new Blob([`onmessage = ({ data }) => {
      const writer = data.writable.getWriter();
      const canvas = new OffscreenCanvas(${width}, ${height});
      const context = canvas.getContext('2d');
      const start = performance.now();
      let index = 0;
      const timer = setInterval(async () => {
        context.fillStyle = '#00ff00';
        context.fillRect(0, 0, ${width}, ${height});
        context.fillStyle = '#e01010';
        context.fillRect(${width * 0.375}, ${height * 2 / 9}, ${width / 4}, ${height * 11 / 18});
        context.fillStyle = '#000000';
        context.fillRect((index++ * 7) % ${width}, 0, 8, ${height / 5});
        const frame = new VideoFrame(canvas, { timestamp: Math.round((performance.now() - start) * 1000) });
        try { await writer.write(frame); } catch { clearInterval(timer); } finally { frame.close(); }
      }, ${1000 / fps});
    };`], { type: 'text/javascript' })));
    producer.postMessage({ writable: generator.writable }, [generator.writable]);
    workerSource = { stream: new MediaStream([generator]), stop: () => { generator.stop(); producer.terminate(); } };
  };
  const capture = () => {
    const stream = (captureMode === 'worker' ? workerSource.stream : sourceStream).clone();
    captures.push(stream);
    return stream;
  };
  navigator.mediaDevices.getUserMedia = async constraints => {
    requests.push(constraints);
    if (captureMode === 'denied') throw new DOMException('Fixture permission denied', 'NotAllowedError');
    if (captureMode === 'pending') return new Promise(resolve => { pendingCapture = resolve; });
    if (captureMode === 'constraints') {
      captureMode = 'normal';
      throw new DOMException('Fixture exact resolution unavailable', 'OverconstrainedError');
    }
    return capture();
  };
  const offError = appEvents.on('camera.effects_error', error => failures.push(error));
  const offReplace = appEvents.on('local.camera_replaced', ({ stream }) => {
    if (sender) replaceChain = replaceChain.then(() => sender.replaceTrack(stream.getVideoTracks()[0]));
  });
  const offStop = appEvents.on('local.camera_stopped', () => {
    if (sender) replaceChain = replaceChain.then(() => sender.replaceTrack(null));
  });
  const container = document.createElement('div');
  document.body.append(container);
  const sampleVideo = document.createElement('video');
  sampleVideo.muted = true;
  sampleVideo.playsInline = true;
  document.body.append(sampleVideo);
  const sampleCanvas = document.createElement('canvas');
  const sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true });
  async function watch(stream, video = sampleVideo) {
    if (!stream?.active) throw new Error(`Cannot watch an inactive camera stream: ${JSON.stringify(frameDiagnostics(0.5, 0.5, video))}`);
    let started = true;
    let playError;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
      started = false;
      video.play().then(() => { started = true; }, error => { playError = error; });
    }
    await until(() => {
      if (playError) throw playError;
      if (service.getCameraState().status === 'error') {
        throw new Error(`Camera failed while awaiting playback: ${JSON.stringify(frameDiagnostics(0.5, 0.5, video))}`);
      }
      return started && video.readyState >= 2 && video.videoWidth;
    }, 'No actual video frames reached the preview', 12000, () => frameDiagnostics(0.5, 0.5, video));
  }
  function pixel(x, y, video = sampleVideo) {
    sampleCanvas.width = video.videoWidth;
    sampleCanvas.height = video.videoHeight;
    sampleContext.drawImage(video, 0, 0);
    return [...sampleContext.getImageData(Math.floor(video.videoWidth * x), Math.floor(video.videoHeight * y), 1, 1).data];
  }
  function near(pixel, rgb, tolerance = 18) {
    return rgb.every((channel, index) => Math.abs(pixel[index] - channel) <= tolerance);
  }
  let lastProcessed = null;
  /** Reads processed pixels from the output track itself; the worker pipeline has no canvas to inspect. */
  async function sampleProcessed(x, y) {
    const processor = service.cameraProcessor;
    const track = processor?.pipeline ? service.getCameraState().stream?.getVideoTracks()[0]?.clone() : null;
    if (!track) return;
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    try {
      const { value } = await Promise.race([reader.read(), tick(4000).then(() => ({}))]);
      if (!value) return;
      try {
        const frameCanvas = new OffscreenCanvas(value.displayWidth, value.displayHeight);
        const context = frameCanvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(value, 0, 0);
        lastProcessed = [...context.getImageData(
          Math.floor(value.displayWidth * x), Math.floor(value.displayHeight * y), 1, 1).data];
      } finally { value.close(); }
    } finally {
      void reader.cancel().catch(() => {});
      track.stop();
    }
  }
  function frameDiagnostics(x, y, video = sampleVideo) {
    const state = service.getCameraState();
    const processor = service.cameraProcessor;
    const canvas = processor?.canvas;
    const presented = video.readyState >= 2 && video.videoWidth && video.videoHeight ? pixel(x, y, video) : null;
    const processed = canvas && processor.context
      ? [...processor.context.getImageData(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1).data]
      : processor?.pipeline ? lastProcessed : null;
    return {
      phase, mode: store.snapshot.settings.mode, status: state.status, publishing: state.publishing,
      error: state.error?.code, cause: state.error?.cause?.message, failures: failures.map(error => error.code),
      preview: {
        readyState: video.readyState, paused: video.paused, currentTime: video.currentTime,
        width: video.videoWidth, height: video.videoHeight, presented,
        totalFrames: video.getVideoPlaybackQuality().totalVideoFrames,
        matchesReadyStream: video.srcObject === state.stream,
      },
      processor: processor ? {
        active: processor.active, revision: processor.revision, inFlight: processor.inFlightRevision,
        pipeline: processor.pipeline, targetFps: processor.targetFps,
        width: processor.outputWidth, height: processor.outputHeight, processed,
      } : null,
    };
  }
  async function expectVideoPixel(x, y, accepts, message, video = sampleVideo, timeout = 12000) {
    const details = () => frameDiagnostics(x, y, video);
    const observed = await until(() => {
      if (service.getCameraState().status === 'error') {
        throw new Error(`${message}: ${JSON.stringify(details())}`);
      }
      if (video.paused || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;
      const actual = pixel(x, y, video);
      return accepts(actual) ? actual : false;
    }, message, timeout, details);
    check(accepts(observed), message, details);
    return observed;
  }
  async function backgroundImage(name = 'chosen <b>background</b>.png', left = [222, 32, 170], right = left) {
    const canvas = new OffscreenCanvas(160, 90);
    const context = canvas.getContext('2d');
    context.fillStyle = `rgb(${left.join(',')})`;
    context.fillRect(0, 0, 80, 90);
    context.fillStyle = `rgb(${right.join(',')})`;
    context.fillRect(80, 0, 80, 90);
    return new File([await canvas.convertToBlob({ type: 'image/png' })], name, { type: 'image/png' });
  }
  const allCapturedTracksStopped = () => captures.every(stream => stream.getTracks().every(track => track.readyState === 'ended'));
  try {
    service.stopCamera();
    settings.selectedCameraId = 'camera-fixture-a';
    service.setQualityPreset('NORMAL');
    await service.setCameraEffects({
      mode: 'off', backgroundColor: '#1122dd', backgroundSource: 'color',
      keyColor: '#00ff00', keyTolerance: 25, keySoftness: 10, spillReduction: 50,
    });
    if (phase === 'key-colors') {
      await service.setCameraEffects({ mode: 'chroma', keyColor: physicalColor, keyTolerance: 25 });
      transitionLease = await service.acquireCameraPreview();
      const stream = await service.startCamera();
      const track = stream.getVideoTracks()[0];
      check(transitionLease.stream === stream && requests.length === 1,
        'Physical color fixture shares one camera between call and preview');
      const changeKey = async keyColor => {
        physicalColor = keyColor;
        foregroundColor = keyColor === '#ff0000' ? '#00ffff' : '#e01010';
        drawSource();
        const update = service.setCameraEffects({ keyColor });
        check(!track.enabled && service.getCameraState().status === 'starting',
          'Changing physical color gates previous output before asynchronous work');
        try {
          await update;
        } catch (error) {
          console.log('CAMERA TEST physical-color rejection ' + JSON.stringify({
            keyColor, code: error.code, cameraStatus: service.getCameraState().status,
            captureStopped: allCapturedTracksStopped(), publishing: service.getCameraState().publishing,
            rendererResponding: document.body.isConnected,
          }));
          throw error;
        }
        await watch(stream);
        await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221]),
          `Actual worker removes physical ${keyColor} onto the chosen opaque replacement`);
        await expectVideoPixel(0.5, 0.5, actual => near(actual, keyColor === '#ff0000' ? [0, 255, 255] : [224, 16, 16]),
          `Physical ${keyColor} preserves the different foreground color`);
        check(service.getCameraStream() === stream && track.readyState === 'live' && track.enabled
          && requests.length === 1 && captures[0].active && service.getCameraState().publishing,
        `Physical ${keyColor} keeps the renderer, sole capture, preview and published track alive`);
        const restored = await new CameraEffectsStore().load();
        check(restored.settings.keyColor === keyColor && restored.settings.mode === 'chroma',
          `Physical ${keyColor} survives actual persistent-store reloading`);
      };
      for (let repeat = 0; repeat < 2; repeat++) {
        for (const key of ['#00ff00', '#0000ff', '#ff0000', '#ff00ff', '#ffffff', '#000000', '#808080', '#808182', '#7f8081', '#7f817f', '#010102', '#000005', '#010503', '#fefefd']) {
          await changeKey(key);
        }
      }
      physicalColor = '#808080';
      foregroundColor = '#e01010';
      drawSource();
      const rapid = await Promise.allSettled(['#ffffff', '#000000', '#7f8081', physicalColor]
        .map(keyColor => service.setCameraEffects({ keyColor })));
      check(rapid.every(result => result.status === 'fulfilled' || result.reason?.name === 'AbortError'),
        'Rapid full-range color changes only complete or explicitly cancel superseded revisions');
      await watch(stream);
      await expectVideoPixel(0.9, 0.85, actual => store.snapshot.settings.keyColor === physicalColor && near(actual, [17, 34, 221]),
        'The last rapid key choice owns persistence and genuine processed pixels');
      await service.setCameraBackgroundImage(await backgroundImage('neutral-key-transition.png'));
      let delayedFirstBlur = false;
      for (const mode of ['blur', 'color', 'image', 'chroma', 'blur', 'chroma']) {
        const delayPreview = mode === 'blur' && !delayedFirstBlur;
        if (delayPreview) {
          delayedFirstBlur = true;
          sampleVideo.pause();
        }
        await service.setCameraEffects({ mode, backgroundSource: 'color', blurRadius: 24 });
        // Producer readiness and native video presentation are different clocks: the fixture
        // preview stays paused until both checks below ran, however long sampling takes.
        try {
          if (delayPreview) {
            await sampleProcessed(0.07, 0.2);
            const observation = frameDiagnostics(0.07, 0.2);
            const processed = observation.processor?.processed;
            check(observation.status === 'ready' && observation.preview.paused
              && processed && processed[0] > 15 && processed[0] < 240,
            'The real model produces a ready blur independently of delayed preview presentation', () => observation);
            const timeoutMessage = 'Fixture preview remains deliberately paused';
            const failure = await rejected(() => expectVideoPixel(
              0.07, 0.2, actual => actual[0] > 15 && actual[0] < 240,
              timeoutMessage, sampleVideo, 100,
            ), 'Stalled presentation rejects instead of accepting producer readiness');
            const detail = JSON.parse(failure.message.slice(timeoutMessage.length + 2));
            check(detail.status === 'ready' && detail.preview.paused
              && Array.isArray(detail.preview.presented) && Array.isArray(detail.processor.processed),
            'A presentation timeout exposes both preview and processed pixels with live state');
            await sampleVideo.play();
          }
          await watch(stream);
          check(service.getCameraStream() === stream && track.readyState === 'live' && requests.length === 1,
            `Neutral-key ${mode} transitions reuse the model/capture and stable output track`);
          if (mode === 'blur') {
            await expectVideoPixel(0.07, 0.2, actual => actual[0] > 15 && actual[0] < 240,
              'A neutral physical key coexists with real model blur');
          } else {
            await expectVideoPixel(0.9, 0.85, actual => near(actual, mode === 'image' ? [222, 32, 170] : [17, 34, 221]),
              `Actual ${mode} pixels remain correct after changing neutral physical keys`);
          }
        } finally {
          if (delayPreview && sampleVideo.paused) await sampleVideo.play();
        }
      }
      check(failures.length === 0, 'Valid RGB choices and real model transitions produce no camera shutdown/error');
      transitionLease.release();
      transitionLease = null;
      check(service.getCameraStream() === stream && track.readyState === 'live' && captures[0].active,
        'Closing the color preview releases only its lease, preserving the active call');
      const error = await rejected(() => service.setCameraEffects({ keyColor: '#not-rgb' }),
        'A genuinely malformed physical color still rejects explicitly');
      await until(() => workers.size === 0, 'Malformed key failure must dispose its worker');
      check(error.code === 'settings' && allCapturedTracksStopped() && !service.getCameraStream(),
        'Malformed keys fail closed without unprocessed output or a renderer/process crash');
      check(store.snapshot.settings.keyColor === physicalColor && store.snapshot.settings.mode === 'chroma',
        'A failed malformed choice does not overwrite the previous valid privacy settings');
      return checks;
    }
    if (phase === 'stall') {
      check(typeof window.MediaStreamTrackGenerator === 'function', 'The stall regression needs the worker track pipeline');
      startWorkerSource(640, 360, 30);
      captureMode = 'worker';
      settings.customProfile = { ...settings.customProfile, cameraWidth: 640, cameraHeight: 360, cameraFps: 30 };
      service.setQualityPreset('CUSTOM');
      await service.setCameraEffects({ mode: 'chroma', backgroundSource: 'color' });
      const stream = await service.startCamera();
      check(service.cameraProcessor.pipeline, 'Published effects use the worker track pipeline');
      peerA = new RTCPeerConnection({ iceServers: [] });
      peerB = new RTCPeerConnection({ iceServers: [] });
      peerA.onicecandidate = event => { if (event.candidate) void peerB.addIceCandidate(event.candidate); };
      peerB.onicecandidate = event => { if (event.candidate) void peerA.addIceCandidate(event.candidate); };
      let remote = null;
      peerB.ontrack = event => { remote = event.streams[0]; };
      sender = peerA.addTrack(stream.getVideoTracks()[0], stream);
      await peerA.setLocalDescription(await peerA.createOffer());
      await peerB.setRemoteDescription(peerA.localDescription);
      await peerB.setLocalDescription(await peerB.createAnswer());
      await peerA.setRemoteDescription(peerB.localDescription);
      await until(() => remote, 'Loopback peer did not receive the processed camera');
      const remoteVideo = document.createElement('video');
      remoteVideo.muted = true;
      remoteVideo.playsInline = true;
      document.body.append(remoteVideo);
      await watch(remote, remoteVideo);
      await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221], 35),
        'The receiver sees the keyed composite before the stall', remoteVideo);
      // Decoding runs off the renderer main thread, so the receiver keeps counting during the stall.
      const decoded = async () => {
        for (const report of (await peerB.getStats()).values()) {
          if (report.type === 'inbound-rtp' && report.kind === 'video') return report.framesDecoded ?? 0;
        }
        return 0;
      };
      const rate = async stall => {
        const before = await decoded();
        const started = performance.now();
        while (performance.now() - started < 3000) {
          if (stall) {
            const blocked = performance.now();
            while (performance.now() - blocked < stall) { /* a long main-thread task */ }
          }
          await tick(50);
        }
        return (await decoded() - before) * 1000 / (performance.now() - started);
      };
      await tick(1000);
      const idle = await rate(0);
      const stalled = await rate(300);
      console.log('CAMERA TEST stall ' + JSON.stringify({ idleFps: idle.toFixed(1), stalledFps: stalled.toFixed(1) }));
      check(idle >= 10, `The processed camera reaches the receiver steadily before stalls: ${idle.toFixed(1)} FPS`);
      check(stalled >= Math.max(8, idle * 0.6),
        `300 ms main-thread stalls must not freeze the processed camera for the receiver: ${stalled.toFixed(1)} of ${idle.toFixed(1)} FPS`);
      peerA.close();
      peerB.close();
      peerA = peerB = sender = null;
      remoteVideo.srcObject = null;
      remoteVideo.remove();
      service.stopCamera();
      await until(() => workers.size === 0, 'Stall regression worker was not terminated');
      check(allCapturedTracksStopped(), 'Stall regression releases its capture');
      return checks;
    }
    if (phase === 'missing-model') {
      await service.setCameraEffects({ mode: 'blur' });
      const error = await rejected(() => service.startCamera(), 'Missing local model must reject camera startup');
      check(error.code === 'model', `Missing model should be an explicit model error, got ${error.code}`);
      check(store.snapshot.settings.mode === 'blur', 'Model failure must preserve the enabled privacy choice');
      check(service.getCameraStream() === null && allCapturedTracksStopped(), 'Missing assets never expose an unprocessed camera');
      await until(() => workers.size === 0, 'Failed model worker was not terminated');
      check(failures.some(failure => failure.code === 'model'), 'Missing assets produce actionable UI notification');
      await service.setCameraEffects({ mode: 'chroma' });
      transitionLease = await service.acquireCameraPreview();
      await watch(transitionLease.stream);
      await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221]),
        'Physical chroma works with the genuinely missing segmentation model');
      const failedTransition = await rejected(() => service.setCameraEffects({ mode: 'blur' }),
        'A chroma-to-AI transition with a missing model must reject explicitly');
      await until(() => workers.size === 0, 'Failed model transition worker was not terminated');
      check(failedTransition.code === 'model' && !service.getCameraState().stream && allCapturedTracksStopped(),
        'A genuine transition load failure closes raw/output tracks instead of falling back to the camera');
      check(store.snapshot.settings.mode === 'blur', 'Failed transition preserves the requested privacy effect');
      return checks;
    }
    if (phase === 'recovery') {
      await service.setCameraEffects({ mode: 'color', backgroundColor: '#1122dd' });
      const stream = await service.startCamera();
      await watch(stream);
      await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221]),
        'Model recovery renders real local segmentation frames');
      service.stopCamera();
      await until(() => workers.size === 0, 'Recovered worker was not terminated');
      check(allCapturedTracksStopped(), 'Recovery does not retain camera captures');
      return checks;
    }
    if (phase === 'quality') {
      const record = async (value) => {
        const database = await new Promise((resolve, reject) => {
          const request = indexedDB.open('monky-camera-effects', 1);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          return await new Promise((resolve, reject) => {
            const transaction = database.transaction('preferences', value === undefined ? 'readonly' : 'readwrite');
            const preferences = transaction.objectStore('preferences');
            const request = value === undefined ? preferences.get('current') : preferences.put(value, 'current');
            let result;
            request.onsuccess = () => { result = request.result; };
            transaction.oncomplete = () => resolve(result);
            transaction.onabort = () => reject(transaction.error);
            transaction.onerror = () => reject(transaction.error);
          });
        } finally {
          database.close();
        }
      };
      await service.setCameraBackgroundImage(await backgroundImage('legacy-private-fixture.png'));
      await service.setCameraEffects({ mode: 'chroma', backgroundSource: 'image', blurRadius: 28, keyTolerance: 31 });
      const saved = store.snapshot;
      for (const retired of [{ maxFps: 15 }, { limitFpsTo30: true }, { limitQuality: true }]) {
        await record({ version: 1, settings: { ...saved.settings, keyColor: '#808080', ...retired }, image: saved.image });
        const migratedStore = new CameraEffectsStore();
        const migrated = await migratedStore.load();
        const name = Object.keys(retired)[0];
        check(!(name in migrated.settings) && migrated.settings.mode === 'chroma' && migrated.settings.backgroundSource === 'image'
          && migrated.settings.keyColor === '#808080' && migrated.settings.keyTolerance === 31 && migrated.settings.blurRadius === 28
          && migrated.image.id === saved.image.id && migrated.image.blob.size === saved.image.blob.size,
        `A save with the retired ${name} limit loads without it and keeps every choice and the saved image`);
        await migratedStore.update({ blurRadius: 27 });
        const canonical = await record();
        check(!(name in canonical.settings) && canonical.image.id === saved.image.id,
          `The next atomic write drops ${name} without losing the image`);
      }
      await record({ version: 1, settings: { ...saved.settings, blurRadius: 0 }, image: saved.image });
      const invalidStore = new CameraEffectsStore();
      const invalid = await rejected(() => invalidStore.load(), 'Corrupt settings must not become an Off preference');
      check(invalid.code === 'settings' && !invalidStore.isLoaded && requests.length === 0,
        'Corrupt data stays an explicit error and never starts hardware');
      await service.setCameraEffects({ mode: 'chroma', backgroundSource: 'color' });
      source.width = 1920;
      source.height = 1080;
      drawSource();
      settings.customProfile = { ...settings.customProfile, cameraWidth: 1920, cameraHeight: 1080, cameraFps: 60 };
      service.setQualityPreset('CUSTOM');
      transitionLease = await service.acquireCameraPreview();
      const stream = transitionLease.stream;
      const processor = service.cameraProcessor;
      await watch(stream);
      const expectSize = async (width, height, message) => {
        try {
          await until(() => {
            const actual = stream.getVideoTracks()[0].getSettings();
            return sampleVideo.videoWidth === width && sampleVideo.videoHeight === height
              && processor.outputWidth === width && processor.outputHeight === height
              && actual.width === width && actual.height === height;
          }, message);
        } catch (error) {
          const dimensions = track => {
            const value = track.getSettings();
            return { width: value.width, height: value.height, frameRate: value.frameRate };
          };
          console.log('CAMERA TEST quality-size failure ' + JSON.stringify({
            requested: { width, height }, input: [source.width, source.height],
            source: dimensions(sourceStream.getVideoTracks()[0]), raw: dimensions(captures[0].getVideoTracks()[0]),
            processorInput: [processor.video?.videoWidth, processor.video?.videoHeight],
            output: [processor.outputWidth, processor.outputHeight], preview: [sampleVideo.videoWidth, sampleVideo.videoHeight],
            pipeline: processor.pipeline,
          }));
          throw error;
        }
        check(stream.getVideoTracks()[0].getSettings().width === width
          && stream.getVideoTracks()[0].getSettings().height === height, message);
      };
      check(processor.targetFps === 60,
        'Real processor follows a 60 FPS profile instead of the old 15/24 ceiling');
      check(!processor.video && (processor.pipeline ? !processor.reader && !processor.canvas : !!processor.reader),
        'Direct camera capture does not rely on a hidden video compositor');
      check(processor.pipeline === (typeof window.MediaStreamTrackGenerator === 'function'),
        'Effects run in the worker track pipeline exactly when the browser provides a track generator');
      check(requests[0].video.width.exact === 1920 && requests[0].video.height.exact === 1080
        && requests[0].video.frameRate.exact === 60, 'Capture requests the selected full-resolution/FPS profile');
      await expectSize(1920, 1080, 'Genuine output retains the selected 1080p resolution');
      await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221]),
        'Profile-rate processing still exposes only the keyed composite');
      // Test scheduling, not the runner's full-HD software rasterization throughput.
      source.width = 320;
      source.height = 180;
      drawSource();
      await expectSize(320, 180, 'Cadence probe uses real small frames on the same hidden capture');
      let receivedFrames = 0;
      const receive = processor.receive;
      processor.receive = function (message) {
        if (message.type === 'frame' || message.type === 'presented') receivedFrames++;
        receive.call(this, message);
      };
      try { await tick(1200); } finally {
        processor.receive = receive;
        source.width = 1920;
        source.height = 1080;
        drawSource();
      }
      check(receivedFrames >= 5, `Hidden-window capture must not throttle to 1 FPS: ${receivedFrames} frames in 1.2s`);
      await expectSize(1920, 1080, 'Full-HD processing resumes after the isolated cadence probe');
      settings.customProfile = { ...settings.customProfile, cameraWidth: 800, cameraHeight: 600, cameraFps: 20 };
      await service.applyQualityPreset('CUSTOM');
      check(processor.targetFps === 20, 'A lower selected profile FPS reaches the running effect');
      await expectSize(800, 450, 'A lower non-widescreen profile bounds resolution while preserving source aspect ratio');
      settings.customProfile = { ...settings.customProfile, cameraWidth: 1920, cameraHeight: 1080, cameraFps: 60 };
      await service.applyQualityPreset('CUSTOM');
      check(processor.targetFps === 60 && requests.length === 1 && service.getCameraState().stream === stream,
        'Live profile changes update effect FPS without another capture or sender track');
      await expectSize(1920, 1080, 'A live profile increase restores full resolution on the same track');
      const published = await service.startCamera();
      check(published === stream && requests.length === 1, 'Full-resolution preview promotes to the same active call capture');
      source.width = 640;
      source.height = 360;
      drawSource();
      await expectSize(640, 360, 'Output never upscales a lower-resolution actual source');
      source.width = 1920;
      source.height = 1080;
      drawSource();
      settings.customProfile = { ...settings.customProfile, cameraWidth: 3840, cameraHeight: 2160 };
      await service.applyQualityPreset('CUSTOM');
      await expectSize(1920, 1080, 'A selected 4K profile remains bounded by actual 1080p input, not an invented larger frame');
      settings.customProfile = { ...settings.customProfile, cameraWidth: 1920, cameraHeight: 1080 };
      await service.applyQualityPreset('CUSTOM');
      for (const mode of ['color', 'image', 'blur', 'chroma']) {
        await service.setCameraEffects({ mode, backgroundSource: 'color', blurRadius: 24 });
        await expectSize(1920, 1080, `Actual ${mode} processing preserves full 1080p`);
        if (mode === 'blur') {
          await expectVideoPixel(0.07, 0.2, actual => actual[0] > 15 && actual[0] < 240,
            'Real AI blur processes the full-resolution input');
        } else {
          const replacement = mode === 'image' ? [222, 32, 170] : [17, 34, 221];
          await expectVideoPixel(0.9, 0.85, actual => near(actual, replacement),
            `Full-resolution ${mode} contains the genuine processed replacement`);
        }
      }
      const Processor = processor.constructor;
      const timeoutProbe = new Processor(sourceStream, service.getProfile(), error => { throw error; });
      const scheduleTimeout = window.setTimeout;
      let scheduledDelay;
      window.setTimeout = function (callback, delay, ...args) {
        scheduledDelay = delay;
        return scheduleTimeout.call(this, callback, delay, ...args);
      };
      try {
        timeoutProbe.armFrameTimeout(false);
        check(scheduledDelay === 8000, 'Steady frames retain the eight-second deadline');
        timeoutProbe.armFrameTimeout(true);
        check(scheduledDelay === 60000, 'Cold initialization has a bounded sixty-second deadline');
        timeoutProbe.armFrameTimeout(false);
        check(scheduledDelay === 8000, 'The next steady frame does not inherit the cold-start allowance');
      } finally {
        window.setTimeout = scheduleTimeout;
        timeoutProbe.stop();
      }
      for (const [profileFps, sourceFps, expected] of [
        [60, 60, 60], [60, 30, 30], [20, 60, 20], [24, 120, 24], [120, 240, 120], [60, 12, 12],
      ]) {
        const profile = { ...service.getProfile(), cameraFps: profileFps };
        const simulation = new Processor(sourceStream, profile, error => { throw error; });
        const input = document.createElement('video');
        let callback = null;
        let callbackId = 0;
        let timestamp = 0;
        let mediaTime = 0;
        const captured = [];
        Object.defineProperty(input, 'currentTime', { configurable: true, get: () => mediaTime });
        input.requestVideoFrameCallback = next => { callback = next; return ++callbackId; };
        input.cancelVideoFrameCallback = () => { callback = null; };
        simulation.video = input;
        simulation.active = true;
        simulation.setProfile(profile);
        simulation.captureFrame = async (revision, now) => {
          captured.push(now);
          simulation.completeFrame(revision);
        };
        try {
          simulation.scheduleFrame();
          for (let frame = 0; frame < sourceFps * 5; frame++) {
            timestamp = frame * 1000 / sourceFps + (frame % 2 ? -0.1 : 0.1);
            mediaTime = frame / sourceFps;
            const next = callback;
            callback = null;
            if (!next) throw new Error('Frame cadence stopped scheduling');
            next(timestamp, {});
          }
          const steady = captured.filter(now => now >= 1000).length / 4;
          check(Math.abs(steady - expected) <= 1,
            `Scheduler tracks ${expected} FPS with source callback jitter; actual ${steady}`);
          check(simulation.inFlightRevision === null, 'Clock-driven scheduler clears its sole in-flight slot');
          // A final real source frame may still be waiting for its cadence deadline.
          timestamp += 1000 / expected;
          const drain = callback;
          callback = null;
          if (!drain) throw new Error('Missing callback for the final source frame');
          drain(timestamp, {});
          const beforeStall = captured.length;
          for (let frame = 0; frame < sourceFps; frame++) {
            timestamp += 1000 / sourceFps;
            const next = callback;
            callback = null;
            if (!next) throw new Error('Stalled camera stopped polling for a new frame');
            next(timestamp, {});
          }
          check(captured.length === beforeStall,
            'A higher profile target never fabricates duplicate frames while the camera has no new image');
          let finishFrame;
          simulation.captureFrame = (revision, now) => {
            captured.push(now);
            return new Promise(resolve => {
              finishFrame = () => { simulation.completeFrame(revision); resolve(); };
            });
          };
          timestamp += 1000 / expected;
          mediaTime += 1 / sourceFps;
          const next = callback;
          callback = null;
          if (!next) throw new Error('Missing frame callback before backpressure test');
          next(timestamp, {});
          simulation.scheduleFrame();
          check(simulation.inFlightRevision !== null && !callback && captured.length === beforeStall + 1,
            'Slow processing retains one in-flight frame instead of duplicating input or queuing extra bitmaps');
          finishFrame();
          check(simulation.inFlightRevision === null && callback,
            'Releasing backpressure resumes cadence without another capture source');
        } finally {
          simulation.stop();
        }
        const direct = new Processor(sourceStream, profile, error => { throw error; });
        const directFrames = [];
        direct.active = true;
        direct.setProfile(profile);
        direct.scheduleFrame = () => {};
        direct.captureBitmap = async (frame, _width, _height, revision) => {
          directFrames.push(frame.timestamp / 1000);
          direct.completeFrame(revision);
        };
        const pixelSource = new OffscreenCanvas(2, 2);
        pixelSource.getContext('2d').fillRect(0, 0, 2, 2);
        try {
          for (let index = 0; index < sourceFps * 5; index++) {
            direct.inFlightRevision = direct.revision;
            const frame = new VideoFrame(pixelSource, { timestamp: Math.round(index * 1000000 / sourceFps) });
            await direct.captureSourceFrame({ read: async () => ({ value: frame, done: false }) }, direct.revision);
            check(frame.codedWidth === 0, 'Every directly read frame is closed after processing or admission rejection');
          }
          const steady = directFrames.filter(time => time >= 1000).length / 4;
          check(Math.abs(steady - expected) <= 1,
            `Direct capture follows ${expected} FPS using source timestamps, independent of batched delivery: ${steady}`);
        } finally { direct.stop(); }
      }
      await service.setCameraEffects({ mode: 'off' });
      const raw = service.getCameraStream();
      await watch(raw);
      check(!service.cameraProcessor
        && sampleVideo.videoWidth === 1920 && sampleVideo.videoHeight === 1080,
      'Off keeps full-resolution raw/profile behavior');
      check(captures[0].getVideoTracks()[0].getConstraints().frameRate.max === 60
        && raw.getVideoTracks()[0].getSettings().frameRate === captures[0].getVideoTracks()[0].getSettings().frameRate
        && requests.length === 1,
        'Off preserves ordinary profile FPS without another capture');
      transitionLease.release();
      transitionLease = null;
      check(raw.active && captures[0].active, 'Closing a quality preview preserves the active call');
      service.stopCamera();
      await until(() => workers.size === 0, 'Quality and migration fixture leaked a worker');
      check(allCapturedTracksStopped(), 'Quality changes and migration preserve complete capture teardown');
      return checks;
    }
    if (phase === 'transitions') {
      await service.setCameraBackgroundImage(await backgroundImage('transition-fixture.png'));
      await service.setCameraEffects({ mode: 'chroma', backgroundSource: 'color' });
      transitionLease = await service.acquireCameraPreview();
      await watch(transitionLease.stream);
      await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221]),
        'A chroma-first preview begins with the actual keyed replacement');
      check(service.getCameraStream() === null && requests.length === 1, 'Transition fixture starts with one nonpublishing preview lease');
      let previous = 'chroma';
      let processedTrack = transitionLease.stream.getVideoTracks()[0];
      const inspectTransition = async mode => {
        const output = service.getCameraState().stream;
        check(output?.active && service.getCameraState().status === 'ready', `${previous} -> ${mode} produces a ready live stream`);
        await watch(output);
        if (mode === 'off') {
          await expectVideoPixel(0.9, 0.85, actual => near(actual, [0, 255, 0]),
            'Only explicit Off exposes the original green input');
        } else if (mode === 'image') {
          await expectVideoPixel(0.9, 0.85, actual => near(actual, [222, 32, 170]),
            'Recreated real segmentation composites the saved local image');
        } else if (mode === 'blur') {
          await expectVideoPixel(0.07, 0.2, actual => actual[0] > 15 && actual[0] < 240,
            'Recreated real segmentation blurs the synthetic background stripes');
        } else {
          await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221]),
            'AI and physical chroma both replace the background, never raw fallback');
        }
        if (mode !== 'off' && previous !== 'off') {
          check(output.getVideoTracks()[0] === processedTrack, 'Model recreation retains the same processed outgoing track');
        }
        processedTrack = output.getVideoTracks()[0];
        check(requests.length === 1 && service.getCameraStream() === null, 'Repeated transitions neither recapture hardware nor publish the preview');
        previous = mode;
      };
      const transition = async mode => {
        console.log(`CAMERA TEST real model transition ${previous} -> ${mode}`);
        await service.setCameraEffects({ mode, backgroundSource: 'color', blurRadius: 24 });
        await inspectTransition(mode);
      };
      const configurationEntered = () => {
        const processor = service.cameraProcessor;
        if (!processor) throw new Error('Missing active effect processor');
        const update = processor.update;
        let entered;
        const ready = new Promise(resolve => { entered = resolve; });
        processor.update = function (snapshot) {
          processor.update = update;
          const result = update.call(this, snapshot);
          entered();
          return result;
        };
        return ready;
      };
      const observed = promise => promise.then(value => ({ value }), error => ({ error }));
      for (const mode of ['blur', 'chroma', 'color', 'chroma', 'image', 'chroma', 'blur', 'chroma', 'color', 'chroma', 'image', 'off', 'chroma', 'blur', 'off']) {
        await transition(mode);
      }
      for (const mode of ['color', 'image', 'blur']) {
        await transition('off');
        await until(() => workers.size === 0, 'Off must dispose the previous segmenter worker');
        await transition('chroma');
        await transition(mode);
      }
      for (const mode of ['color', 'image', 'blur', 'chroma', 'off']) {
        await transition('off');
        await until(() => workers.size === 0, 'Cold-load race requires a fresh worker');
        await transition('chroma');
        const entered = configurationEntered();
        const obsolete = observed(service.setCameraEffects({ mode: 'blur' }));
        await entered;
        check(service.getCameraState().status === 'starting' && !processedTrack.enabled,
          'Initial real model loading synchronously gates the previous processed output');
        const latest = service.setCameraEffects({ mode, backgroundSource: 'color' });
        check((await obsolete).error?.name === 'AbortError', 'A superseded model load is cancelled, not reported as a current model error');
        await latest;
        await inspectTransition(mode);
        check(failures.length === 0, 'Rapid initial-load switching produces no false privacy/model failure');
      }
      await transition('chroma');
      console.log('CAMERA TEST rapid effect switching never presents a raw frame');
      const rawFrames = [];
      let presentedFrames = 0;
      // Every frame written to the output track, independent of throttled hidden-window presentation.
      const outputCopy = service.getCameraState().stream.getVideoTracks()[0].clone();
      const outputFrames = new MediaStreamTrackProcessor({ track: outputCopy }).readable.getReader();
      const inspectOutput = (async () => {
        const frameCanvas = new OffscreenCanvas(2, 2);
        const context = frameCanvas.getContext('2d', { willReadFrequently: true });
        for (;;) {
          const { value, done } = await outputFrames.read();
          if (done || !value) return;
          try {
            if (frameCanvas.width !== value.displayWidth || frameCanvas.height !== value.displayHeight) {
              frameCanvas.width = value.displayWidth;
              frameCanvas.height = value.displayHeight;
            }
            context.drawImage(value, 0, 0);
            presentedFrames++;
            // The raw green background differs from every replacement used in these switches.
            const actual = [...context.getImageData(Math.floor(value.displayWidth * 0.9), Math.floor(value.displayHeight * 0.85), 1, 1).data];
            if (near(actual, [0, 255, 0], 60)) rawFrames.push(actual);
          } finally { value.close(); }
        }
      })();
      const switches = [];
      for (const [index, mode] of ['color', 'chroma', 'image', 'chroma', 'color', 'image', 'chroma', 'color', 'chroma', 'image', 'chroma'].entries()) {
        switches.push(observed(service.setCameraEffects({ mode, backgroundSource: 'color' })));
        await tick(index % 3 === 0 ? 10 : 120);
      }
      const outcomes = await Promise.all(switches);
      check(outcomes.every(outcome => !outcome.error || outcome.error.name === 'AbortError'),
        'Rapid effect switching only completes or cancels superseded revisions', () => outcomes.map(o => o.error?.name ?? 'ok'));
      await watch(service.getCameraState().stream);
      await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221]), 'The last rapid effect owns the processed output');
      await tick(1000);
      // A busy machine draws fewer frames per second; the check below needs enough of them.
      await until(() => presentedFrames > 10, 'The processed output stopped presenting frames', 12000, () => ({ presentedFrames }));
      await outputFrames.cancel();
      outputCopy.stop();
      await inspectOutput;
      check(rawFrames.length === 0,
        'Rapid effect switching never presents an unprocessed camera frame', () => ({ presentedFrames, rawFrames: rawFrames.slice(0, 5) }));
      check(failures.length === 0, 'Rapid effect switching reports no false failure');
      previous = 'chroma';
      await transition('blur');
      if (!service.cameraProcessor.pipeline) {
        // The main-thread fallback snapshots camera frames itself; hold one across a reconfiguration.
        let capturedSnapshot = false;
        window.createImageBitmap = async (source, ...options) => {
          if ((source instanceof HTMLVideoElement || source instanceof VideoFrame) && !capturedSnapshot) {
            capturedSnapshot = true;
            await new Promise(resolve => { releaseSnapshot = resolve; });
          }
          return await original.bitmap.call(window, source, ...options);
        };
        await until(() => releaseSnapshot, 'Snapshot race must hold a genuine camera frame');
        const processor = service.cameraProcessor;
        const heldRevision = processor.inFlightRevision;
        const next = service.setCameraEffects({ mode: 'color' });
        await until(() => processor.active && processor.revision !== heldRevision,
          'Latest configuration must become ready while the obsolete bitmap remains pending');
        check(!processedTrack.enabled, 'No old or unprocessed frame escapes during a held snapshot');
        releaseSnapshot();
        releaseSnapshot = null;
        await next;
        window.createImageBitmap = original.bitmap;
        await inspectTransition('color');
        check(processor.inFlightRevision === null || processor.inFlightRevision === processor.revision,
          'An obsolete snapshot cannot leave the bounded frame slot stuck on an old revision');
      } else {
        await transition('color');
      }

      await transition('off');
      await until(() => workers.size === 0, 'Disposal race requires a fresh model context');
      await transition('chroma');
      const entered = configurationEntered();
      const cancelled = observed(service.setCameraEffects({ mode: 'blur' }));
      await entered;
      service.stopCamera();
      check((await cancelled).error?.name === 'AbortError', 'Stopping during real model initialization cancels the owning request');
      await until(() => workers.size === 0, 'Stopping during model initialization must terminate every worker');
      check(allCapturedTracksStopped() && !service.getCameraState().stream, 'Model-initialization disposal leaves no camera or canvas track');
      transitionLease.release();
      transitionLease = await service.acquireCameraPreview();
      await watch(transitionLease.stream);
      await expectVideoPixel(0.07, 0.2, actual => actual[0] > 15 && actual[0] < 240,
        'A fresh worker recovers the same requested real AI effect after initialization was cancelled');
      check(service.getCameraStream() === null && requests.length === 2 && failures.length === 0,
        'Recovery opens exactly one new preview capture with no publication or false failure');
      transitionLease.release();
      transitionLease = null;
      await until(() => workers.size === 0, 'Repeated model transitions leaked a worker');
      check(allCapturedTracksStopped() && !service.getCameraState().stream, 'Transition preview teardown closes every raw and processed track');
      return checks;
    }

    console.log('CAMERA TEST shared capture and physical chroma');
    control = new CameraEffectsControl();
    container.hidden = true;
    container.innerHTML = control.renderHtml();
    control.attachEvents(container);
    control.activate();
    await tick(80);
    check(requests.length === 0, 'Hidden pre-rendered controls must not open a camera, even when activated');
    check(!container.querySelector('input[type=checkbox], input[type=radio]'), 'Effects use accessible cards, not native radios');
    check(container.querySelectorAll('[data-camera-mode]').length === 5, 'Off and all four effects are visible');
    container.hidden = false;
    await until(() => service.getCameraState().status === 'ready', 'Preview capture failed');
    const preview = container.querySelector('#camera-effects-preview');
    await until(() => preview.srcObject, 'Settings preview was not attached');
    const originalOutput = preview.srcObject;
    const previewBounds = container.querySelector('[data-camera-preview-frame]').getBoundingClientRect();
    check(container.querySelector('[data-camera-preview-toggle]').getAttribute('aria-checked') === 'true',
      'Showing camera controls enables their local preview by default');
    check(previewBounds.height > 100 && previewBounds.top < container.querySelector('[data-camera-mode]').getBoundingClientRect().top,
      'The preview rectangle and visibility switch appear above the effects');
    check(service.getCameraStream() === null, 'A settings-only preview is not published');
    const callStream = await service.startCamera();
    check(callStream === originalOutput && requests.length === 1, 'Joining a call promotes the preview without a second capture');
    control.stopPreview();
    check(callStream.getVideoTracks()[0].readyState === 'live' && captures[0].active, 'Closing preview preserves an active call');
    check(container.querySelector('[data-camera-preview-placeholder]').textContent === t('cameraEffects.previewOff')
      && container.querySelector('[data-camera-preview-frame]').getBoundingClientRect().height === previewBounds.height,
    'Hiding preview retains its layout with a localized placeholder');
    if (phase === 'ownership') {
      console.log('CAMERA TEST ownership, cancellation and pre-processing privacy failures');
      settings.customProfile = { ...settings.customProfile, cameraWidth: 160, cameraHeight: 90, cameraFps: 20 };
      await service.applyQualityPreset('CUSTOM');
      check(callStream.getVideoTracks()[0].getConstraints().frameRate.max === 20,
        'Off quality changes update the outgoing raw clone constraints');
      check(captures[0].getVideoTracks()[0].getConstraints().frameRate.max === 20,
        'Off quality changes update the original hardware track constraints');
      service.setQualityPreset('NORMAL');
      service.stopCamera();
      check(allCapturedTracksStopped(), 'Stopping camera releases original capture and outgoing clone');
      captureMode = 'pending';
      const requestCount = requests.length;
      const first = service.startCamera().then(() => null, error => error);
      await until(() => pendingCapture, 'Pending capture did not start');
      service.stopCamera();
      captureMode = 'normal';
      const second = service.startCamera();
      check(requests.length === requestCount + 1, 'Restart does not overlap a pending hardware request');
      pendingCapture(capture());
      pendingCapture = null;
      check((await first)?.name === 'AbortError', 'Stopped startup cannot join a later camera session');
      await second;
      check(requests.length === requestCount + 2, 'Restart opens hardware only after the obsolete capture closes');
      service.stopCamera();
      captureMode = 'pending';
      const abort = new AbortController();
      const previewStart = service.acquireCameraPreview(abort.signal).then(() => null, error => error);
      await until(() => pendingCapture, 'Pending preview did not start');
      abort.abort();
      pendingCapture(capture());
      pendingCapture = null;
      check((await previewStart)?.name === 'AbortError' && allCapturedTracksStopped(),
        'Closing settings during camera permission/capture releases late tracks');
      captureMode = 'normal';
      const beforeLeases = requests.length;
      const [leaseA, leaseB] = await Promise.all([service.acquireCameraPreview(), service.acquireCameraPreview()]);
      check(leaseA.stream === leaseB.stream && requests.length === beforeLeases + 1, 'Concurrent previews share one hardware capture');
      leaseA.release();
      check(leaseB.stream.active, 'Releasing one lease preserves the other preview');
      leaseB.release();
      check(allCapturedTracksStopped(), 'Releasing the final preview stops all camera tracks');
      await service.startCamera();
      const beforeDevices = requests.length;
      const deviceA = service.setCameraDevice('superseded-camera').then(() => null, error => error);
      const deviceB = service.setCameraDevice('final-camera');
      check((await deviceA)?.name === 'AbortError', 'Superseded device switch is cancelled');
      await deviceB;
      check(requests.length === beforeDevices + 1 && requests.at(-1).video.deviceId.exact === 'final-camera',
        'Rapid device switching opens only the latest requested camera');
      const badColor = await rejected(() => service.setCameraEffects({ mode: 'chroma', keyColor: '#00000' }),
        'Malformed physical key must reject instead of sending raw video');
      check(badColor.code === 'settings' && allCapturedTracksStopped(), 'Invalid effect settings stop the original camera');
      const countBeforeBlocked = requests.length;
      const blocked = await rejected(() => service.startCamera(), 'Failed enable requires conscious Off selection');
      check(blocked.code === 'privacyBlocked' && requests.length === countBeforeBlocked,
        'Retry cannot reveal raw video when the enabled choice could not be saved');
      await service.setCameraEffects({ mode: 'off' });
      await service.startCamera();
      check(service.getCameraStream()?.active, 'Explicit Off selection allows the normal camera again');
      store.update = async () => { throw new CameraEffectError('storage'); };
      const quota = await rejected(() => service.setCameraEffects({ mode: 'blur' }), 'Storage failure must reject');
      check(quota.code === 'storage' && allCapturedTracksStopped(), 'Storage quota failure closes the unprocessed output');
      store.update = original.storeUpdate;
      const blockedAfterQuota = await rejected(() => service.startCamera(), 'Storage failure must not silently preserve Off');
      check(blockedAfterQuota.code === 'privacyBlocked', 'Unsaved privacy intent remains blocked until explicit action');
      const obsoleteOff = service.setCameraEffects({ mode: 'off' }).then(() => null, error => error);
      const invalidLatest = service.setCameraEffects({ mode: 'chroma', keyColor: '#ffffff00' }).then(() => null, error => error);
      check((await obsoleteOff)?.name === 'AbortError', 'An older Off choice is superseded by a newer effect choice');
      check((await invalidLatest)?.code === 'settings', 'Latest invalid effect choice reports its own failure');
      const stillBlocked = await rejected(() => service.startCamera(), 'An obsolete Off save must not clear privacy intent');
      check(stillBlocked.code === 'privacyBlocked', 'Rapid Off-to-effect races require a new conscious Off choice after failure');
      await service.setCameraEffects({ mode: 'off' });
      captureMode = 'denied';
      const beforeDenied = requests.length;
      const denial = await rejected(() => service.startCamera(), 'Permission denial must reject');
      check(denial.code === 'permission' && requests.length === beforeDenied + 1,
        'Camera denial does not cause redundant capture or another-device fallback');
      captureMode = 'constraints';
      const beforeFallback = requests.length;
      await service.startCamera();
      check(requests.length === beforeFallback + 2
        && requests.at(-1).video.deviceId.exact === requests.at(-2).video.deviceId.exact,
        'Exact-to-ideal quality fallback stays on the selected camera');
      captures.at(-1).getVideoTracks()[0].dispatchEvent(new Event('ended'));
      check(allCapturedTracksStopped() && !service.getCameraStream(), 'External device removal tears down outgoing clones');
      await service.startCamera();
      check(container.querySelector('#camera-effects-status').textContent === '',
        'Successful camera recovery clears stale settings errors');
      for (const [selector, attribute] of [
        ['[data-camera-mode="blur"]', 'data-camera-mode'],
        ['[data-camera-background="color"]', 'data-camera-background'],
      ]) {
        const card = container.querySelector(selector);
        const value = card?.getAttribute(attribute);
        if (!card || !value) throw new Error('Missing effect selection fixture');
        card.setAttribute(attribute, 'invalid-control');
        card.click();
        await until(() => !service.getCameraStream()
          && container.querySelector('#camera-effects-status').textContent === t('cameraEffects.errorSettings'),
        'Invalid control value was not reported explicitly');
        check(allCapturedTracksStopped(), 'Invalid effect control fails closed without silently ignoring the choice');
        card.setAttribute(attribute, value);
        await service.startCamera();
      }
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      check(allCapturedTracksStopped() && !service.getCameraStream(), 'Page close releases all camera ownership');
      check(workers.size === 0, 'Off never loads a processing worker');
      return checks;
    }
    const enabling = service.setCameraEffects({ mode: 'chroma' });
    check(callStream.getVideoTracks()[0].readyState === 'ended', 'Enabling a privacy effect immediately blocks the old raw output');
    await enabling;
    let output = service.getCameraStream();
    check(output && output !== captures[0] && output !== callStream, 'Enabled effects return a processed outgoing stream');
    check(requests.length === 1, 'Enabling effects reuses the same hardware capture');
    await watch(output);
    await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221]),
      'Physical green screen is replaced with the selected solid color');
    await expectVideoPixel(0.5, 0.5, actual => near(actual, [224, 16, 16]), 'Physical chroma preserves non-green foreground');
    check(pixel(0.9, 0.85)[3] === 255, 'Transmitted canvas video is composited opaque');
    container.querySelector('[data-camera-preview-toggle]').click();
    await until(() => preview.srcObject === output, 'Settings preview does not match the outgoing processed stream');
    check(requests.length === 1, 'Call preview does not create duplicate hardware capture');

    console.log('CAMERA TEST actual loopback transmission');
    peerA = new RTCPeerConnection({ iceServers: [] });
    peerB = new RTCPeerConnection({ iceServers: [] });
    peerA.onicecandidate = event => { if (event.candidate) void peerB.addIceCandidate(event.candidate); };
    peerB.onicecandidate = event => { if (event.candidate) void peerA.addIceCandidate(event.candidate); };
    let remote = null;
    peerB.ontrack = event => { remote = event.streams[0]; };
    sender = peerA.addTrack(output.getVideoTracks()[0], output);
    await peerA.setLocalDescription(await peerA.createOffer());
    await peerB.setRemoteDescription(peerA.localDescription);
    await peerB.setLocalDescription(await peerB.createAnswer());
    await peerA.setRemoteDescription(peerB.localDescription);
    await until(() => remote, 'Loopback peer did not receive the processed camera');
    const remoteVideo = document.createElement('video');
    remoteVideo.muted = true;
    remoteVideo.playsInline = true;
    document.body.append(remoteVideo);
    await watch(remote, remoteVideo);
    await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221], 35),
      'Actual WebRTC receiver sees the keyed composite, not the raw camera', remoteVideo);

    console.log(`CAMERA TEST persistent image and ${phase === 'chroma' ? 'physical chroma settings' : 'all AI effects'}`);
    const image = await backgroundImage();
    const stableTrack = output.getVideoTracks()[0];
    const tuning = service.setCameraEffects({ keyTolerance: 27 });
    check(service.getCameraState().status === 'starting' && service.getCameraStream() === output
      && stableTrack.readyState === 'live' && !stableTrack.enabled,
    'Same-track tuning suspends preview readiness, not the validity of an in-flight publication');
    await tuning;
    await service.setCameraBackgroundImage(image);
    await service.setCameraEffects({ backgroundSource: 'image' });
    check(service.getCameraStream().getVideoTracks()[0] === stableTrack, 'Effect/image changes preserve the processed sender track');
    await watch(service.getCameraStream());
    await expectVideoPixel(0.9, 0.85, actual => near(actual, [222, 32, 170]),
      'Physical chroma can composite onto a chosen image');
    const reloaded = await new CameraEffectsStore().load();
    check(reloaded.image?.name === image.name && reloaded.settings.mode === 'chroma', 'Image and effect choices survive reloading the persistent store');
    check(reloaded.image.blob.size > 0 && reloaded.image.blob.size <= 2 * 1024 * 1024, 'Saved image is bounded');
    check(container.querySelector('#camera-effects-image-name').textContent === image.name
      && !container.querySelector('#camera-effects-image-name b'), 'Custom image names are rendered as text, never HTML');
    // Framing only moves the picture: it must reach the running effect without blanking or restarting the camera.
    await service.setCameraBackgroundImage(await backgroundImage('split.png', [222, 32, 170], [32, 170, 222]));
    await watch(service.getCameraStream());
    await expectVideoPixel(0.9, 0.85, actual => near(actual, [32, 170, 222]), 'A centered split image shows its right half on the right');
    const framingStates = [];
    const stopFramingStates = service.subscribeCameraState(state => framingStates.push(state.status));
    const framing = service.setCameraEffects({ backgroundZoom: 200, backgroundPositionX: 0 });
    check(service.getCameraState().status === 'ready' && stableTrack.enabled, 'Framing the image never suspends the camera');
    await framing;
    await expectVideoPixel(0.9, 0.85, actual => near(actual, [222, 32, 170]), 'Framing reaches the running effect');
    stopFramingStates();
    check(framingStates.every(status => status === 'ready') && service.getCameraStream().getVideoTracks()[0] === stableTrack,
      'Framing never restarts the camera preview');
    check((await new CameraEffectsStore().load()).settings.backgroundZoom === 200, 'Framing is saved');
    await service.setCameraBackgroundImage(image);
    await watch(service.getCameraStream());
    if (phase !== 'chroma') {
      await service.setCameraEffects({ mode: 'color', backgroundColor: '#1122dd' });
      await watch(service.getCameraStream());
      await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221]),
        'Real local person segmentation replaces the background with a color');
      await service.setCameraEffects({ mode: 'image' });
      await watch(service.getCameraStream());
      await expectVideoPixel(0.9, 0.85, actual => near(actual, [222, 32, 170]),
        'Real local person segmentation replaces the background with the saved image');
      await service.setCameraEffects({ mode: 'blur', blurRadius: 24 });
      await watch(service.getCameraStream());
      await expectVideoPixel(0.07, 0.2, actual => actual[0] > 15 && actual[0] < 240, 'Blur changes sharp background stripes');
    }
    check(requests.length === 1 && service.getCameraStream().getVideoTracks()[0] === stableTrack,
      `${phase === 'chroma' ? 'Physical chroma settings' : 'All four effects'} share capture and reuse one outgoing canvas track`);

    console.log('CAMERA TEST mirroring');
    // The source stripes sit on the left; mirrored video shows them on the right.
    const imageColor = [222, 32, 170];
    // Physical chroma replaces the green with the image in every phase, without depending on segmentation.
    await service.setCameraEffects({ mode: 'chroma', backgroundSource: 'image', mirror: true });
    await watch(service.getCameraStream());
    await expectVideoPixel(0.07, 0.2, actual => near(actual, imageColor), 'Mirroring moves the left stripes away from the left side');
    await expectVideoPixel(0.93, 0.2, actual => !near(actual, imageColor, 60),
      'Mirrored stripes appear on the right, over an unflipped replaced background');
    await service.setCameraEffects({ mode: 'off' });
    check(service.getCameraStream()?.getVideoTracks()[0] === stableTrack,
      'Mirroring alone keeps the processed track instead of sending the raw camera');
    await watch(service.getCameraStream());
    await expectVideoPixel(0.07, 0.2, actual => near(actual, [0, 255, 0], 40), 'Mirroring works with every effect off');
    await expectVideoPixel(0.93, 0.2, actual => !near(actual, [0, 255, 0], 60), 'Mirroring without effects still flips the stripes');
    await service.setCameraEffects({ mirror: false });
    await watch(service.getCameraStream());
    await expectVideoPixel(0.93, 0.2, actual => near(actual, [0, 255, 0], 40), 'Turning mirroring off restores the original camera');
    check(requests.length === 1, 'Mirroring never reopens the camera hardware');
    await service.setCameraEffects({ mode: 'chroma' });

    console.log('CAMERA TEST quality, device switching and runtime failures');
    settings.customProfile = { ...settings.customProfile, cameraWidth: 160, cameraHeight: 90, cameraFps: 12 };
    await service.applyQualityPreset('CUSTOM');
    await until(async () => { await watch(service.getCameraStream()); return sampleVideo.videoWidth === 160 && sampleVideo.videoHeight === 90; },
      'Quality changes did not update effect output bounds', 65000);
    check(requests.length === 1, 'Quality changes do not reopen hardware');
    await service.setCameraEffects({ mode: 'chroma', backgroundSource: 'color' });
    let frames = 0;
    let frameId;
    const countFrame = () => { frames++; frameId = sampleVideo.requestVideoFrameCallback(countFrame); };
    frameId = sampleVideo.requestVideoFrameCallback(countFrame);
    await tick(1200);
    sampleVideo.cancelVideoFrameCallback(frameId);
    check(frames > 0 && frames <= 16, `Frame rate remains bounded, got ${frames} frames in 1.2 s`);
    const previousRaw = captures[0];
    const previousWorkers = new Set(workers);
    await service.setCameraDevice('camera-fixture-b');
    output = service.getCameraStream();
    await replaceChain;
    await watch(output);
    await watch(remote, remoteVideo);
    check(requests.length === 2 && previousRaw.getTracks().every(track => track.readyState === 'ended'),
      'Device switch stops the old capture before opening the new one');
    check(requests[1].video.deviceId.exact === 'camera-fixture-b', 'Device selection applies to the actual capture');
    check(sender.track === output.getVideoTracks()[0] && preview.srcObject === output,
      'Replacement hook updates transport and preview: ' + JSON.stringify({
        sender: sender.track?.id, output: output.getVideoTracks()[0].id,
        preview: preview.srcObject?.id, expectedStream: output.id, state: service.getCameraState().status,
      }));
    await expectVideoPixel(0.9, 0.85, actual => near(actual, [17, 34, 221], 35),
      'Replacement continues transmitting the processed video', remoteVideo);
    // Retired workers can still await their asynchronous disposal acknowledgement.
    const worker = [...workers].find(candidate => !previousWorkers.has(candidate));
    check(worker, 'Device switch creates a new processing worker for runtime failure injection');
    worker.dispatchEvent(new ErrorEvent('error', { message: 'Fixture worker failure', cancelable: true }));
    await until(() => workers.size === 0 && service.getCameraState().status === 'error', 'Runtime failure did not terminate processing');
    await replaceChain;
    check(service.getCameraStream() === null && allCapturedTracksStopped() && sender.track === null,
      'A runtime effect failure stops raw capture and outgoing sender, with no unprocessed fallback');
    check(store.snapshot.settings.mode === 'chroma', 'Failure does not silently switch saved effects Off');
    check(container.querySelector('#camera-effects-status').textContent === t('cameraEffects.errorProcessing'),
      'Processing failure has explicit localized feedback');
    peerA.close();
    peerB.close();
    peerA = peerB = sender = null;

    console.log('CAMERA TEST cancellation, privacy and teardown races');
    await service.setCameraEffects({ mode: 'off' });
    captureMode = 'pending';
    const requestCount = requests.length;
    const first = service.startCamera().then(() => null, error => error);
    await until(() => pendingCapture, 'Pending capture did not start');
    service.stopCamera();
    captureMode = 'normal';
    const second = service.startCamera();
    check(requests.length === requestCount + 1, 'A second start waits for the pending hardware request instead of overlapping it');
    pendingCapture(capture());
    pendingCapture = null;
    check((await first)?.name === 'AbortError', 'A stopped camera startup rejects as cancelled');
    await second;
    check(requests.length === requestCount + 2, 'Replacement opens once the obsolete pending capture is closed');
    service.stopCamera();
    await service.setCameraEffects({ mode: 'chroma' });
    captureMode = 'denied';
    const deniedStart = requests.length;
    const denial = await rejected(() => service.startCamera(), 'Permission denial must reject startup');
    check(denial.code === 'permission' && requests.length === deniedStart + 1, 'Permission denial is explicit and does not retry other cameras');
    check(store.snapshot.settings.mode === 'chroma' && !service.getCameraStream(), 'Denied enabled effect cannot expose raw video');
    captureMode = 'constraints';
    await service.setCameraEffects({ mode: 'off' });
    const beforeFallback = requests.length;
    await service.startCamera();
    check(requests.length === beforeFallback + 2, 'Exact resolution may fall back to ideal constraints');
    check(requests.at(-1).video.deviceId.exact === requests.at(-2).video.deviceId.exact,
      'Resolution fallback stays on the explicitly selected camera');
    service.stopCamera();
    await service.setCameraEffects({ mode: 'image' });
    await service.removeCameraBackgroundImage();
    check(store.snapshot.settings.mode === 'color' && !store.snapshot.image, 'Removing an active image explicitly chooses a safe solid replacement');
    await service.setCameraEffects({ mode: 'image' });
    const beforeMissingImage = requests.length;
    const missingImage = await rejected(() => service.startCamera(), 'Image effect without an image must fail closed');
    check(missingImage.code === 'imageMissing' && requests.length === beforeMissingImage, 'Missing image is rejected before hardware capture');
    await service.setCameraEffects({ mode: 'chroma' });
    await service.startCamera();
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    await until(() => workers.size === 0, 'Page close did not terminate effect workers');
    check(allCapturedTracksStopped() && service.getCameraStream() === null, 'Page close tears down all hardware and output tracks');
    check([...callbacks.values()].every(ids => ids.size === 0), 'No requestVideoFrameCallback loops remain after stop');
    check(videos.filter(video => ![sampleVideo, remoteVideo].includes(video)).every(video => !video.srcObject),
      'Hidden processing video elements release their camera streams');
    control.cleanup();
    control = null;
    return checks;
  } finally {
    releaseSnapshot?.();
    transitionLease?.release();
    control?.cleanup();
    service.stopCamera();
    await replaceChain;
    sender = null;
    peerA?.close();
    peerB?.close();
    offError();
    offReplace();
    offStop();
    await until(() => workers.size === 0, 'Camera worker leaked at fixture cleanup');
    clearInterval(sourceTimer);
    sourceStream.getTracks().forEach(track => track.stop());
    workerSource?.stop();
    for (const stream of captures) stream.getTracks().forEach(track => track.stop());
    for (const video of videos) {
      video.pause();
      video.srcObject = null;
      video.remove();
    }
    container.remove();
    navigator.mediaDevices.getUserMedia = original.gum;
    window.createImageBitmap = original.bitmap;
    if (original.visibility) Object.defineProperty(document, 'visibilityState', original.visibility);
    else Reflect.deleteProperty(document, 'visibilityState');
    store.update = original.storeUpdate;
    window.Worker = original.Worker;
    document.createElement = original.createElement;
    HTMLVideoElement.prototype.requestVideoFrameCallback = original.requestFrame;
    HTMLVideoElement.prototype.cancelVideoFrameCallback = original.cancelFrame;
    settings.selectedCameraId = original.camera;
    settings.customProfile = original.profile;
    service.setQualityPreset(settings.qualityPreset);
  }
}
