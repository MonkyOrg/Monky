const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const clientRoot = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const { test } = require('node:test');
  const assert = require('node:assert/strict');
  test('export dialogs hold weak passwords back with a marked field and an alert toast', { timeout: 120000 }, async () => {
    const profile = path.join(clientRoot, 'dist-test', `export-password-profile-${process.pid}`);
    fs.mkdirSync(profile, { recursive: true });
    const env = { ...process.env, MONKY_EXPORT_PASSWORD_PROFILE: profile };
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
  app.on('window-all-closed', () => {});
  app.setPath('userData', process.env.MONKY_EXPORT_PASSWORD_PROFILE);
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
      server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false, watch: null },
      plugins: [{
        name: 'export-password-fixture',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url !== '/__export_password__') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><html><head><link rel="stylesheet" href="/styles/theme.css"></head><body></body></html>');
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
    const origin = `http://127.0.0.1:${address.port}`;
    browser = new BrowserWindow({
      show: false, width: 1000, height: 900,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true },
    });
    browser.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    browser.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: new URL(details.url).origin !== origin });
    });
    timeout = setTimeout(() => { console.error('Export password DOM regression timed out'); void finish(1); }, 90000);
    for (const language of ['pt-BR', 'en']) {
      await browser.loadURL(`${origin}/__export_password__`);
      const checks = await browser.webContents.executeJavaScript(`(${runRegression.toString()})(${JSON.stringify(language)})`, true);
      if (browser.isVisible()) throw new Error('The export password regression must remain offscreen');
      console.log(`Export password dialogs (${language}): ${checks} checks passed`);
    }
    await finish(0);
  }).catch(async (error) => { console.error(error); await finish(1); });
}

