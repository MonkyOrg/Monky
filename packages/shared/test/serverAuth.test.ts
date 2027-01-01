import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import {
  OWNER_CLAIM_FEATURE, SERVER_KEY_AUTH_FEATURE, authChallengeSchema, decideServerKey, memberAuthChallenge, serverAuthChallenge, serverIdentityProbe,
  serverPublicKeySchema,
} from '../src/serverAuth';
import { BOT_PROTOCOL_FEATURES, PROTOCOL_FEATURES } from '../src/protocolCompatibility';
import { createServerInviteAppLink, createServerInviteLink, createServerInviteSiteLink, parseServerInviteLink, type ServerInvite } from '../src/serverInvites';
import {
  createServerInviteLink as createBefore821, parseServerInviteLink as parseBefore821, serverInviteSchema as beforeSchema,
} from './fixtures/serverInvitesBefore821';
import {
  parseServerInviteLink as parseBeforeChannelLinks, serverInviteSchema as beforeChannelLinksSchema,
} from './fixtures/serverInvitesBeforeChannelLinks';
import {
  parseServerInviteLink as parseBeforeOwnerLinks, serverInviteSchema as beforeOwnerLinksSchema,
} from './fixtures/serverInvitesBeforeOwnerLinks';
import { authConnectSchema } from '../src/validators';

const key = (digit: string) => `302a300506032b6570032100${digit.repeat(64)}`;
const nonce = 'ab'.repeat(32);
const bound = (serverKey: string) => authChallengeSchema.parse({ nonce, serverKey, serverSignature: 'c'.repeat(128) });
const bare = authChallengeSchema.parse({ nonce });
const nowhere = () => false;

test('a person signs a message naming the server, never the bare nonce or the server\'s own proof', () => {
  const member = memberAuthChallenge(nonce, key('a'));
  assert.equal(member, `monky-auth:v2:${key('a')}:${nonce}`);
  assert.notEqual(member, memberAuthChallenge(nonce, key('b')), 'Another server gets another message');
  assert.notEqual(member, serverAuthChallenge(nonce, key('a')), 'A member signature is never a server proof');
  assert.equal(memberAuthChallenge(nonce.toUpperCase(), key('a').toUpperCase()), member, 'Hex case does not matter');
  assert.throws(() => memberAuthChallenge('ab', key('a')));
  assert.throws(() => memberAuthChallenge(nonce, 'not-a-key'));
  const real = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  assert.equal(serverPublicKeySchema.parse(real), real);
});

test('a challenge carries a bare nonce, or a key with its proof, never half of it', () => {
  assert.equal(authChallengeSchema.safeParse({ nonce, serverKey: key('a') }).success, false);
  assert.equal(authChallengeSchema.safeParse({ nonce, serverSignature: 'c'.repeat(128) }).success, false);
  assert.equal(authChallengeSchema.safeParse({ nonce: 'zz', serverKey: key('a'), serverSignature: 'c'.repeat(128) }).success, false);
  assert.equal(bound(key('A')).nonce, nonce);
});

test('the app binds to the key it pinned, and refuses another key, no key or a key pinned elsewhere (#821)', () => {
  // First contact: pin what the server presents, or keep the bare nonce for a server without a key.
  assert.deepEqual(decideServerKey(bound(key('a')), {}, nowhere), { kind: 'bind', serverKey: key('a') });
  assert.deepEqual(decideServerKey(bare, {}, nowhere), { kind: 'legacy' });
  // Pinned: the same key binds; no downgrade and no other key.
  assert.deepEqual(decideServerKey(bound(key('a')), { pinned: key('a') }, () => true), { kind: 'bind', serverKey: key('a') },
    'Another address of the same saved server shares its pin');
  assert.deepEqual(decideServerKey(bare, { pinned: key('a') }, nowhere), { kind: 'refuse', reason: 'key-missing' });
  assert.deepEqual(decideServerKey(bound(key('b')), { pinned: key('a') }, nowhere), { kind: 'refuse', reason: 'key-changed' });
  // A new address presenting another saved server's key, by sign-in or invitation, is refused.
  assert.deepEqual(decideServerKey(bound(key('a')), {}, () => true), { kind: 'refuse', reason: 'key-of-other-server' });
  assert.deepEqual(decideServerKey(bound(key('a')), { invited: key('a') }, () => true),
    { kind: 'refuse', reason: 'key-of-other-server' });
  // An invitation naming a new key is the only way to replace a pin, and the server must present that key.
  assert.deepEqual(decideServerKey(bound(key('b')), { pinned: key('a'), invited: key('b') }, nowhere),
    { kind: 'bind', serverKey: key('b') });
  assert.deepEqual(decideServerKey(bound(key('a')), { pinned: key('a'), invited: key('b') }, nowhere),
    { kind: 'refuse', reason: 'key-changed' });
  assert.deepEqual(decideServerKey(bare, { invited: key('b') }, nowhere), { kind: 'refuse', reason: 'key-missing' });
  assert.deepEqual(decideServerKey(bound(key('a')), { pinned: key('a'), invited: key('a') }, () => true),
    { kind: 'bind', serverKey: key('a') }, 'An invitation repeating the pin is the pin');
});

