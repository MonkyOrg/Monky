import assert from 'node:assert/strict';
import { createPublicKey, createPrivateKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { test } from 'node:test';
import { deriveClientIdFromPublicKey, memberAuthChallenge, serverAuthChallenge } from '@monky/shared';
import { generateEd25519PrivateKey, hexToBytes, openEd25519Identity, signIdentityChallenge } from '../src';

const NONCE = 'ab'.repeat(32);

test('a key made here opens to the same public key and client id the desktop derives', async () => {
  const privateKeyDer = await generateEd25519PrivateKey();
  const identity = await openEd25519Identity(privateKeyDer);
  const desktopPublicKey = createPublicKey(createPrivateKey({ key: Buffer.from(privateKeyDer), format: 'der', type: 'pkcs8' }))
    .export({ format: 'der', type: 'spki' }).toString('hex');
  assert.equal(identity.publicKey, desktopPublicKey);
  assert.equal(identity.clientId, deriveClientIdFromPublicKey(desktopPublicKey));
});

test('challenges are signed for the server that proved its key, and refused for one that did not', async () => {
  const identity = await openEd25519Identity(await generateEd25519PrivateKey());
  const server = generateKeyPairSync('ed25519');
  const serverKey = server.publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  const serverSignature = sign(null, Buffer.from(serverAuthChallenge(NONCE, serverKey)), server.privateKey).toString('hex');

  const bound = await signIdentityChallenge(identity, NONCE, { serverKey, serverSignature });
  assert.ok('signature' in bound);
  const member = createPublicKey({ key: Buffer.from(hexToBytes(identity.publicKey)), format: 'der', type: 'spki' });
  assert.ok(verify(null, Buffer.from(memberAuthChallenge(NONCE, serverKey)), member, Buffer.from(hexToBytes(bound.signature))));

  const forged = await signIdentityChallenge(identity, NONCE, { serverKey, serverSignature: '00'.repeat(64) });
  assert.deepEqual(forged, { refused: 'server-signature' });
});
