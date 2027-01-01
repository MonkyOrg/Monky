// Miniapps on the phone: what is open belongs to the call's room, to the person's agreement and to this very instance.
const assert = require('node:assert/strict');
const test = require('node:test');
const { MessageType } = require('@monky/shared');
const { EventBus } = require('@monky/client-core');
const { Miniapps } = require('../src/app/miniapps/Miniapps.ts');

const settle = () => new Promise(resolve => setImmediate(resolve));

const miniapp = (over = {}) => ({
  id: 'game', instanceId: 'one', channelId: 'voice', botId: 'bot', title: 'Game', html: '<b>hi</b>', state: { n: 1 },
  revision: 1, createdAt: 10, creatorUserId: 'ana', ...over,
});

const browser = (over = {}) => miniapp({
  id: 'web', instanceId: 'web-1', html: '', state: null, kind: 'browser', hostSessionId: 'other', broadcastSource: null, ...over,
});

/** A phone in a voice room, with a server that answers when the test says so. */
function phone({ screens = [], features = [], info = null, admin = false } = {}) {
  const requests = [];
  const cancelled = [];
  const state = { room: true, connection: 'c1', admin, canAct: true, media: 'sfu' };
  const session = {
    key: 'server', iceServers: [], events: new EventBus(), bus: new EventBus(),
    client: {
      getConnectionId: () => state.connection,
      getCurrentServerUrl: () => 'wss://monky.example',
      cancelRequest: id => cancelled.push(id),
      sendRequest: (type, payload, id) => new Promise((resolve, reject) => requests.push({ type, payload, id, resolve, reject })),
    },
    stores: {
      server: {
        serverDetails: { id: 'srv', name: 'Server', protocol: { features } },
        currentUser: { id: 'ana', nickname: 'Ana' },
        knownMembers: new Map([['bot', { nickname: 'Bot' }]]),
        isAdminMember: () => state.admin,
        hasPermission: () => state.canAct,
      },
    },
  };
  const log = { appeared: [], disappeared: 0, failed: [], ended: [], storage: [], released: 0, broadcasts: [], warnings: [] };
  const room = { session, channelId: 'voice', sessionId: 'mine' };
  const miniapps = new Miniapps({
    bridge: { html: '', script: '', style: '' },
    session: () => session,
    room: () => (state.room ? room : null),
    media: () => state.media,
    locale: () => 'pt-BR',
    volume: () => 1,
    storageEntry: async scope => ({ id: 'scope', scope, decision: 'ask', usage: { usedBytes: 0, maxBytes: 1048576, objectCount: 0, maxObjects: 10, level: 'ok' } }),
    openStorage: async choice => {
      log.storage.push(choice?.grant);
      return {
        state: async () => ({ scopeId: null, status: 'unavailable', usage: null }),
        request: async () => ({ ok: false, reason: 'unavailable' }),
        release: () => { log.released++; },
      };
    },
    onStorageChanged: () => () => {},
    watch: (_room, screen, events) => {
      const broadcast = { screen, events, synced: [], closed: false };
      log.broadcasts.push(broadcast);
      return { sync: (source, mode) => broadcast.synced.push([source, mode]), close: () => { broadcast.closed = true; } };
    },
    appeared: screen => log.appeared.push(screen.instanceId),
    disappeared: () => { log.disappeared++; },
    failed: problem => log.failed.push(problem),
    ended: title => log.ended.push(title),
    warn: (message, error) => log.warnings.push(`${message}: ${error}`),
  });
  const pending = type => requests.filter(request => request.type === type && !request.done);
  const answer = async (type, value) => {
    const request = pending(type)[0];
    assert.ok(request, `no ${type} was asked`);
    request.done = true;
    request.resolve(value);
    await settle();
  };
  const announce = screen => session.events.emit(`message.${MessageType.BOT_SCREEN_SNAPSHOT}`, screen);
  const remove = (screen, over = {}) => session.events.emit(`message.${MessageType.BOT_SCREEN_REMOVED}`, {
    id: screen.id, instanceId: screen.instanceId, channelId: screen.channelId, reason: 'ended', ...over,
  });
  const start = async () => {
    miniapps.sync();
    await answer(MessageType.BOT_SCREEN_LIST, { channelId: 'voice', screens });
  };
  const openNow = async screen => {
    await miniapps.open(screen);
    if (info) await answer(MessageType.BOT_STORAGE_INFO_GET, info);
    await settle();
    await miniapps.accept('none');
    return miniapps.viewOf(screen);
  };
  return { miniapps, session, state, requests, cancelled, log, pending, answer, announce, remove, start, openNow };
}