test('server-key-auth is offered by people only and needs no protocol bump', () => {
  assert.ok(PROTOCOL_FEATURES.includes(SERVER_KEY_AUTH_FEATURE));
  assert.ok(!(BOT_PROTOCOL_FEATURES as readonly string[]).includes(SERVER_KEY_AUTH_FEATURE));
});

test('an invitation carries the server key compactly and keeps it through a round trip', () => {
  const real = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  const plain = { v: 1 as const, host: '203.0.113.7', port: 3000, name: 'Casa' };
  const invite = { ...plain, serverKey: real };
  const link = createServerInviteLink(invite);
  assert.deepEqual(parseServerInviteLink(link), { ok: true, invite });
  assert.ok(link.length - createServerInviteLink(plain).length <= 64, 'The key adds its 32 raw bytes and a marker');
  assert.deepEqual(parseServerInviteLink(createServerInviteLink({ ...invite, eventId: 'event-1', password: 'abc' })),
    { ok: true, invite: { ...invite, eventId: 'event-1', password: 'abc' } });
  assert.throws(() => createServerInviteLink({ ...plain, serverKey: 'not-a-key' }));
});

test('apps released before #821 open an invitation with a server key, TLS or both, only without them', () => {
  const real = () => generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  const cases: ServerInvite[] = [
    { v: 1, host: 'localhost', port: 3000 },
    { v: 1, host: '203.0.113.7', port: 3000, name: 'Casa' },
    { v: 1, host: 'monky.example.com', port: 43210, name: 'Servidor com nome bem comprido '.repeat(3).trim(), password: 'senha' },
    { v: 1, host: '[2001:db8::1]', port: 3001, password: 'ABCDEF0123', eventId: 'event-1' },
    { v: 1, host: '10.0.0.2', port: 3000, name: 'ç'.repeat(90), password: 'x'.repeat(600) },
  ];
  for (const invite of cases) {
    for (let attempt = 0; attempt < 20; attempt++) {
      // The extension (#829): one marker after the deflate stream for every field the old parsers must skip.
      for (const extension of [{ serverKey: real() }, { tls: true as const }, { serverKey: real(), tls: true as const }]) {
        const extended = { ...invite, ...extension };
        for (const link of [createServerInviteSiteLink(extended), createServerInviteAppLink(extended), createServerInviteSiteLink(extended, 'en')]) {
          assert.deepEqual(parseBefore821(link), { ok: true, invite: beforeSchema.parse(invite) }, link);
          assert.deepEqual(parseServerInviteLink(link), { ok: true, invite: extended });
        }
      }
      // And invitations made by those apps keep opening here, without a key.
      assert.deepEqual(parseServerInviteLink(createBefore821(invite)), { ok: true, invite });
    }
  }
});

test('a channel link keeps opening the server in apps released before it, alongside every other field', () => {
  const real = () => generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  const channelIds = ['c1829235-48ad-4824-840e-d613171d4031', 'general', 'a'.repeat(128)];
  const cases: ServerInvite[] = [
    { v: 1, host: 'localhost', port: 3000 },
    { v: 1, host: '203.0.113.7', port: 3000, name: 'Casa', serverKey: real() },
    { v: 1, host: 'monky.example.com', port: 443, name: 'Proxy', password: 'senha', serverKey: real(), tls: true, eventId: 'event-1' },
    { v: 1, host: '10.0.0.2', port: 3000, name: 'ç'.repeat(90), password: 'x'.repeat(600), tls: true },
  ];
  for (const invite of cases) {
    for (const channelId of channelIds) {
      const linked = { ...invite, channelId };
      for (const link of [createServerInviteSiteLink(linked), createServerInviteAppLink(linked), createServerInviteSiteLink(linked, 'en')]) {
        assert.deepEqual(parseServerInviteLink(link), { ok: true, invite: linked }, link);
        assert.deepEqual(parseBeforeChannelLinks(link), { ok: true, invite: beforeChannelLinksSchema.parse(invite) }, link);
        const { serverKey: _key, tls: _tls, ...before821 } = invite;
        assert.deepEqual(parseBefore821(link), { ok: true, invite: beforeSchema.parse(before821) }, link);
      }
    }
  }
  assert.throws(() => createServerInviteLink({ v: 1, host: 'localhost', port: 3000, channelId: 'a/b' }));
  assert.throws(() => createServerInviteLink({ v: 1, host: 'localhost', port: 3000, channelId: 'a'.repeat(129) }));
});

