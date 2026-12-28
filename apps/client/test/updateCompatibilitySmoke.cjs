const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const clientRoot = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const test = require('node:test');
  test('desktop compatibility warnings precede download and honor cancellation and locale', {
    timeout: 120_000,
  }, async () => {
    const profile = path.join(clientRoot, 'dist-test', `update-compatibility-profile-${process.pid}`);
    fs.mkdirSync(profile, { recursive: true });
    const env = { ...process.env, MONKY_UPDATE_COMPAT_PROFILE: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    try {
      const code = await new Promise((resolve, reject) => {
        const child = spawn(require('electron'), [__filename], { env, cwd: clientRoot, stdio: 'inherit' });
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
  app.setPath('userData', process.env.MONKY_UPDATE_COMPAT_PROFILE);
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
    vite = await createServer({
      configFile: path.join(clientRoot, 'vite.config.ts'), logLevel: 'error',
      cacheDir: path.join(app.getPath('userData'), 'vite-cache'),
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
      plugins: [{
        name: 'update-compatibility-fixture',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url?.startsWith('/__update_metadata__/')) {
              if (request.url.endsWith('/redirect')) {
                response.writeHead(302, { Location: '/__update_metadata__/payload' });
                response.end();
              } else if (request.url.endsWith('/large')) {
                response.end('x'.repeat(16 * 1024 + 1));
              } else if (!request.url.endsWith('/wait')) {
                response.setHeader('Content-Type', 'application/json');
                response.end(JSON.stringify({ version: '99.0.0-beta' }));
              }
              return;
            }
            if (request.url !== '/__update_compatibility__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/styles/theme.css"></head><body></body></html>');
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
    const { requestUpdateMetadata } = require('../dist-electron/main/updateMetadataRequest');
    const metadataUrl = `http://127.0.0.1:${address.port}/__update_metadata__`;
    const redirect = await requestUpdateMetadata(`${metadataUrl}/redirect`, { signal: AbortSignal.timeout(5000) });
    assert.equal(redirect.status, 302, 'Chromium metadata transport must expose manual redirects rather than reject them');
    assert.ok(redirect.headers.get('location')?.endsWith('/__update_metadata__/payload'));
    const metadata = await requestUpdateMetadata(`${metadataUrl}/payload`, { signal: AbortSignal.timeout(5000) });
    assert.deepEqual(await metadata.json(), { version: '99.0.0-beta' });
    await assert.rejects(requestUpdateMetadata(`${metadataUrl}/large`, { signal: AbortSignal.timeout(5000) }), /size limit/);
    const controller = new AbortController();
    const stalled = requestUpdateMetadata(`${metadataUrl}/wait`, { signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(stalled, /abort/i);
    console.log('Chromium metadata: manual redirect, bounded body and network cancellation passed');
    browser = new BrowserWindow({
      show: false, width: 700, height: 650, useContentSize: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true },
    });
    browser.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    timeout = setTimeout(() => { console.error('Update compatibility smoke timed out'); void finish(1); }, 90_000);
    for (const language of ['pt-BR', 'en']) {
      await browser.loadURL(`http://127.0.0.1:${address.port}/__update_compatibility__`);
      await browser.webContents.executeJavaScript('localStorage.clear(); sessionStorage.clear();', true);
      const checks = await browser.webContents.executeJavaScript(
        `(${runRegression.toString()})(${JSON.stringify(language)})`, true);
      console.log(`Update compatibility (${language}): ${checks} checks passed`);
    }
    await finish(0);
  }).catch(async (error) => { console.error(error); await finish(1); });
}

async function runRegression(language) {
  const downloads = [];
  const version = '99.0.0-beta';
  let result = { ok: true, available: true, version };
  let assessment = { ok: true, warnings: [] };
  let checkGate = null;
  let downloadGate = null;
  let preflightGate = null;
  let boundary = false;
  const callbacks = {};
  const cancelled = [];
  const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
  };
  const previousList = {
    ok: true,
    versions: [{ version: '42.33.1', publishedAt: '2026-12-11T00:00:00Z' }, { version: '42.16.4', publishedAt: null }],
    hasMore: true,
    newest: { stable: '42.33.1', beta: '42.34.0-beta' },
  };
  const olderPage = { ok: true, versions: [{ version: '34.0.7-beta', publishedAt: null, unavailable: 'protocol' }], hasMore: false };
  const pagesAsked = [];
  let listGate = null;
  let selection = { ok: false, blockedServers: ['<Hosted server>'] };
  const selections = [];
  let appVersion = '40.0.0';
  window.api = {
    setLanguage: async () => {},
    setUpdateChannel: async () => ({ ok: true }),
    getUpdateOutcome: async () => null,
    getAutoStart: async () => false,
    getAppVersion: async () => appVersion,
    listPreviousVersions: async page => {
      pagesAsked.push(page);
      return listGate ? listGate.promise : page === 1 ? previousList : olderPage;
    },
    selectUpdateVersion: async (target, id) => { selections.push({ target, id }); return selection; },
    checkForUpdates: async id => {
      if (checkGate) { checkGate.id = id; return checkGate.promise; }
      return result;
    },
    checkUpdateCompatibility: async (_version, id) => {
      if (preflightGate) { preflightGate.id = id; return preflightGate.promise; }
      return assessment;
    },
    downloadUpdate: async (target, id) => {
      downloads.push(target);
      downloadGate = { ...deferred(), id };
      return downloadGate.promise;
    },
    cancelUpdate: async id => {
      if (boundary) return { ok: true, cancelled: false };
      cancelled.push(id);
      for (const gate of [checkGate, downloadGate, preflightGate]) {
        if (gate?.id === id && !gate.ignoreCancel) gate.resolve({ ok: false, cancelled: true });
      }
      return { ok: true, cancelled: true };
    },
    onUpdateProgress: callback => { callbacks.progress = callback; return () => {}; },
    onUpdateDownloaded: callback => { callbacks.downloaded = callback; return () => {}; },
    onUpdateError: callback => { callbacks.error = callback; return () => {}; },
  };
  const { setLanguage, t } = await import('/i18n/index.ts');
  setLanguage(language);
  const { updateService } = await import('/core/UpdateService.ts');
  await updateService.init();
  let checks = 0;
  const check = (value, message) => { if (!value) throw new Error(message); checks++; };
  const settle = async (predicate, message) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(message);
  };
  const banner = () => document.querySelector('.update-banner:not([data-ui-closing])');
  const updateButton = () => banner()?.querySelector('.update-banner__download');
  const openDialog = () => document.querySelector(':is(.modal-backdrop:not([data-ui-closing]), [data-modal-step]) .update-compatibility-card');
  await updateService.checkManually();
  check(!document.querySelector('.update-bot-compatibility'), 'General banner must never mention bots');
  updateButton().click();
  await settle(() => downloads.length === 1, 'Same-protocol update did not begin');
  check(!document.querySelector('[role="dialog"]'), 'Compatible update must not add a compatibility confirmation');
  callbacks.progress(35);
  check(banner().querySelector('.update-banner__text').textContent.includes('35'), 'Progress was not displayed');
  check(updateButton().textContent === t('common.cancel'), 'Download needs a cancel button');
  banner().querySelector('.update-banner__dismiss').click();
  await settle(() => !document.querySelector('.update-banner:not([data-ui-closing])'), 'Download X did not cancel and close');
  check(cancelled.length === 1, 'Download close must cancel the real operation, not just hide it');
  check(!localStorage.getItem('monky_dismissed_update'), 'Cancelling must allow a later retry of the same release');
  downloadGate = null;
  await settle(() => !updateService.startingDownload, 'Cancelled download did not settle');
  callbacks.error(new Error('Late cancelled download error'));
  check(!banner(), 'A late download error must not recreate the cancelled banner');

  checkGate = { ...deferred(), ignoreCancel: true };
  const pendingCheck = updateService.checkManually();
  banner().querySelector('.update-banner__dismiss').click();
  checkGate.resolve(result);
  check((await pendingCheck).status === 'cancelled', 'A late successful check must still report cancellation');
  checkGate = null;
  await new Promise(resolve => setTimeout(resolve, 20));
  check(!document.querySelector('.update-banner:not([data-ui-closing])'), 'A late check result must not recreate a cancelled banner');

  const { AboutTab } = await import('/views/settings/tabs/AboutTab.ts');
  const about = new AboutTab();
  const root = document.createElement('main');
  root.innerHTML = about.renderHtml();
  document.body.appendChild(root);
  about.attachEvents(root);
  checkGate = deferred();
  const settingsCheck = root.querySelector('#btn-check-updates');
  settingsCheck.click();
  check(settingsCheck.textContent === t('common.cancel'), 'Settings check must turn into Cancel');
  settingsCheck.click();
  await settle(() => settingsCheck.textContent === t('settings.checkUpdates'), 'Settings cancellation did not restore the action');
  check(root.querySelector('#settings-update-status').textContent === '', 'Cancellation must not claim everything is up to date');
  checkGate = null;
  about.cleanup();
  root.remove();

  assessment = { ok: true, warnings: [{ serverName: '<Local server>', bots: [{ name: '<Music bot>', status: 'incompatible' }] }] };
  await updateService.checkManually();
  check(!document.querySelector('.update-bot-compatibility'), 'Local incompatibility must not leak into the general banner');
  setLanguage(language === 'pt-BR' ? 'en' : 'pt-BR');
  check(banner().querySelector('.update-banner__text').innerHTML === t('update.available', { version }),
    'The general banner must follow the selected app language');
  setLanguage(language);
  updateButton().click();
  await settle(openDialog, 'Compatibility confirmation did not open');
  check(downloads.length === 1, 'No package may download before confirmation');
  check(openDialog().textContent.includes('<Music bot>'), 'Warning must name the actual bot as escaped text');
  check(openDialog().textContent.includes('<Local server>'), 'Warning must name the actual local server');
  check(!openDialog().querySelector('music'), 'Bot names must never be interpreted as HTML');
  check(document.activeElement.dataset.action === 'cancel', 'The safe action must receive initial focus');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  check(document.activeElement === openDialog().querySelector('.modal-close-btn'), 'Tab must wrap within the warning');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
  check(document.activeElement === openDialog().querySelector('.modal-footer [data-action="cancel"]'), 'Shift+Tab must wrap back to the safe action');
  check(banner()?.hidden ||
    !banner(),
  'The high-z-index update banner must not cover its confirmation');
  openDialog().querySelector('.modal-close-btn').click();
  await settle(() => !document.querySelector('[role="dialog"]') && !banner().hidden,
    'Cancelled update did not restore its banner');
  check(document.activeElement === updateButton(), 'Closing the warning must restore keyboard focus to the update action');
  check(downloads.length === 1, 'Closing the warning must leave the package untouched');
  updateButton().click();
  await settle(openDialog, 'Second confirmation did not open');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle(() => !document.querySelector('[role="dialog"]'), 'Escape must dismiss the warning');
  await settle(() => !updateService.startingDownload, 'Dismissed warning did not settle');

  assessment = { ok: true, warnings: [{ serverName: 'Stopped', bots: [{ name: 'Unknown', status: 'unknown' }] }] };
  await updateService.checkManually();
  updateButton().click();
  await settle(openDialog, 'Unknown compatibility dialog did not open');
  check(openDialog().textContent.includes(t('update.localBotsUnknownTitle')), 'Missing metadata must not claim incompatibility');
  assessment = { ok: true, warnings: [] };
  openDialog().querySelector('[data-action="retry"]').click();
  await settle(() => downloadGate, 'A successful compatibility retry did not continue');
  updateButton().click();
  await settle(() => !updateService.startingDownload, 'Retried download did not cancel');
  downloadGate = null;

  preflightGate = deferred();
  await updateService.checkManually();
  updateButton().click();
  await settle(() => preflightGate.id, 'Preflight did not begin');
  banner().querySelector('.update-banner__dismiss').click();
  await settle(() => !updateService.startingDownload, 'Preflight cancellation did not settle');
  preflightGate = null;
  check(downloads.length === 2, 'Cancelled preflight must not start a download');

  assessment = { ok: true, warnings: [] };
  appVersion = '42.34.0-beta';
  const { settingsStore } = await import('/stores/settingsStore.ts');
  settingsStore.updateBetaChannel = true;
  localStorage.setItem('monky_dismissed_update', '41.0.0');
  const back = new AboutTab();
  const backRoot = document.createElement('main');
  backRoot.innerHTML = back.renderHtml();
  document.body.appendChild(backRoot);
  back.attachEvents(backRoot);
  const backTrigger = backRoot.querySelector('#btn-previous-version');
  const versionSelect = backRoot.querySelector('#select-previous-version');
  const backInstall = backRoot.querySelector('#btn-previous-version-install');
  check(versionSelect.disabled && backInstall.disabled, 'Nothing can be installed before the versions load');
  const versionsLoading = backRoot.querySelector('#previous-version-loading');
  listGate = deferred();
  backTrigger.click();
  check(backTrigger.getAttribute('aria-expanded') === 'true', 'The previous version panel must announce that it opened');
  check(!versionsLoading.hidden && backRoot.querySelector('#previous-version-field').getAttribute('aria-busy') === 'true',
    'A shimmer stands in for the versions while they load');
  listGate.resolve(previousList);
  listGate = null;
  await settle(() => !versionSelect.disabled, 'The previous versions did not load');
  check(versionsLoading.hidden, 'The shimmer leaves once the versions arrive');
  check(pagesAsked.join() === '1' && [...versionSelect.options].map(option => option.value).join() === '42.33.1,42.16.4',
    'Opening loads only the first page, newest first');
  const { SELECT_REACHED_END } = await import('/core/SelectEnhancer.ts');
  listGate = deferred();
  versionSelect.dispatchEvent(new CustomEvent(SELECT_REACHED_END));
  versionSelect.dispatchEvent(new CustomEvent(SELECT_REACHED_END));
  const loadingMore = [...versionSelect.options].at(-1);
  check(loadingMore.disabled && loadingMore.dataset.loading === '3' && loadingMore.textContent === t('settings.previousVersionLoadingMore'),
    'The end of the list shimmers while older versions are on their way, read as a loading message');
  check(pagesAsked.join() === '1,2', 'Reaching the end again while a page loads asks for it once');
  listGate.resolve(olderPage);
  listGate = null;
  await settle(() => versionSelect.options[versionSelect.options.length - 1]?.value === '34.0.7-beta',
    'The next page did not arrive');
  check([...versionSelect.options].map(option => option.value).join() === '42.33.1,42.16.4,34.0.7-beta' &&
    versionSelect.value === '42.33.1', 'Older versions join the end of the list without changing the choice');
  versionSelect.dispatchEvent(new CustomEvent(SELECT_REACHED_END));
  check(pagesAsked.join() === '1,2', 'Nothing is asked after the last page');
  const tooOld = [...versionSelect.options].find(option => option.value === '34.0.7-beta');
  check(tooOld.disabled && tooOld.textContent.includes(t('settings.previousVersionTooOld')),
    'A version that cannot be installed stays visible, disabled, with the reason');
  versionSelect.value = '34.0.7-beta';
  versionSelect.dispatchEvent(new Event('change'));
  check(backInstall.disabled, 'A disabled version cannot be installed');
  versionSelect.value = '42.16.4';
  versionSelect.dispatchEvent(new Event('change'));
  check(!backInstall.disabled, 'An installable version can be installed');
  const downloadsBefore = downloads.length;
  backInstall.click();
  await settle(() => versionSelect.getAttribute('aria-invalid') === 'true', 'A hosted server must refuse the version');
  check(document.querySelector('.chat-copy-toast[role="alert"]')?.textContent.includes('<Hosted server>'),
    'The refusal names the hosted server, as text');
  await settle(() => !updateService.startingDownload, 'The refused version did not settle');
  check(selections.at(-1).target === '42.16.4' && downloads.length === downloadsBefore, 'A refused version never downloads');

  selection = { ok: true };
  versionSelect.value = '42.33.1';
  const backDialog = () => document.querySelector('.modal-backdrop:not([data-ui-closing]) .dialog-card');
  backInstall.click();
  await settle(backDialog, 'Going back must ask first');
  check(backDialog().textContent.includes('42.33.1') && backDialog().textContent.includes(t('update.previousVersionStableNote')),
    'The confirmation names the version and says the beta channel turns off');
  check(document.activeElement?.dataset.action === 'cancel', 'Declining is the focused action');
  backDialog().querySelector('[data-action="cancel"]').click();
  await settle(() => !updateService.startingDownload, 'Declining did not settle');
  check(downloads.length === downloadsBefore, 'Declining never downloads');

  backInstall.click();
  await settle(backDialog, 'The confirmation did not open again');
  backDialog().querySelector('[data-action="confirm"]').click();
  await settle(() => downloads.length === downloadsBefore + 1, 'The confirmed version did not download');
  check(downloads.at(-1) === '42.33.1', 'The download is the chosen previous version');
  callbacks.downloaded({ manual: false });
  check(settingsStore.updateBetaChannel === false, 'Leaving a beta for a stable version turns the beta channel off');
  check(localStorage.getItem('monky_update_skip_through') === '42.34.0-beta', 'The version left is no longer offered');
  check(localStorage.getItem('monky_dismissed_update') === '42.33.1', 'Older apps are handed the release their channel offers');
  callbacks.error(new Error('Installer failed'));
  check(settingsStore.updateBetaChannel === true && localStorage.getItem('monky_update_skip_through') === null &&
    localStorage.getItem('monky_dismissed_update') === '41.0.0', 'A failed install keeps the preferences it found');
  downloadGate.resolve({ ok: true });
  await settle(() => !updateService.startingDownload, 'The failed install did not settle');
  downloadGate = null;
  back.cleanup();
  backRoot.remove();
  localStorage.removeItem('monky_dismissed_update');

  assessment = { ok: true, warnings: [{ serverName: 'Local', bots: [{ name: 'Old bot', status: 'incompatible' }] }] };
  await updateService.checkManually();
  updateButton().click();
  await settle(openDialog, 'Final compatibility confirmation did not open');
  openDialog().querySelector('[data-action="install"]').click();
  await settle(() => downloadGate, 'Explicit install consent did not begin download');
  check(downloads.at(-1) === version, 'Download must remain pinned to the reviewed release');
  boundary = true;
  callbacks.downloaded({ manual: false });
  downloadGate.resolve({ ok: true });
  await settle(() => !updateService.startingDownload, 'Completed download did not settle');
  check(banner().querySelector('.update-banner__text').textContent === t('update.installing'), 'Installation must clearly announce the safe cancellation boundary');
  check(banner().querySelectorAll('button').length === 0, 'Installation must not offer unsafe cancellation');
  return checks;
}
