'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { BOT_SCREEN_DOCUMENT_IPC, BOT_SCREEN_PERMISSION_POLICY_VERSION } = require('@monky/shared');
const { loadMain, fakeIpcMain } = require('./mainModules.cjs');

/**
 * The part of Electron's Session the documents touch. `clearStorageData` behaves as Electron 44's
 * (shell/browser/api/electron_api_session.cc): clearing cookies, which is what omitting `storages`
 * does, resets the media device ID salt for the whole session, whatever `origin` says.
 */
class Session {
  constructor() {
    this.mediaDeviceSalt = 'salt-1';
    this.cleared = [];
    this.cookieJar = new Map([['monky-miniapp://doc-a', ['token']]]);
    this.protocol = { handle() {} };
    this.cookies = {
      get: async ({ url }) => (this.cookieJar.get(url) ?? []).map(name => ({ name })),
      remove: async (url, name) => { this.cookieJar.set(url, (this.cookieJar.get(url) ?? []).filter(value => value !== name)); },
    };
  }
  async clearStorageData(options = {}) {
    if (!options.storages || options.storages.includes('cookies')) this.mediaDeviceSalt = `salt-${this.cleared.length + 2}`;
    this.cleared.push(options);
  }
}

test('leaving a miniapp clears its storage without giving the app\'s microphones and speakers new IDs', async () => {
  const ipcMain = fakeIpcMain();
  const session = new Session();
  const owner = Object.assign(new EventEmitter(), { session, mainFrame: {}, isDestroyed: () => false });
  const { bindBotScreenDocuments } = loadMain('botScreenDocuments', {
    packages: { electron: { ipcMain, protocol: { registerSchemesAsPrivileged() {} } }, 'node:crypto': { randomUUID: () => 'doc-a' } },
  });
  const unbind = bindBotScreenDocuments(contents => contents === owner);
  const event = { sender: owner, senderFrame: owner.mainFrame };
  const url = await ipcMain.handlers.get(BOT_SCREEN_DOCUMENT_IPC.create)(event, '<p>miniapp</p>', {
    policyVersion: BOT_SCREEN_PERMISSION_POLICY_VERSION, serverKey: 'server', botId: 'bot', screenId: 'screen', instanceId: 'one',
  });
  assert.equal(url, 'monky-miniapp://doc-a/index.html');

  await ipcMain.handlers.get(BOT_SCREEN_DOCUMENT_IPC.remove)(event, url);
  assert.equal(session.cleared.length, 1);
  assert.equal(session.cleared[0].origin, 'monky-miniapp://doc-a');
  assert.ok(['localstorage', 'indexdb', 'serviceworkers', 'cachestorage'].every(kind => session.cleared[0].storages.includes(kind)),
    'What the miniapp stored is still cleared');
  assert.deepEqual(session.cookieJar.get('monky-miniapp://doc-a'), [], 'Its cookies are removed too');
  assert.equal(session.mediaDeviceSalt, 'salt-1', 'Saved device choices keep matching the devices');
  unbind();
});
