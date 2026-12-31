import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { test } from 'node:test';
import { PUBLIC_IP_INTERFACE_NAME, parseServerInviteLink, createServerInviteLink, serverIdentityProbe, type ServerInvite, type ServerInviteInfoPayload, type ServerNetworkInterface } from '@monky/shared';
import {
  INVITE_PROBE_GRACE_MS, INVITE_PROBE_MS, addInviteAddress, draftServerInvite, findInviteAddress, inviteAddresses, inviteAudience,
  inviteTakesSeveralAddresses, parseInviteInfo, serverAddressKey, setInviteAddress,
  type InviteAddress, type InviteAddressSearch, type InviteSource,
} from '../src';

const iface = (address: string, type: ServerNetworkInterface['type'], name: string, secure?: true): ServerNetworkInterface =>
  ({ address, type, name, description: name, family: 'IPv4', ...(secure ? { secure } : {}) });
const HOME = [
  iface('203.0.113.7', 'public', PUBLIC_IP_INTERFACE_NAME), iface('26.10.20.30', 'vpn', 'Radmin VPN'), iface('192.168.0.10', 'lan', 'Wi-Fi'),
  iface('172.28.0.1', 'lan', 'vEthernet (WSL)'), iface('169.254.3.4', 'lan', 'Ethernet 2'), iface('127.0.0.1', 'loopback', 'Loopback'),
];
const info = (networkInterfaces = HOME): ServerInviteInfoPayload => ({ port: 3000, serverName: 'Casa', networkInterfaces, identityProof: true });
const from = (host: string, port = 3000, secure = false, answer: ServerInviteInfoPayload | null = info()): InviteSource =>
  ({ info: answer, connection: { host, port, secure } });
const on = (addresses: readonly InviteAddress[]): string[] => addresses.filter(address => address.included).map(address => address.host);

function identity(): { key: string; privateKey: KeyObject } {
  const pair = generateKeyPairSync('ed25519');
  return { key: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('hex'), privateKey: pair.privateKey };
}
const server = identity();
const draft = (addresses: readonly InviteAddress[], serverPort = 3000): ServerInvite => {
  const result = draftServerInvite({ name: 'Casa', addresses, serverPort, password: 'segredo', serverKey: server.key });
  assert.ok(result.ok);
  const read = parseServerInviteLink(createServerInviteLink(result.invite, 'pt-BR'));
  assert.ok(read.ok);
  assert.deepEqual(read.invite, result.invite);
  return result.invite;
};

test('an invitation starts with internet, VPN and home, and leaves out what nobody else reaches', () => {
  const addresses = inviteAddresses(from('localhost'), true);
  assert.deepEqual(on(addresses), ['203.0.113.7', '26.10.20.30', '192.168.0.10']);
  assert.deepEqual(addresses.map(address => address.kind), ['public', 'vpn', 'lan', 'virtual', 'loopback']);
  assert.deepEqual(inviteAudience(addresses).map(entry => entry.kind), ['home', 'vpn', 'internet']);
  assert.match(inviteAudience(addresses)[1].title, /Radmin VPN/);
  const invite = draft(addresses);
  assert.equal(invite.host, '203.0.113.7');
  assert.deepEqual(invite.direct, { port: 3000, hosts: ['26.10.20.30', '192.168.0.10'] });
});

test('the address in use goes first when it reaches people elsewhere', () => {
  const invite = draft(inviteAddresses(from('26.10.20.30'), true));
  assert.equal(invite.host, '26.10.20.30');
  assert.deepEqual(invite.direct?.hosts, ['203.0.113.7', '192.168.0.10']);
  // The home network only serves who is home, even when this app is on it.
  assert.equal(draft(inviteAddresses(from('192.168.0.10'), true)).host, '203.0.113.7');
});

test('a server reached through the internet does not tell its other addresses', () => {
  const proxied = inviteAddresses(from('chat.example.com', 443, true), true);
  assert.deepEqual(on(proxied), ['chat.example.com']);
  assert.deepEqual(draft(proxied), { v: 1, name: 'Casa', host: 'chat.example.com', port: 443, tls: true, password: 'segredo', serverKey: server.key });
  assert.equal(inviteAudience(proxied)[0].needsOpenPort, false);
  // Behind the proxy the direct addresses use the server's own port.
  const lan = proxied.find(address => address.kind === 'lan');
  assert.ok(lan);
  assert.deepEqual(draft(setInviteAddress(proxied, lan.id, true, true)).direct, { port: 3000, hosts: ['192.168.0.10'] });
  // The VPS's own address, already listed by the server, is not repeated.
  const vps = inviteAddresses(from('203.0.113.7'), true);
  assert.equal(vps.filter(address => address.host === '203.0.113.7').length, 1);
  assert.deepEqual(on(vps), ['203.0.113.7']);
});

