import {
  deriveClientIdFromPublicKey, memberAuthChallenge, normalizePublicKeyHex, serverAuthChallenge, serverChallengeBindingSchema, serverIdentityProbe,
  type ServerChallengeBinding, type ServerIdentityProof, type SignChallengeResult,
} from '@monky/shared';

/**
 * The Ed25519 identity of the apps that hold the key themselves — the web
 * version and the phone — through WebCrypto (the phone's comes from a native
 * module). The desktop keeps its key in the main process, with Node's crypto,
 * in the same formats: PKCS#8 for the private key, SPKI hex for the public one.
 */
export interface Ed25519Identity {
  publicKey: string;
  clientId: string;
  /** PKCS#8 DER, the format identity files carry. */
  privateKeyDer: Uint8Array<ArrayBuffer>;
  /** Non-extractable key that signs the server's challenges. */
  signingKey: CryptoKey;
}

const ED25519 = { name: 'Ed25519' } as const;

export function bytesToHex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new Error('Invalid hex.');
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

function subtle(): SubtleCrypto {
  const crypto: Crypto | undefined = globalThis.crypto;
  if (!crypto?.subtle) throw new Error('WebCrypto is not available.');
  return crypto.subtle;
}

/** Opens a PKCS#8 Ed25519 key and the public key it belongs to (SPKI DER, hex, as the desktop writes it). */
export async function openEd25519Identity(privateKeyDer: Uint8Array<ArrayBuffer>): Promise<Ed25519Identity> {
  const extractable = await subtle().importKey('pkcs8', privateKeyDer, ED25519, true, ['sign']);
  const jwk = await subtle().exportKey('jwk', extractable);
  if (!jwk.x) throw new Error('Ed25519 key without public part');
  const publicJwk: JsonWebKey = { kty: jwk.kty, crv: jwk.crv, x: jwk.x };
  const publicKey = await subtle().importKey('jwk', publicJwk, ED25519, true, ['verify']);
  const publicKeyHex = normalizePublicKeyHex(bytesToHex(await subtle().exportKey('spki', publicKey)));
  return {
    publicKey: publicKeyHex,
    clientId: deriveClientIdFromPublicKey(publicKeyHex),
    signingKey: await subtle().importKey('pkcs8', privateKeyDer, ED25519, false, ['sign']),
    privateKeyDer,
  };
}

/** A new key pair; only the private key is returned, in PKCS#8, since the public key derives from it. */
export async function generateEd25519PrivateKey(): Promise<Uint8Array<ArrayBuffer>> {
  const pair = await subtle().generateKey(ED25519, true, ['sign', 'verify']) as CryptoKeyPair;
  return new Uint8Array(await subtle().exportKey('pkcs8', pair.privateKey));
}

async function verifyServerSignature(serverKey: string, signature: string, message: string): Promise<boolean> {
  try {
    const key = await subtle().importKey('spki', hexToBytes(serverKey), ED25519, false, ['verify']);
    return await subtle().verify(ED25519, key, hexToBytes(signature), new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

/** Whether an answer of `/identity` comes from the server that holds `serverKey`. */
export async function provesServerIdentity(proof: ServerIdentityProof, nonceHex: string, serverKey: string): Promise<boolean> {
  return proof.serverKey === serverKey
    && await verifyServerSignature(serverKey, proof.signature, serverIdentityProbe(nonceHex, serverKey));
}

/**
 * Signs a server's sign-in challenge. Bound to a server key (#821), the
 * server's own proof is checked first and the signature only covers that
 * server, so it cannot be replayed to another one.
 */
export async function signIdentityChallenge(
  identity: Pick<Ed25519Identity, 'signingKey'>, nonceHex: string, binding?: ServerChallengeBinding,
): Promise<SignChallengeResult> {
  if (typeof nonceHex !== 'string' || !/^[a-fA-F0-9]{64}$/.test(nonceHex)) throw new Error('Invalid nonce.');
  if (binding === undefined) {
    return { signature: bytesToHex(await subtle().sign(ED25519, identity.signingKey, hexToBytes(nonceHex))) };
  }
  const { serverKey, serverSignature } = serverChallengeBindingSchema.parse(binding);
  if (!await verifyServerSignature(serverKey, serverSignature, serverAuthChallenge(nonceHex, serverKey))) return { refused: 'server-signature' };
  const challenge = new TextEncoder().encode(memberAuthChallenge(nonceHex, serverKey));
  return { signature: bytesToHex(await subtle().sign(ED25519, identity.signingKey, challenge)) };
}
