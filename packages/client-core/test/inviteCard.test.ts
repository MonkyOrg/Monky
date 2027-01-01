import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ServerInvite } from '@monky/shared';
import { inviteCard, knownInviteServer, sameServerAddress, type ServerAddress } from '../src';

const invite = (extra: Partial<ServerInvite> = {}): ServerInvite => ({ v: 1, host: 'monky.example', port: 3000, channelId: 'c1', ...extra });

test('an invitation shows its address next to a name anyone could have written', () => {
  const card = inviteCard(invite({ name: '  "Banco"  ', tls: true }), false);
  assert.equal(card.name, '"Banco"');
  assert.equal(card.address, 'wss://monky.example:3000');
  assert.equal(card.initial, 'B');
  assert.equal(inviteCard(invite({ name: ' ' }), false).name, 'monky.example');
});

test('a channel link finds the server by its key, and an address with another key is not that server', () => {
  type Saved = ServerAddress & { serverKey?: string };
  const saved: Saved[] = [{ host: '10.0.0.2', port: 3000, serverKey: 'K1' }, { host: 'monky.example', port: 3000, serverKey: 'K2' }, { host: 'old.example', port: 3000 }];
  const servers = {
    sessions: [saved[0]], saved,
    sessionAt: (address: ServerAddress) => [saved[0]].find(item => sameServerAddress(item, address)),
    savedAt: (address: ServerAddress) => saved.find(item => sameServerAddress(item, address)),
    pinnedKey: (address: ServerAddress) => saved.find(item => sameServerAddress(item, address))?.serverKey,
  };
  assert.equal(knownInviteServer(invite({ serverKey: 'K1' }), servers)?.saved, saved[0]);
  assert.equal(knownInviteServer(invite({ serverKey: 'K9' }), servers), null);
  assert.equal(knownInviteServer(invite({ host: 'old.example', serverKey: 'K9' }), servers), null);
  assert.equal(knownInviteServer(invite(), servers)?.saved, saved[1]);
  assert.equal(knownInviteServer(invite({ host: 'other.example' }), servers), null);
});
