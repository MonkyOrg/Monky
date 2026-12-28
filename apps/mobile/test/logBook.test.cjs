// The phone's logs: kept per session, within their budget, and exported in the desktop's layout.
const assert = require('node:assert/strict');
const test = require('node:test');
const { LogBook } = require('../src/platform/logBook.ts');

/** The phone's log folder, in memory. */
function memoryFolder() {
  const files = new Map();
  return {
    files,
    list: () => [...files].map(([name, text]) => ({ name, size: Buffer.byteLength(text) })),
    append: (name, text) => files.set(name, (files.get(name) ?? '') + text),
    tail: (name, length) => {
      const bytes = Buffer.from(files.get(name) ?? '');
      return new Uint8Array(bytes.subarray(Math.max(0, bytes.length - length)));
    },
    remove: name => files.delete(name),
  };
}

function book({ maxBytes = 1024 * 1024, maxFileBytes = 1024 * 1024, enabled = true } = {}) {
  const folder = memoryFolder();
  let clock = Date.UTC(2026, 11, 18, 14, 0, 0);
  const logs = new LogBook({ folder, now: () => new Date(clock), maxBytes, maxFileBytes, enabled });
  return { folder, logs, tick: ms => { clock += ms; } };
}

const owner = { nickname: 'Littleze', publicKey: '' };
const source = { version: '43.3.7-beta', system: 'android 14 (API 34) · Xiaomi 2201117TY' };

test('entries wait in memory until flushed, then land as JSON lines of the session file', () => {
  const { folder, logs } = book();
  logs.record('WARN', 'VIDEO', 'Screen watch failed', { error: new Error('no H.264 Main') });
  assert.equal(folder.files.size, 0, 'Logging never writes on the caller\'s turn.');
  logs.flush();
  const [[name, text]] = [...folder.files];
  assert.match(name, /^session-2026-12-18T14-00-00-000Z\.jsonl$/);
  const entry = JSON.parse(text);
  assert.equal(entry.level, 'WARN');
  assert.equal(entry.category, 'VIDEO');
  assert.equal(entry.data.error.message, 'no H.264 Main', 'An error keeps its message, which JSON would drop.');
});

test('disabled logs keep nothing, and turning them off drops what waited', () => {
  const { folder, logs } = book({ enabled: false });
  logs.record('INFO', 'APP', 'ignored');
  logs.flush();
  assert.equal(folder.files.size, 0);
  logs.setEnabled(true);
  logs.record('INFO', 'APP', 'waiting');
  logs.setEnabled(false);
  logs.flush();
  assert.equal(folder.files.size, 0);
});

test('a long session moves to a new file, and the oldest files go once the budget is passed', () => {
  const { folder, logs, tick } = book({ maxBytes: 600, maxFileBytes: 250 });
  for (let index = 0; index < 12; index++) {
    logs.record('INFO', 'APP', `entry ${index} ${'x'.repeat(60)}`);
    logs.flush();
    tick(1000);
  }
  const names = [...folder.files.keys()].sort();
  assert.ok(names.length > 1, 'The session went on in more files.');
  assert.ok(logs.usedBytes() <= 600, 'The files stay within their budget.');
  const newest = folder.files.get(names.at(-1));
  assert.match(newest, /entry 11 /, 'The newest entries are the ones kept.');
  assert.ok(![...folder.files.values()].join('').includes('entry 0 '), 'The oldest were removed.');
});

test('the export is the desktop\'s layout, cut to the size the server takes, newest kept', () => {
  const { logs } = book();
  for (let index = 0; index < 50; index++) logs.record('INFO', 'SFU', `entry ${index}`);
  const whole = logs.bundle(1024 * 1024, owner, source);
  assert.equal(whole.success, true);
  assert.equal(whole.truncated, false);
  assert.match(whole.fileName, /^monky-logs-Littleze-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.txt$/);
  assert.match(whole.content, /^Monky client logs\nUser: Littleze\nApp: v43\.3\.7-beta · android 14 \(API 34\) · Xiaomi 2201117TY\n/);
  assert.match(whole.content, /\n--- session-.+\.jsonl \(\d+\.\d KB\) ---\n\{/);

  const cut = logs.bundle(800, owner, source);
  assert.equal(cut.success, true);
  assert.equal(cut.truncated, true);
  assert.ok(Buffer.byteLength(cut.content) <= 800);
  assert.match(cut.content, /"entry 49"/);
  assert.doesNotMatch(cut.content, /"entry 0"/);
});

test('with nothing written there is nothing to export, and clearing keeps the current session', () => {
  const { folder, logs, tick } = book({ maxFileBytes: 100 });
  assert.deepEqual(logs.bundle(1024, owner, source), { success: false, error: 'no-logs' });
  logs.record('INFO', 'APP', `first ${'x'.repeat(100)}`);
  logs.flush();
  tick(1000);
  logs.record('INFO', 'APP', 'second');
  logs.flush();
  assert.equal(folder.files.size, 2);
  logs.clearOld();
  assert.deepEqual([...folder.files.values()].map(text => JSON.parse(text).message), ['second']);
});
