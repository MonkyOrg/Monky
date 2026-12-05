import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { sessionManager } from '../src/renderer/core/SessionManager';
import {
  UPDATE_CALL_MAX_AGE_MS, UPDATE_CALL_STORAGE_KEY, forgetCallForUpdate, rememberCallForUpdate, takeCallAfterUpdate,
} from '../src/renderer/core/updateCallNote';
import { voiceStore } from '../src/renderer/stores/voiceStore';
import { setGuestStorage } from '../src/renderer/utils/accountStorage';

function withStorage(t: TestContext): Map<string, string> {
  const values = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() { return values.size; },
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
      clear: () => values.clear(),
      key: (index: number) => [...values.keys()][index] ?? null,
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return values;
}

function inCall(t: TestContext, serverId = 'server-1'): void {
  const session = sessionManager.create('call.test', 4100, 'Self');
  session.serverStore.serverDetails = { id: serverId, name: 'Call', createdAt: 1, maxUsers: 10, channels: [], voiceStates: {}, members: [] };
  const previous = { currentVoiceChannelId: voiceStore.currentVoiceChannelId, voiceSessionKey: voiceStore.voiceSessionKey };
  Object.assign(voiceStore, { currentVoiceChannelId: 'room', voiceSessionKey: session.key });
  t.after(() => {
    Object.assign(voiceStore, previous);
    sessionManager.remove(session.key);
  });
}

test('the call an update interrupts is read back once, for its own server and room', (t) => {
  const storage = withStorage(t);
  inCall(t);
  rememberCallForUpdate(1_000);
  assert.deepEqual(takeCallAfterUpdate(1_000 + UPDATE_CALL_MAX_AGE_MS), {
    host: 'call.test', port: 4100, serverId: 'server-1', channelId: 'room', savedAt: 1_000,
  });
  assert.equal(storage.has(UPDATE_CALL_STORAGE_KEY), false);
  assert.equal(takeCallAfterUpdate(2_000), null, 'a failed return is never retried on the next launch');
});

test('an update without a call, a guest or an update that did not go ahead leave nothing to return to', (t) => {
  const storage = withStorage(t);
  storage.set(UPDATE_CALL_STORAGE_KEY, JSON.stringify({ host: 'old.test', port: 1, serverId: 's', channelId: 'c', savedAt: 1 }));
  rememberCallForUpdate(1);
  assert.equal(storage.has(UPDATE_CALL_STORAGE_KEY), false, 'an older update does not bring back a call that already ended');

  inCall(t);
  setGuestStorage(true);
  t.after(() => setGuestStorage(false));
  rememberCallForUpdate(1);
  setGuestStorage(false);
  assert.equal(storage.has(UPDATE_CALL_STORAGE_KEY), false, 'a guest keeps nothing on this device');

  rememberCallForUpdate(1);
  forgetCallForUpdate();
  assert.equal(takeCallAfterUpdate(1), null);
});

test('a stale, future or unreadable note is dropped without a return', (t) => {
  const storage = withStorage(t);
  const call = { host: 'call.test', port: 4100, serverId: 'server-1', channelId: 'room', savedAt: 10_000 };
  for (const [raw, now] of [
    [JSON.stringify(call), 10_000 + UPDATE_CALL_MAX_AGE_MS + 1],
    [JSON.stringify(call), 9_999],
    ['{bad', 10_000],
    [JSON.stringify({ ...call, port: 70_000 }), 10_000],
    [JSON.stringify({ ...call, serverId: '' }), 10_000],
  ] as const) {
    storage.set(UPDATE_CALL_STORAGE_KEY, raw);
    assert.equal(takeCallAfterUpdate(now), null, raw);
    assert.equal(storage.has(UPDATE_CALL_STORAGE_KEY), false);
  }
});