test('the automatic certificate makes the public address the main one, over TLS', () => {
  const addresses = inviteAddresses(from('192.168.0.10', 3000, false, info([iface('203.0.113.7', 'public', PUBLIC_IP_INTERFACE_NAME, true), HOME[2]])), true);
  const invite = draft(addresses);
  assert.deepEqual([invite.host, invite.tls, invite.direct?.hosts], ['203.0.113.7', true, ['192.168.0.10']]);
});

test('a server that cannot prove its identity gets a single address', () => {
  const old = parseInviteInfo({ port: 3000, serverName: 'Casa', networkInterfaces: HOME });
  assert.equal(inviteTakesSeveralAddresses(old, server.key), false);
  assert.equal(inviteTakesSeveralAddresses(parseInviteInfo(info()), undefined), false);
  assert.equal(inviteTakesSeveralAddresses(parseInviteInfo(info()), server.key), true);
  const addresses = inviteAddresses(from('localhost', 3000, false, old), false);
  assert.deepEqual(on(addresses), ['203.0.113.7']);
  const vpn = addresses[1];
  assert.deepEqual(on(setInviteAddress(addresses, vpn.id, true, false)), ['26.10.20.30']);
  assert.deepEqual(on(addInviteAddress(addresses, 'casa.example.com', 3000, false) ?? []), ['casa.example.com']);
});

test('without the server answer the address in use is the invitation', () => {
  assert.deepEqual(on(inviteAddresses(from('192.168.0.10', 3000, false, null), false)), ['192.168.0.10']);
  assert.deepEqual(on(inviteAddresses(from('localhost', 3000, false, null), false)), ['localhost']);
});

test('a typed address is only the host, joins the others and goes first', () => {
  const addresses = inviteAddresses(from('localhost'), true);
  for (const typed of ['', 'casa.example.com:8080', 'wss://casa.example.com', 'casa.example.com/x', 'a b', '[::1]:3000']) {
    assert.equal(addInviteAddress(addresses, typed, 3000, true), null, typed);
  }
  const added = addInviteAddress(addresses, ' Casa.Example.com ', 3000, true);
  assert.ok(added);
  assert.equal(draft(added).host, 'casa.example.com');
  assert.equal(added.length, addresses.length + 1);
  const again = addInviteAddress(addresses, '172.28.0.1', 3000, true);
  assert.equal(again?.length, addresses.length);
  assert.ok(on(again ?? []).includes('172.28.0.1'));
  assert.ok(addInviteAddress(addresses, '2001:db8::1', 3000, true));
});

test('an invitation needs an address and takes a limited number of them', () => {
  const none = inviteAddresses(from('localhost'), true).map(address => ({ ...address, included: false }));
  assert.deepEqual(draftServerInvite({ name: 'Casa', addresses: none, serverPort: 3000 }), { ok: false, reason: 'none' });
  const many = info(Array.from({ length: 12 }, (_, index) => iface(`10.0.${index}.2`, 'lan', `Ethernet ${index}`)));
  const addresses = inviteAddresses(from('localhost', 3000, false, many), true);
  assert.equal(on(addresses).length, 9);
  draft(addresses);
  const all = addresses.map(address => ({ ...address, included: true }));
  assert.deepEqual(draftServerInvite({ name: 'Casa', addresses: all, serverPort: 3000, serverKey: server.key }), { ok: false, reason: 'too-many' });
});

const invited = draft(inviteAddresses(from('localhost'), true));

