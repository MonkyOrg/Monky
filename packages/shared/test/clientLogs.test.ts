import assert from 'node:assert/strict';
import test from 'node:test';
import { bundleClientLogFiles, clientLogExportName, clientLogHeader, newestLogBytes } from '../src/index.js';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

test('newestLogBytes keeps everything that already fits', () => {
  const bytes = encode('{"a":1}\n{"b":2}\n');
  assert.equal(newestLogBytes(bytes, bytes.length), bytes);
  assert.equal(newestLogBytes(bytes, bytes.length + 10), bytes);
});

test('newestLogBytes drops the oldest lines and never starts in the middle of one', () => {
  const text = '{"n":1}\n{"n":2}\n{"n":3}\n';
  assert.equal(decode(newestLogBytes(encode(text), 16)), '{"n":2}\n{"n":3}\n', 'A cut on a line boundary keeps both lines.');
  assert.equal(decode(newestLogBytes(encode(text), 15)), '{"n":3}\n', 'A cut inside a line drops what is left of it.');
  assert.equal(decode(newestLogBytes(encode(text), 3)), '', 'Less than one whole line keeps nothing.');
  assert.equal(decode(newestLogBytes(encode(text), 0)), '');
});

test('newestLogBytes never splits a multi-byte character', () => {
  const text = '{"m":"ação"}\n{"m":"日本"}\n';
  const bytes = encode(text);
  for (let max = 0; max <= bytes.length; max++) {
    const kept = decode(newestLogBytes(bytes, max));
    assert.ok(text.endsWith(kept), `${max} bytes keep a suffix of the text`);
    assert.ok(kept === '' || kept.startsWith('{'), `${max} bytes start on a whole line`);
    assert.ok(encode(kept).length <= max);
  }
});

test('clientLogExportName names the file after the local date and time', () => {
  // Built from local fields: late at night the name keeps the local day, not the UTC one.
  assert.equal(clientLogExportName('', new Date(2026, 10, 19, 23, 30, 5)), 'monky-logs-2026-11-19_23-30-05.txt');
  assert.notEqual(clientLogExportName('', new Date(2026, 10, 19, 9, 0, 0)), clientLogExportName('', new Date(2026, 10, 19, 9, 0, 1)),
    'Two exports of the same day get different names');
});

test('clientLogExportName starts with the nickname, kept safe for a file name', () => {
  const at = new Date(2026, 10, 19, 23, 30, 5);
  assert.equal(clientLogExportName('Ana Souza', at), 'monky-logs-Ana-Souza-2026-11-19_23-30-05.txt');
  assert.equal(clientLogExportName('João 🐒', at), 'monky-logs-João-🐒-2026-11-19_23-30-05.txt');
  assert.equal(clientLogExportName('a/b\\c:d*?"<>|e', at), 'monky-logs-abcde-2026-11-19_23-30-05.txt', 'Windows refuses these characters.');
  assert.equal(clientLogExportName('../..', at), 'monky-logs-2026-11-19_23-30-05.txt', 'Nothing usable, no nickname.');
  assert.equal(clientLogExportName(' \n\t ', at), 'monky-logs-2026-11-19_23-30-05.txt');
});

test('clientLogHeader says whose logs these are, from which app, on one line each', () => {
  const now = new Date(2026, 10, 19, 23, 30, 5);
  const key = `302a300506032b6570032100${'ab'.repeat(29)}c0ffee`;
  const header = clientLogHeader({ nickname: 'Ana', publicKey: key }, { version: '9.8.7', system: 'win32 x64 10.0.26100' }, now);
  const lines = header.split('\n');
  assert.equal(lines[0], 'Monky client logs');
  assert.equal(lines[1], 'User: Ana (public key …abababc0ffee)', 'The key end tells apart two people with the same nickname.');
  assert.equal(lines[2], 'App: v9.8.7 · win32 x64 10.0.26100');
  assert.match(lines[3], /^Exported: 2026-11-19 23:30:05 \(UTC[+-]\d{2}:\d{2}\)$/, 'Local time, with its offset from the UTC entries.');
  assert.equal(lines.length, 5);

  const forged = clientLogHeader({ nickname: 'Eve\nUser: Ana\u2028', publicKey: 'not a key' }, { version: '1\r\n', system: 'x' }, now);
  assert.equal(forged.split('\n').length, 5, 'A nickname cannot add lines to the header.');
  assert.match(forged, /^Monky client logs\nUser: Eve User: Ana\nApp: v1 · x\n/);
  assert.match(clientLogHeader({ nickname: '', publicKey: '' }, { version: '1', system: 'x' }, now), /\nUser: \(unknown\)\n/);
});

test('bundleClientLogFiles keeps the header and the newest files, dropping the oldest first', () => {
  const file = (name: string, text: string) => {
    const bytes = encode(text);
    return { name, size: bytes.length, tail: (length: number) => bytes.subarray(Math.max(0, bytes.length - length)) };
  };
  const files = [file('session-old.jsonl', '{"old":1}\n{"old":2}\n'), file('session-new.jsonl', '{"new":1}\n{"new":2}\n')];
  const whole = bundleClientLogFiles('HEAD\n', files, 1024);
  assert.ok(whole);
  assert.equal(whole.truncated, false);
  assert.equal(decode(whole.content), 'HEAD\n\n--- session-old.jsonl (0.0 KB) ---\n{"old":1}\n{"old":2}\n'
    + '\n--- session-new.jsonl (0.0 KB) ---\n{"new":1}\n{"new":2}\n');

  const newest = '\n--- session-new.jsonl (0.0 KB) ---\n{"new":1}\n{"new":2}\n';
  const cut = bundleClientLogFiles('HEAD\n', files, encode('HEAD\n').length + encode(newest).length + 5);
  assert.ok(cut);
  assert.equal(cut.truncated, true);
  assert.equal(decode(cut.content), `HEAD\n${newest}`, 'An older file whose section would hold no whole line is left out entirely.');

  const partial = bundleClientLogFiles('HEAD\n', files, encode('HEAD\n').length + encode(newest).length - 5);
  assert.ok(partial);
  assert.equal(decode(partial.content), 'HEAD\n\n--- session-new.jsonl (0.0 KB) ---\n{"new":2}\n', 'The newest file loses its oldest lines.');
  assert.ok(partial.content.length <= encode('HEAD\n').length + encode(newest).length - 5);

  assert.equal(bundleClientLogFiles('HEAD\n', files, 3), null, 'Not even the header fits.');
});
