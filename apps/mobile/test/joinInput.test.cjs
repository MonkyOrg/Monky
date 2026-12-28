// What the phone accepts in "Address or invitation": the desktop's invitation links and server addresses.
const assert = require('node:assert/strict');
const test = require('node:test');
const { createServerInviteAppLink, createServerInviteLink } = require('@monky/shared');
const { parseJoinInput } = require('../src/app/joinInput.ts');

test('an invitation, as a web link or an app link, opens with its server, name and password', () => {
  const invite = { v: 1, host: '203.0.113.7', port: 4000, name: 'Monky', password: 'segredo' };
  for (const link of [createServerInviteLink(invite), createServerInviteLink(invite, 'en'), createServerInviteAppLink(invite)]) {
    assert.deepEqual(parseJoinInput(`  ${link}  `), {
      kind: 'invite', address: { host: '203.0.113.7', port: 4000 }, name: 'Monky', password: 'segredo', serverKey: undefined,
    });
  }
});

test('an invitation marked for TLS is dialled over TLS', () => {
  const link = createServerInviteAppLink({ v: 1, host: 'monky.example.com', port: 443, tls: true });
  const target = parseJoinInput(link);
  assert.equal(target.kind, 'invite');
  assert.deepEqual(target.address, { host: 'monky.example.com', port: 443, secure: true });
});

test('a damaged invitation is reported as an invitation, not as an address', () => {
  assert.deepEqual(parseJoinInput('monky://#~broken'), { kind: 'invalid', reason: 'invite' });
  assert.deepEqual(parseJoinInput('https://monkyorg.github.io/Monky/convite/#'), { kind: 'invalid', reason: 'invite' });
});

test('an address takes the default port, or 443 when it asks for TLS', () => {
  assert.deepEqual(parseJoinInput('192.168.0.10'), { kind: 'address', address: { host: '192.168.0.10', port: 3000 } });
  assert.deepEqual(parseJoinInput('Monky.Example.com:4100'), { kind: 'address', address: { host: 'monky.example.com', port: 4100 } });
  assert.deepEqual(parseJoinInput('wss://monky.example.com'), { kind: 'address', address: { host: 'monky.example.com', port: 443, secure: true } });
  assert.deepEqual(parseJoinInput('[2001:db8::1]:5000'), { kind: 'address', address: { host: '2001:db8::1', port: 5000 } });
});

test('a port out of range or a host with a path is refused', () => {
  for (const value of ['', 'host:0', 'host:70000', 'host/path', 'two words']) {
    assert.deepEqual(parseJoinInput(value), { kind: 'invalid', reason: 'address' }, value);
  }
});