test('a miniapp announced while the list is read is not undone by the older answer', async () => {
  const { miniapps, pending, answer, announce, log } = phone();
  miniapps.sync();
  announce(miniapp());
  assert.deepEqual(log.appeared, ['one']);
  await answer(MessageType.BOT_SCREEN_LIST, { channelId: 'voice', screens: [] });
  assert.equal(miniapps.screens().length, 1);
  assert.equal(pending(MessageType.BOT_SCREEN_LIST).length, 1, 'the list is asked again');
  await answer(MessageType.BOT_SCREEN_LIST, { channelId: 'voice', screens: [miniapp()] });
  assert.equal(miniapps.screens().length, 1);
});

test('nothing runs before the person agrees, and the agreement is for that very page', async () => {
  const screen = miniapp();
  const { miniapps, start, announce, log } = phone({ screens: [screen] });
  await start();
  await miniapps.open(screen);
  assert.equal(miniapps.review.screen.instanceId, 'one');
  assert.equal(miniapps.running().length, 0);
  announce(miniapp({ revision: 2, html: '<b>other</b>' }));
  assert.equal(miniapps.review, null, 'another page needs another answer');
  await miniapps.accept('always');
  assert.equal(miniapps.running().length, 0);
  assert.deepEqual(log.storage, [], 'a late press prepares nothing');

  await miniapps.open(miniapps.screens()[0]);
  miniapps.decline();
  assert.equal(miniapps.declined, 'one');
  assert.equal(miniapps.running().length, 0);
});

test('storage on the phone is offered only when an administrator allowed the bot to ask', async () => {
  const usage = { usedBytes: 0, maxBytes: 1048576, objectCount: 0, maxObjects: 10, level: 'ok' };
  for (const granted of [false, true]) {
    const screen = miniapp();
    const { miniapps, start, answer, log } = phone({ screens: [screen], features: ['bot-storage'] });
    await start();
    void miniapps.open(screen);
    await answer(MessageType.BOT_STORAGE_INFO_GET, { botId: 'bot', server: { requested: true, granted: true, usage }, device: { requested: true, granted } });
    assert.equal(miniapps.review.offer !== null, granted, log.warnings.join());
    await miniapps.accept('session');
    assert.deepEqual(log.storage, [granted ? 'session' : undefined]);
    assert.ok(miniapps.shown);
  }
});

test('a miniapp not made for phones never opens; one that says nothing does', async () => {
  const computer = miniapp({ platforms: ['desktop', 'web'] });
  const { miniapps, start, announce } = phone({ screens: [computer] });
  await start();
  await miniapps.open(computer);
  assert.equal(miniapps.review, null);
  announce(miniapp({ id: 'other', instanceId: 'two' }));
  await miniapps.open(miniapps.screens().find(screen => screen.id === 'other'));
  assert.equal(miniapps.review.screen.id, 'other');
});

test('two pages at most run at the same time', async () => {
  const screens = ['a', 'b', 'c'].map(id => miniapp({ id, instanceId: id }));
  const { miniapps, start, openNow, log } = phone({ screens });
  await start();
  await openNow(screens[0]);
  await openNow(screens[1]);
  await miniapps.open(screens[2]);
  assert.equal(miniapps.review, null);
  assert.deepEqual(log.failed, ['limit']);
});

test('leaving the room, a lost connection and a revoked access stop the page and its storage at once', async () => {
  const ways = {
    'leaving the room': ({ state, session }) => { state.room = false; session.bus.emit('participants.updated'); },
    'a new connection': ({ state, session }) => { state.connection = 'c2'; session.events.emit('network.status', 'CONNECTED'); },
    'a revoked access': ({ remove }) => remove(miniapp(), { reason: 'view_revoked' }),
  };
  for (const [name, act] of Object.entries(ways)) {
    const it = phone({ screens: [miniapp()] });
    await it.start();
    const view = await it.openNow(miniapp());
    const posted = [];
    view.page.post = message => posted.push(message);
    it.miniapps.pageConnected(view);
    act(it);
    assert.equal(it.miniapps.shown, null, name);
    assert.equal(it.miniapps.running().length, 0, name);
    assert.equal(it.log.released, 1, name);
    assert.equal(view.page.post, null, name);
    view.page.session.receive({ action: 'press', payload: null, revision: 1 });
    assert.equal(it.pending(MessageType.BOT_SCREEN_ACTION).length, 0, `${name}: the page no longer acts`);
    assert.deepEqual(it.log.ended, [], name);
  }
});

