import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOT_SCREEN_PERMISSION_POLICY_VERSION, type BotDeviceStorageDocumentState, type BotScreen, type BotScreenAction, type BotScreenDocumentConsent,
} from '@monky/shared';
import { BotScreenList } from '../src/bots/botScreenList';
import { MiniappSession, miniappConsentMatches } from '../src/bots/miniappSession';

const screen = (over: { revision?: number; instanceId?: string; botId?: string; createdAt?: number } = {}): BotScreen => ({
  id: 'game', instanceId: 'one', channelId: 'voice', botId: 'bot', title: 'Game', html: '<b>hi</b>', state: { n: 1 }, revision: 1,
  createdAt: 10, ...over,
});

function open() {
  const posted: object[] = [];
  const actions: BotScreenAction[] = [];
  let closed = 0;
  const session = new MiniappSession(screen(), 'pt-BR', 1, true, {
    post: message => { posted.push(message); },
    onAction: action => { actions.push(action); },
    onStorage: () => {},
    onClosed: () => { closed++; },
  });
  const last = () => posted[posted.length - 1] as Record<string, unknown>;
  return { session, posted, actions, last, closed: () => closed };
}

test('an action is accepted only from a connected view, bound to its instance and within the limit', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { session, actions } = open();
  const press = { action: 'press', payload: { key: 1 }, revision: 1 };
  session.receive(press);
  assert.equal(actions.length, 0, 'nothing before the bridge connects');
  session.connect();
  session.receive({ ...press, instanceId: 'another' });
  session.receive({ ...press, action: '../x' });
  assert.equal(actions.length, 0, 'a message with other fields or a bad name is ignored');
  for (let index = 0; index < 20; index++) session.receive(press);
  assert.equal(actions.length, 6, 'eight a second, the two refused ones included');
  assert.deepEqual([actions[0].id, actions[0].instanceId], ['game', 'one']);
  t.mock.timers.tick(1000);
  session.receive(press);
  assert.equal(actions.length, 7);
  assert.equal(session.disconnect(), true);
  t.mock.timers.tick(1000);
  session.connect();
  session.receive(press);
  assert.equal(actions.length, 7, 'a page the miniapp navigated to never gets the bridge back');
});

test('leaving waits for the miniapp only while it answers, and an agreement waits for the hand-off', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { session, last } = open();
  session.connect();
  assert.equal(await session.requestBeforeClose('leave'), true, 'without a hook there is nothing to ask');
  session.receive({ type: 'hooks', beforeClose: true, close: false });

  const stuck = session.requestBeforeClose('leave');
  t.mock.timers.tick(3000);
  assert.equal(await stuck, true, 'a stuck document cannot hold the person');

  const refused = session.requestBeforeClose('leave');
  session.receive({ type: 'beforeCloseAck', id: last().id });
  t.mock.timers.tick(60_000);
  assert.equal(session.isConfirmingClose, true, 'an acknowledged question may take as long as needed');
  session.receive({ type: 'beforeCloseResult', id: last().id, proceed: false });
  assert.equal(await refused, false);

  const agreed = session.requestBeforeClose('leave');
  const id = last().id;
  session.receive({ type: 'beforeCloseResult', id, proceed: true });
  session.receiveHandOff({ type: 'monky-screen-handoff', id: 'another' });
  assert.equal(session.isConfirmingClose, true);
  session.receiveHandOff({ type: 'monky-screen-handoff', id });
  assert.equal(await agreed, true);
});

test('a closing view keeps its storage, drops actions and ends by itself', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { session, actions, posted, last, closed } = open();
  const state: BotDeviceStorageDocumentState = { status: 'granted', scopeId: 'a', usage: null };
  session.attachStorage({ state: async () => state, request: async () => ({ ok: true, op: 'get', value: { kind: 'bytes', bytes: Uint8Array.of(1, 2) }, usage: { usedBytes: 2, maxBytes: 10, level: 'ok', objectCount: 1, maxObjects: 5 } }) });
  session.connect();
  session.receive({ type: 'hooks', beforeClose: false, close: true });
  assert.equal(session.runsOnClose, true);
  session.close('leave');
  assert.deepEqual(last(), { type: 'close', reason: 'leave' });
  session.receive({ action: 'press', payload: null, revision: 1 });
  assert.equal(actions.length, 0);
  session.receive({ type: 'storage', id: 1, op: 'get', key: 'save' });
  await new Promise<void>(resolve => { setImmediate(resolve); });
  const answer = last() as { type: string; ok: boolean; value: { bytes: unknown } };
  assert.equal(answer.type, 'storage-result');
  assert.ok(answer.value.bytes instanceof ArrayBuffer);
  const count = posted.length;
  t.mock.timers.tick(5000);
  assert.equal(closed(), 1);
  session.dispose();
  session.setVolume(0);
  assert.equal(posted.length, count, 'nothing goes to a discarded document');
});

test('what the person allowed is for one instance only', () => {
  const consent: BotScreenDocumentConsent = {
    policyVersion: BOT_SCREEN_PERMISSION_POLICY_VERSION, serverKey: 'key', botId: 'bot', screenId: 'game', instanceId: 'one',
  };
  assert.equal(miniappConsentMatches(screen(), consent), true);
  assert.equal(miniappConsentMatches(screen({ instanceId: 'two' }), consent), false);
  assert.equal(miniappConsentMatches(screen({ botId: 'other' }), consent), false);
});

test('the list keeps the newest state whatever the order of arrival', () => {
  const list = new BotScreenList();
  list.upsert(screen({ revision: 3 }));
  list.upsert(screen({ revision: 2 }));
  assert.equal(list.get('game')?.revision, 3);
  list.setInvitationDismissed('game', true);
  list.upsert(screen({ instanceId: 'two', createdAt: 20 }));
  assert.equal(list.isInvitationDismissed('game'), false, 'a new instance invites again');
  list.upsert(screen({ instanceId: 'zero', createdAt: 5, revision: 9 }));
  assert.equal(list.get('game')?.instanceId, 'two');
  const asked = list.version;
  list.remove({ id: 'unseen', instanceId: 'x', channelId: 'voice', reason: 'closed' });
  assert.notEqual(list.version, asked, 'an unseen removal still makes a list answer in flight old');
  list.remove({ id: 'game', instanceId: 'one', channelId: 'voice', reason: 'closed' });
  assert.ok(list.get('game'), 'the removal of an older instance leaves the current one');
});