async function runRegression(language) {
  const { setLanguage, t } = await import('/i18n/index.ts');
  setLanguage(language);
  const { exportPasswordHint } = await import('/views/exportPassword.ts');
  const { showIdentityExportDialog, showIdentityRestoreDialog } = await import('/views/IdentityDialogs.ts');
  const { connectionStore } = await import('/stores/connectionStore.ts');
  // The hint carries the shared policy floor (SECRET_PASSWORD_MIN_LENGTH).
  const minimum = Number(exportPasswordHint().match(/\d+/)?.[0]);
  let checks = 0;
  const check = (value, message) => { if (!value) throw new Error(message); checks++; };
  const waitFor = (predicate, describeFailure) => new Promise((resolve, reject) => {
    let frame;
    const timer = setTimeout(() => {
      cancelAnimationFrame(frame);
      reject(new Error(describeFailure()));
    }, 5000);
    const poll = () => {
      const value = predicate();
      if (value) {
        clearTimeout(timer);
        resolve(value);
      } else {
        frame = requestAnimationFrame(poll);
      }
    };
    poll();
  });
  const openDialog = () => document.querySelector('.modal-backdrop:not([data-ui-closing])');
  const toast = () => document.querySelector('.chat-copy-toast--danger:not([data-ui-closing])');
  const dismissToast = async () => {
    toast()?.querySelector('.chat-copy-toast-close')?.click();
    await waitFor(() => !toast(), () => 'The error toast did not close');
  };
  const tooShort = t('backup.passwordTooShort', { min: minimum });
  const tooCommon = t('backup.passwordTooCommon');
  const strong = 'correct horse battery';
  check(minimum >= 8, `The policy asks for at least 8 characters, not ${minimum}`);
  const exported = [];
  const saved = [];
  const decrypted = [];
  window.api = {
    exportIdentity: async (password, extras, dmMode) => { exported.push({ password, extras: JSON.parse(extras), dmMode }); return 'MONKY-ID2:fixture'; },
    saveBackupFile: async (contents, name) => { saved.push({ contents, name }); return { success: true }; },
    openBackupFile: async () => ({ success: true, contents: 'MONKY-BACKUP2:fixture', name: 'old-backup.monkybackup' }),
    decryptBackup: async (_payload, password) => { decrypted.push(password); return { success: false, error: 'fixture stop' }; },
  };
  connectionStore.saveUserProfile('Ana Lúcia');

  // Identity export: the profile always goes, the rest is chosen, and the result is a file, never a code to copy.
  void showIdentityExportDialog();
  const password = await waitFor(() => document.querySelector('#identity-export-password'), () => 'Identity export did not open');
  const dialog = openDialog();
  check(dialog.querySelector('[data-identity-part="profile"]')?.textContent.includes('Ana Lúcia'), 'The profile that always goes is shown with its name');
  check(!dialog.querySelector('#identity-export-profile'), 'The profile has no switch: it always goes');
  const part = (name) => dialog.querySelector(`#identity-export-${name}`);
  check(part('servers').checked && part('friends').checked && part('settings').checked && !part('history').checked,
    'Servers, friends and settings start on; the history, which can be large, starts off');
  check(!dialog.querySelector('textarea, img[alt*="QR"], #identity-export-code'), 'No code or QR to copy: the identity leaves as a file');
  part('friends').click();
  check(part('history').disabled, 'Without friends the history cannot go');
  part('friends').click();
  check(!part('history').disabled, 'With friends back the history can go again');
  const hint = document.getElementById(password.getAttribute('aria-describedby') ?? '');
  check(hint?.textContent === exportPasswordHint(), 'The password is described by the policy hint');
  const exportButton = document.querySelector('#btn-run-export-identity');
  for (const [weak, message] of [['curta', tooShort], ['password123', tooCommon]]) {
    password.value = weak;
    exportButton.click();
    const alert = await waitFor(toast, () => `No error toast for ${weak}`);
    check(alert.getAttribute('role') === 'alert', 'The explanation is announced as an alert');
    check(alert.textContent.includes(message), `Wrong explanation for ${weak}: ${alert.textContent}`);
    check(password.getAttribute('aria-invalid') === 'true', `The field is marked for ${weak}`);
    check(document.activeElement === password, 'Focus returns to the password');
    await dismissToast();
  }
  check(exported.length === 0, 'A weak password never reaches the main process');
  password.value = strong;
  password.dispatchEvent(new Event('input', { bubbles: true }));
  check(!password.hasAttribute('aria-invalid'), 'Typing clears the invalid mark');
  part('settings').click();
  exportButton.click();
  await waitFor(() => !openDialog(), () => 'Saving the file did not close the export');
  check(exported.length === 1 && exported[0].password === strong, 'An accepted password is exported unchanged');
  check(exported[0].extras.profile?.nickname === 'Ana Lúcia' && exported[0].extras.servers && !exported[0].extras.settings,
    'The profile and the chosen parts go in the file; what was switched off does not');
  check(exported[0].dmMode === 'friends', 'Friends go without the history');
  check(saved.length === 1 && saved[0].contents === 'MONKY-ID2:fixture' && saved[0].name === 'monky-ana-lucia.monkybackup',
    `The file is offered with the profile name: ${saved[0]?.name}`);
  check(!toast(), 'An accepted password raises no error');

  // Restoring only unlocks an existing file, so no policy applies; a file that does not open is explained in the toast.
  const restoring = showIdentityRestoreDialog();
  const unlock = await waitFor(() => document.querySelector('#identity-restore-password'), () => 'Restore did not open');
  check(!unlock.hasAttribute('aria-describedby'), 'No policy hint to unlock');
  document.querySelector('#identity-restore-file').click();
  await waitFor(() => document.querySelector('#identity-restore-file-name')?.textContent === 'old-backup.monkybackup', () => 'The chosen file is not named');
  unlock.value = 'old';
  document.querySelector('#btn-restore-identity-open').click();
  await waitFor(() => decrypted.length === 1, () => 'The unlock password was held back');
  check(decrypted[0] === 'old', 'Older, shorter passwords still unlock their files');
  const failure = await waitFor(toast, () => 'The failed restore was not reported');
  check(failure.textContent.includes('fixture stop') && openDialog(), 'A file that does not open is explained in the toast and the dialog stays');
  await dismissToast();
  openDialog().querySelector('[data-action="cancel"]').click();
  check(await restoring === false, 'Closing without restoring resolves without applying anything');
  return checks;
}