/** A network where each host answers with the given identity after some time; the others never do. */
function network(hosts: Record<string, { as?: { key: string; privateKey: KeyObject }; claims?: string; after?: number }>) {
  const asked: string[] = [];
  const cut = new Set<string>();
  const fetchHost = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    asked.push(url.href);
    assert.doesNotMatch(url.href + JSON.stringify(init), /segredo/);
    const host = hosts[url.hostname];
    await new Promise<void>((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { cut.add(url.hostname); reject(new Error('aborted')); });
      if (host?.after === undefined && host) resolve();
      else if (host) setTimeout(resolve, host.after);
    });
    if (!host?.as) return new Response('nada', { status: 404 });
    const key = host.claims ?? host.as.key;
    const signature = sign(null, Buffer.from(serverIdentityProbe(url.searchParams.get('nonce') ?? '', key)), host.as.privateKey).toString('hex');
    return new Response(JSON.stringify({ serverKey: key, signature }));
  }) as typeof fetch;
  const search = (extra: Partial<InviteAddressSearch> = {}): InviteAddressSearch => ({
    httpBase: target => `${target.secure ? 'https' : 'http'}://${target.host}:${target.port}`,
    canReach: () => true, isKnown: () => false, signal: new AbortController().signal, fetch: fetchHost, ...extra,
  });
  return { asked, cut, search };
}

test('joining uses the address that proves to be the invited server', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const net = network({ '26.10.20.30': { as: identity() }, '203.0.113.7': {}, '192.168.0.10': { as: server } });
  const found = await findInviteAddress(invited, net.search());
  assert.deepEqual(found, { host: '192.168.0.10', port: 3000, secure: false });
  assert.equal(net.asked.length, 3);
});

test('someone else claiming the invited key at a home address is not believed', async () => {
  const net = network({ '26.10.20.30': { as: identity(), claims: server.key }, '203.0.113.7': {}, '192.168.0.10': {} });
  assert.equal((await findInviteAddress(invited, net.search())).host, '203.0.113.7');
});

test('a better address has a moment to answer, and the rest is cut', { timeout: 30_000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const armed = new Set<number | undefined>();
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (run: () => void, ms?: number) => { armed.add(ms); return schedule(run, ms); });
  /** The proof is checked off the main thread, so the clock only moves once the search is waiting on it. */
  const step = async (waiting: number, ms = waiting): Promise<void> => {
    while (!armed.has(waiting)) await new Promise(resolve => setImmediate(resolve));
    armed.clear();
    t.mock.timers.tick(ms);
  };
  const near = network({ '192.168.0.10': { as: server }, '203.0.113.7': { as: server, after: INVITE_PROBE_GRACE_MS - 1 } });
  const soon = findInviteAddress(invited, near.search());
  await step(INVITE_PROBE_GRACE_MS, INVITE_PROBE_GRACE_MS - 1);
  assert.equal((await soon).host, '203.0.113.7');

  const late = network({ '192.168.0.10': { as: server }, '203.0.113.7': { as: server, after: INVITE_PROBE_GRACE_MS + 1 } });
  const waited = findInviteAddress(invited, late.search());
  await step(INVITE_PROBE_GRACE_MS);
  assert.equal((await waited).host, '192.168.0.10');
  assert.ok(late.cut.has('203.0.113.7') && late.cut.has('26.10.20.30'));

  const silent = findInviteAddress(invited, network({}).search());
  await step(INVITE_PROBE_MS);
  assert.equal((await silent).host, '203.0.113.7');
});

test('an address already saved for that server is preferred', async () => {
  const net = network({ '203.0.113.7': { as: server }, '26.10.20.30': { as: server }, '192.168.0.10': { as: server } });
  const saved = serverAddressKey({ host: '26.10.20.30', port: 3000 });
  const found = await findInviteAddress(invited, net.search({ isKnown: (target, key) => key === server.key && serverAddressKey(target) === saved }));
  assert.equal(found.host, '26.10.20.30');
});

test('the web version asks only what it may open, and one address needs no question', async () => {
  const net = network({ '203.0.113.7': { as: server } });
  assert.equal((await findInviteAddress(invited, net.search({ canReach: target => target.secure }))).host, '203.0.113.7');
  const { direct: _direct, ...single } = invited;
  await findInviteAddress(single, net.search());
  assert.deepEqual(net.asked, []);
});

test('closing the screen stops the search', async () => {
  const net = network({});
  const closed = new AbortController();
  const found = findInviteAddress(invited, net.search({ signal: closed.signal }));
  closed.abort();
  assert.equal((await found).host, '203.0.113.7');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(net.cut.size, 3);
});