test('a channel the extension announces must be carried whole', () => {
  const link = createServerInviteAppLink({ v: 1, host: '203.0.113.7', port: 3000, channelId: 'chat' });
  const bytes = Buffer.from(link.slice('monky://#~'.length), 'base64url');
  // fields: length "chat" | flags | fields length | "M" "K" | version: claim a longer id than the bytes carry.
  const forged = Buffer.from(bytes);
  forged[forged.length - 10] = 9;
  assert.deepEqual(parseServerInviteLink(`monky://#~${forged.toString('base64url')}`), { ok: false, reason: 'invalid' });
});

test('the invitation extension refuses a field it announces but does not carry', () => {
  const link = createServerInviteAppLink({ v: 1, host: '203.0.113.7', port: 3000, tls: true });
  const bytes = Buffer.from(link.slice('monky://#~'.length), 'base64url');
  // flags | fields length | "M" "K" | version: announce a server key with no key bytes.
  const forged = Buffer.from(bytes);
  forged[forged.length - 5] |= 2;
  assert.deepEqual(parseServerInviteLink(`monky://#~${forged.toString('base64url')}`), { ok: false, reason: 'invalid' });
  // A bit no reader knows yet is skipped, and the fields it knows still come first.
  const future = Buffer.from(bytes);
  future[future.length - 5] |= 128;
  assert.deepEqual(parseServerInviteLink(`monky://#~${future.toString('base64url')}`),
    { ok: true, invite: { v: 1, host: '203.0.113.7', port: 3000, tls: true } });
});

test('an owner link carries its claim after every other field and still opens the server in apps released before it', () => {
  const real = () => generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  const ownerClaim = '0123456789abcdef0123456789abcdef';
  const cases: ServerInvite[] = [
    { v: 1, host: 'localhost', port: 3000 },
    { v: 1, host: '203.0.113.7', port: 3000, name: 'Casa', password: 'senha', serverKey: real() },
    { v: 1, host: 'monky.example.com', port: 443, name: 'Proxy', serverKey: real(), tls: true, channelId: 'a'.repeat(128), eventId: 'event-1' },
    { v: 1, host: '10.0.0.2', port: 3001, name: 'ç'.repeat(90), password: 'x'.repeat(600), channelId: 'general', tls: true },
  ];
  for (const invite of cases) {
    const claimed = { ...invite, ownerClaim };
    for (const link of [createServerInviteSiteLink(claimed), createServerInviteAppLink(claimed), createServerInviteSiteLink(claimed, 'en')]) {
      assert.deepEqual(parseServerInviteLink(link), { ok: true, invite: claimed }, link);
      // Older apps skip the unknown bit and keep every field they know.
      assert.deepEqual(parseBeforeOwnerLinks(link), { ok: true, invite: beforeOwnerLinksSchema.parse(invite) }, link);
      const { channelId: _channel, ...beforeChannels } = invite;
      assert.deepEqual(parseBeforeChannelLinks(link), { ok: true, invite: beforeChannelLinksSchema.parse(beforeChannels) }, link);
    }
    // And links made before owner links keep opening here.
    assert.deepEqual(parseServerInviteLink(createServerInviteLink(invite)), { ok: true, invite });
  }
  for (const wrong of ['0123456789ABCDEF0123456789ABCDEF', '0123', 'g'.repeat(32), '0'.repeat(34)]) {
    assert.throws(() => createServerInviteLink({ v: 1, host: 'localhost', port: 3000, ownerClaim: wrong }), wrong);
  }
});

test('an owner claim the extension announces must be carried whole', () => {
  const link = createServerInviteAppLink({ v: 1, host: '203.0.113.7', port: 3000, ownerClaim: 'ab'.repeat(16) });
  const bytes = Buffer.from(link.slice('monky://#~'.length), 'base64url');
  // claim (16) | flags | fields length | "M" "K" | version: a field list shorter than the claim it announces.
  const forged = Buffer.concat([bytes.subarray(0, bytes.length - 21), bytes.subarray(bytes.length - 20)]);
  forged[forged.length - 4] = 15;
  assert.deepEqual(parseServerInviteLink(`monky://#~${forged.toString('base64url')}`), { ok: false, reason: 'invalid' });
});

