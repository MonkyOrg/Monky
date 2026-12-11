import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ServerTransports, parseServerHostInput, serverAddressKey } from '../src';

test('an address is the same server however it is typed', () => {
  assert.equal(serverAddressKey({ host: ' WS://[::1] ', port: 3000 }), serverAddressKey({ host: '::1', port: 3000 }));
  assert.deepEqual(parseServerHostInput('https://Example.org'), { host: 'Example.org', secure: true });
  assert.deepEqual(parseServerHostInput('example.org'), { host: 'example.org' });
});

test('where only TLS can leave the device, every other machine is dialled over it', () => {
  const secureOnly = new ServerTransports(() => false);
  assert.equal(secureOnly.toWsUrl({ host: 'example.org', port: 3000 }), 'wss://example.org:3000');
  assert.equal(secureOnly.toWsUrl({ host: 'localhost', port: 3000 }), 'ws://localhost:3000');

  const anything = new ServerTransports(() => true);
  assert.equal(anything.toWsUrl({ host: '::1', port: 3000 }), 'ws://[::1]:3000');
  anything.set({ host: 'Example.org', port: 443 }, true);
  assert.equal(anything.toHttpBase({ host: 'example.org', port: 443 }), 'https://example.org:443');
  assert.equal(anything.toWsUrl({ host: 'example.org', port: 443, secure: false }), 'ws://example.org:443');
});
