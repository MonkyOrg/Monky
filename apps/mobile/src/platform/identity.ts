import * as SecureStore from 'expo-secure-store';
import { fromByteArray, toByteArray } from 'react-native-quick-base64';
import { openIdentityExport, sealIdentityExport, type ServerChallengeBinding, type SignChallengeResult } from '@monky/shared';
import {
  generateEd25519PrivateKey, openEd25519Identity, secretEnvelopeError, signIdentityChallenge, type Ed25519Identity,
} from '@monky/client-core';

/**
 * The identity of this phone: the same Ed25519 key as the desktop and the web
 * version, in the same PKCS#8 format. It is kept in the system keystore
 * (Android Keystore, iOS Keychain), readable after the first unlock so a call
 * in the background can still sign a reconnection, and never leaves the device
 * except in an identity file sealed with a password.
 */
const KEY = 'monky.identity.pkcs8';
const KEYSTORE: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export type IdentityState =
  | { kind: 'missing' }
  | { kind: 'ready'; identity: Ed25519Identity }
  | { kind: 'unreadable' };

let current: Ed25519Identity | null = null;

export async function loadIdentity(): Promise<IdentityState> {
  if (current) return { kind: 'ready', identity: current };
  let stored: string | null;
  try {
    stored = await SecureStore.getItemAsync(KEY, KEYSTORE);
  } catch {
    return { kind: 'unreadable' };
  }
  if (!stored) return { kind: 'missing' };
  try {
    current = await openEd25519Identity(new Uint8Array(toByteArray(stored)));
    return { kind: 'ready', identity: current };
  } catch {
    return { kind: 'unreadable' };
  }
}

async function store(identity: Ed25519Identity): Promise<Ed25519Identity> {
  await SecureStore.setItemAsync(KEY, fromByteArray(identity.privateKeyDer), KEYSTORE);
  current = identity;
  return identity;
}

/** A new identity, unless one is already here: an identity is never replaced by accident. */
export async function createIdentity(): Promise<Ed25519Identity> {
  const state = await loadIdentity();
  if (state.kind === 'ready') return state.identity;
  return store(await openEd25519Identity(await generateEd25519PrivateKey()));
}

/** What an identity file holds, opened with its password: the key and the friends sealed with it. Nothing is written yet. */
export async function openIdentityFile(code: string, password: string): Promise<{ identity: Ed25519Identity; dm: unknown }> {
  let payload;
  try {
    payload = await openIdentityExport(code.trim(), password);
  } catch (error) {
    throw secretEnvelopeError(error, 'identity');
  }
  return { identity: await openEd25519Identity(new Uint8Array(toByteArray(payload.privateKeyDerBase64))), dm: payload.dm };
}

export class OtherIdentityError extends Error {
  constructor() {
    super('Another identity is already on this device.');
    this.name = 'OtherIdentityError';
  }
}

/**
 * Restores an identity file on this phone: where there is none yet, or to
 * restore the same one. Another identity in use is never replaced. `dm` is
 * the friends (and history) the file carried, for the DM store to merge.
 */
export async function importIdentity(code: string, password: string): Promise<{ identity: Ed25519Identity; dm: unknown }> {
  const opened = await openIdentityFile(code, password);
  const state = await loadIdentity();
  if (state.kind === 'ready' && state.identity.publicKey !== opened.identity.publicKey) throw new OtherIdentityError();
  return { identity: await store(opened.identity), dm: opened.dm };
}

/**
 * Seals the identity in the format the desktop, the web version and `monky create` read (#490),
 * with the friends (and history) `dm` holds when the person chose to take them along.
 */
export async function exportIdentity(password: string, dm?: unknown): Promise<string> {
  const state = await loadIdentity();
  if (state.kind !== 'ready') throw new Error('No identity on this device.');
  try {
    return await sealIdentityExport({
      publicKey: state.identity.publicKey,
      privateKeyDerBase64: fromByteArray(state.identity.privateKeyDer),
      ...(dm === undefined ? {} : { dm }),
    }, password);
  } catch (error) {
    throw secretEnvelopeError(error, 'identity');
  }
}

/** Signs a server's sign-in challenge (#821); the private key stays inside this module. */
export async function signChallenge(nonce: string, binding?: ServerChallengeBinding): Promise<SignChallengeResult> {
  const state = await loadIdentity();
  if (state.kind !== 'ready') throw new Error('No identity on this device.');
  return signIdentityChallenge(state.identity, nonce, binding);
}

/** Signing out: the key is erased from this phone. A copy exists only if the person exported one. */
export async function deleteIdentity(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY, KEYSTORE);
  current = null;
}