test('an invitation carries the other addresses of the server', () => {
  const invites: ServerInvite[] = [
    { v: 1, name: 'Sala do Lucas', host: '203.0.113.7', port: 3000, password: 'segredo', serverKey: key('a') },
    { v: 1, name: 'Casa', host: 'monky.example', port: 443, tls: true, serverKey: key('b'), channelId: 'c'.repeat(128), ownerClaim: 'ab'.repeat(16) },
    { v: 1, host: '[2001:db8::1]', port: 4100, serverKey: key('c') },
  ];
  for (const invite of invites) {
    for (const direct of [
      { port: invite.port, hosts: ['26.10.20.30'] },
      { port: 3000, hosts: ['26.10.20.30', '100.64.0.9', '192.168.0.10', 'casa.local', '[fd00::1]'] },
      { port: 55559, hosts: Array.from({ length: 8 }, (_, index) => `10.0.0.${index + 1}`) },
    ]) {
      const whole: ServerInvite = { ...invite, direct };
      for (const link of [createServerInviteLink(whole), createServerInviteSiteLink(whole), createServerInviteAppLink(whole)]) {
        assert.deepEqual(parseServerInviteLink(link), { ok: true, invite: whole }, link);
      }
    }
  }
});

test('three more addresses cost about twenty characters', () => {
  const invite: ServerInvite = { v: 1, name: 'Sala do Lucas', host: '203.0.113.7', port: 3000, serverKey: key('a') };
  const alone = createServerInviteLink(invite).length;
  const whole = createServerInviteLink({ ...invite, direct: { port: 3000, hosts: ['26.10.20.30', '100.64.0.9', '192.168.0.10'] } }).length;
  assert.ok(whole - alone <= 24, `${alone} -> ${whole}`);
});

test('other addresses need the server key, and keep within the format', () => {
  const invite = { v: 1 as const, host: '203.0.113.7', port: 3000, serverKey: key('a') };
  const many = Array.from({ length: 9 }, (_, index) => `10.0.0.${index}`);
  for (const [reason, value] of [
    ['no server key', { ...invite, serverKey: undefined, direct: { port: 3000, hosts: ['10.0.0.1'] } }],
    ['no address', { ...invite, direct: { port: 3000, hosts: [] } }],
    ['too many', { ...invite, direct: { port: 3000, hosts: many } }],
    ['repeated', { ...invite, direct: { port: 3000, hosts: ['10.0.0.1', '10.0.0.1'] } }],
    ['too long', { ...invite, direct: { port: 3000, hosts: [`${'a'.repeat(60)}.example`] } }],
    ['bad host', { ...invite, direct: { port: 3000, hosts: ['10.0.0.1/path'] } }],
    ['bad port', { ...invite, direct: { port: 0, hosts: ['10.0.0.1'] } }],
  ] satisfies [string, ServerInvite][]) assert.throws(() => createServerInviteLink(value), reason);

  const link = createServerInviteAppLink({ ...invite, direct: { port: 3000, hosts: ['10.0.0.1'] } });
  const bytes = Buffer.from(link.slice('monky://#~'.length), 'base64url');
  // key (32) | count, 0, address (6) | flags | fields length | "M" "K" | version
  const count = bytes.length - 5 - 6;
  assert.equal(bytes[count], 1);
  for (const [reason, change] of [
    ['a second address that is not there', { [count]: 2 }],
    ['a port that is not there', { [count]: 0x81 }],
    ['no address', { [count]: 0 }],
    ['a name longer than the field', { [count + 1]: 200 }],
  ] satisfies [string, Record<number, number>][]) {
    const forged = Buffer.from(bytes);
    for (const [index, value] of Object.entries(change)) forged[Number(index)] = value;
    assert.deepEqual(parseServerInviteLink(`monky://#~${forged.toString('base64url')}`), { ok: false, reason: 'invalid' }, reason);
  }
});

test('proving who answers at an address is never a sign-in proof', () => {
  const probe = serverIdentityProbe(nonce, key('a'));
  assert.equal(probe, `monky-server-probe:v1:${key('a')}:${nonce}`);
  assert.notEqual(probe, serverAuthChallenge(nonce, key('a')));
  assert.throws(() => serverIdentityProbe(`${nonce}:extra`, key('a')));
});

test('AUTH_CONNECT carries an owner claim only in the invitation format, and owner-claim is offered to people only', () => {
  const connect = { protocolVersion: 41, publicKey: 'ab'.repeat(44), nickname: 'Dono' };
  assert.equal(authConnectSchema.parse({ ...connect, ownerClaim: 'ab'.repeat(16) }).ownerClaim, 'ab'.repeat(16));
  assert.equal(authConnectSchema.parse(connect).ownerClaim, undefined);
  for (const ownerClaim of ['AB'.repeat(16), 'ab'.repeat(15), 'ab'.repeat(17), 7]) {
    assert.equal(authConnectSchema.safeParse({ ...connect, ownerClaim }).success, false, String(ownerClaim));
  }
  assert.ok((PROTOCOL_FEATURES as readonly string[]).includes(OWNER_CLAIM_FEATURE));
  assert.ok(!(BOT_PROTOCOL_FEATURES as readonly string[]).includes(OWNER_CLAIM_FEATURE));
});