test('leaving asks the miniapp first, and a second press closes it anyway', async () => {
  const screen = miniapp();
  const { miniapps, start, openNow } = phone({ screens: [screen] });
  await start();
  const view = await openNow(screen);
  view.page.post = () => {};
  miniapps.pageConnected(view);
  view.page.session.receive({ type: 'hooks', beforeClose: true, close: false });
  miniapps.putAside();
  const leaving = miniapps.leave(view);
  assert.equal(view.confirming, 'leave');
  assert.equal(miniapps.shown, view, 'the miniapp may ask its own question');
  await miniapps.leave(view);
  await leaving;
  assert.equal(miniapps.running().length, 0);
  assert.equal(miniapps.screens().length, 1, 'it goes on for everyone else');
});

test('ending is for its creator or an administrator, and tells the server which instance', async () => {
  const mine = miniapp();
  const theirs = miniapp({ id: 'theirs', instanceId: 'two', creatorUserId: 'bia' });
  const { miniapps, start, openNow, answer, pending, log } = phone({ screens: [mine, theirs] });
  await start();
  const other = await openNow(theirs);
  await miniapps.end(other);
  assert.deepEqual(log.failed, ['permission']);
  assert.equal(pending(MessageType.BOT_SCREEN_END).length, 0);

  const view = await openNow(mine);
  const ending = miniapps.end(view);
  await settle();
  assert.deepEqual(pending(MessageType.BOT_SCREEN_END)[0].payload, { id: 'game', instanceId: 'one' });
  assert.equal(miniapps.isEnding(mine), true);
  await answer(MessageType.BOT_SCREEN_END, { id: 'game', instanceId: 'one', channelId: 'voice', reason: 'ended', endedByUserId: 'ana' });
  await ending;
  assert.equal(miniapps.viewOf(mine), undefined);
  assert.equal(miniapps.viewOf(theirs), other, 'the other one stays');
  assert.deepEqual(log.ended, [], 'the person who ended it is not told about it');
});

test('someone else ending the miniapp closes it here and says so', async () => {
  const screen = miniapp();
  const { miniapps, start, openNow, remove, log } = phone({ screens: [screen] });
  await start();
  await openNow(screen);
  remove(screen, { endedByUserId: 'bia' });
  assert.equal(miniapps.running().length, 0);
  assert.deepEqual(log.ended, ['Game']);
  assert.equal(log.disappeared, 1);
});

test('an action needs the permission of the channel, and its answer updates only that instance', async () => {
  const screen = miniapp();
  const { miniapps, state, start, openNow, answer, pending, log } = phone({ screens: [screen] });
  await start();
  const view = await openNow(screen);
  view.page.post = () => {};
  miniapps.pageConnected(view);
  state.canAct = false;
  view.page.session.receive({ action: 'press', payload: null, revision: 1 });
  assert.equal(pending(MessageType.BOT_SCREEN_ACTION).length, 0);
  assert.deepEqual(log.failed, ['permission']);
  state.canAct = true;
  view.page.session.receive({ action: 'press', payload: null, revision: 1 });
  await answer(MessageType.BOT_SCREEN_ACTION, miniapp({ revision: 2, state: { n: 2 } }));
  assert.deepEqual(view.screen.state, { n: 2 });
});

test('a browser miniapp is watched without a question, follows the broadcast and ends with it', async () => {
  const screen = browser();
  const { miniapps, start, announce, log } = phone({ screens: [screen] });
  await start();
  await miniapps.open(screen);
  assert.equal(miniapps.review, null);
  const [broadcast] = log.broadcasts;
  const view = miniapps.shown;
  assert.equal(view.page, null);
  assert.deepEqual(broadcast.synced.at(-1), [null, 'sfu'], 'nothing to show until it starts');
  broadcast.events.onStream({ id: 'video' });
  assert.deepEqual(view.stream, { id: 'video' });
  broadcast.events.onStopped(null);
  assert.equal(miniapps.shown, null);
  assert.equal(broadcast.closed, true);
  assert.deepEqual(log.failed, []);
  announce(browser({ revision: 2 }));
  assert.equal(log.broadcasts.length, 1, 'it does not come back by itself');
});
