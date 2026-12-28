import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'crypto';
import { app, safeStorage } from 'electron';
import fs from 'fs';
import path from 'path';
import {
  SecretEnvelopeError, deriveClientIdFromPublicKey, describeDmExport, memberAuthChallenge, normalizePublicKeyHex, openIdentityExport,
  sealIdentityExport, serverAuthChallenge, serverChallengeBindingSchema,
  nicknameSchema,
  type AppIdentityStatus, type IdentityUnreadableReason, type ServerChallengeBinding, type SignChallengeResult,
} from '@monky/shared';
import { renameFileSync, fileErrorCode, writeFileAtomicSync } from './atomicFile';
import { secretEnvelopeError } from './secretEnvelope';
import { mt } from './i18n';
import { DmKeyring } from '@monky/dm';
import './dm/nodeDmBackend';

const IDENTITY_FILE_NAME = 'identity.json';

interface StoredIdentityRecord {
  version: 1;
  publicKey: string;
  privateKey: string;
  storage: 'safeStorage' | 'plain';
}

export interface AppIdentity {
  guest?: boolean;
  nickname?: string;
  publicKey: string;
  clientId: string;
}

/** An import may carry the profile/servers/settings backup exported alongside it (#472). */
export interface AppIdentityImport extends AppIdentity {
  extras?: string;
  /** Friends (and optionally DM history) exported with the identity (#743). Main-process only. */
  dm?: unknown;
}

/** What an identity file holds, without importing it. */
export interface AppIdentityFileSummary extends AppIdentity {
  current: boolean;
  extras?: string;
  friends: boolean;
  history: boolean;
}

interface LoadedIdentity extends AppIdentity {
  privateKeyDerBase64: string;
}

/**
 * The identity exists but cannot be used now (or there is none yet). It is
 * never answered by generating another identity: that would cost the user
 * their account on every server, their friends and their DM history.
 */
export class IdentityUnavailableError extends Error {
  constructor(readonly reason: IdentityUnreadableReason | 'missing') {
    super(reason === 'missing'
      ? 'Nenhuma identidade neste computador.'
      : `Não foi possível abrir a identidade salva (${reason}).`);
    this.name = 'IdentityUnavailableError';
  }
}

/**
 * `detail` is what goes to the log: an error code or name, never the message
 * of a JSON error, which quotes the file (and with it the private key).
 */
type StoredIdentity =
  | { kind: 'missing' }
  | { kind: 'ready'; identity: LoadedIdentity }
  | { kind: 'unreadable'; reason: IdentityUnreadableReason; detail: string };

/**
 * Read once and kept in memory: signing on every (re)connection must not
 * depend on reading the disk and the system keychain again, where a passing
 * failure used to look like "no identity".
 */
let loaded: LoadedIdentity | null = null;
let guestIdentity: LoadedIdentity | null = null;

function getIdentityFilePath(): string {
  return path.join(app.getPath('userData'), IDENTITY_FILE_NAME);
}

function createIdentityFromPrivateKey(privateKeyDerBase64: string): LoadedIdentity {
  const privateKey = createPrivateKey({
    key: Buffer.from(privateKeyDerBase64, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKey = normalizePublicKeyHex(
    createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('hex')
  );
  return {
    publicKey,
    clientId: deriveClientIdFromPublicKey(publicKey),
    privateKeyDerBase64,
  };
}

/** The stored form of `identity`: the private key goes through the system keychain whenever there is one. */
function encodeIdentity(identity: LoadedIdentity): string {
  const storage = safeStorage.isEncryptionAvailable() ? 'safeStorage' : 'plain';
  const privateKey =
    storage === 'safeStorage'
      ? safeStorage.encryptString(identity.privateKeyDerBase64).toString('base64')
      : identity.privateKeyDerBase64;

  const record: StoredIdentityRecord = {
    version: 1,
    publicKey: identity.publicKey,
    privateKey,
    storage,
  };

  return JSON.stringify(record, null, 2);
}

function persistIdentity(identity: LoadedIdentity): void {
  writeFileAtomicSync(getIdentityFilePath(), encodeIdentity(identity));
}

function isStoredIdentityRecord(value: unknown): value is StoredIdentityRecord {
  return typeof value === 'object' && value !== null
    && 'publicKey' in value && typeof value.publicKey === 'string' && value.publicKey.length > 0
    && 'privateKey' in value && typeof value.privateKey === 'string' && value.privateKey.length > 0
    && 'storage' in value && (value.storage === 'safeStorage' || value.storage === 'plain');
}

/** Reads the file as it is now. Only a file that does not exist counts as "no identity". */
function readStoredIdentity(): StoredIdentity {
  let raw: string;
  try {
    raw = fs.readFileSync(getIdentityFilePath(), 'utf8');
  } catch (error) {
    const code = fileErrorCode(error);
    return code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unreadable', reason: 'io', detail: code ?? 'read failed' };
  }

  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch {
    return { kind: 'unreadable', reason: 'corrupt', detail: 'invalid JSON' };
  }
  if (!isStoredIdentityRecord(record)) return { kind: 'unreadable', reason: 'corrupt', detail: 'missing fields' };

  let privateKeyDerBase64 = record.privateKey;
  if (record.storage === 'safeStorage') {
    try {
      privateKeyDerBase64 = safeStorage.decryptString(Buffer.from(record.privateKey, 'base64'));
    } catch (error) {
      return { kind: 'unreadable', reason: 'locked', detail: error instanceof Error ? error.message : String(error) };
    }
  }

  try {
    const identity = createIdentityFromPrivateKey(privateKeyDerBase64);
    if (identity.publicKey === normalizePublicKeyHex(record.publicKey)) return { kind: 'ready', identity };
  } catch {
    // Falls through: a key that does not parse is as unusable as one that does not match.
  }
  return { kind: 'unreadable', reason: 'corrupt', detail: 'key mismatch' };
}

function loadIdentity(): StoredIdentity {
  if (guestIdentity) return { kind: 'ready', identity: guestIdentity };
  if (loaded) return { kind: 'ready', identity: loaded };
  const stored = readStoredIdentity();
  if (stored.kind === 'ready') loaded = stored.identity;
  else if (stored.kind === 'unreadable') console.error(`[Identity] The stored identity is unreadable (${stored.reason}: ${stored.detail}).`);
  return stored;
}

function readyIdentity(stored: StoredIdentity): LoadedIdentity {
  if (stored.kind === 'ready') return stored.identity;
  throw new IdentityUnavailableError(stored.kind === 'missing' ? 'missing' : stored.reason);
}

function requireIdentity(): LoadedIdentity {
  return readyIdentity(loadIdentity());
}

/** A free `identity.unreadable-<time>.json` next to identity.json, for a copy that must not be lost. */
function asidePath(): string {
  const directory = path.dirname(getIdentityFilePath());
  const stamp = `identity.unreadable-${Date.now()}`;
  let aside = path.join(directory, `${stamp}.json`);
  for (let copy = 1; fs.existsSync(aside); copy += 1) aside = path.join(directory, `${stamp}-${copy}.json`);
  return aside;
}

/**
 * Writes `identity` as the identity of this computer. A file that could not be
 * read is renamed to `identity.unreadable-<time>.json`, never deleted, so it
 * can still be recovered if, say, the keychain opens it again later. Another
 * readable identity is never replaced: switching accounts means signing out.
 */
function storeIdentity(identity: LoadedIdentity, current: StoredIdentity = loadIdentity()): void {
  if (guestIdentity) current = readStoredIdentity();
  if (current.kind === 'ready' && current.identity.publicKey !== identity.publicKey) {
    throw new Error(mt('identity.importOtherAccount'));
  }
  if (current.kind === 'unreadable') renameFileSync(getIdentityFilePath(), asidePath());
  persistIdentity(identity);
  loaded = identity;
  guestIdentity = null;
}

function generateIdentity(): LoadedIdentity {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyHex = normalizePublicKeyHex(publicKey.export({ format: 'der', type: 'spki' }).toString('hex'));
  const privateKeyDerBase64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  return {
    publicKey: publicKeyHex,
    clientId: deriveClientIdFromPublicKey(publicKeyHex),
    privateKeyDerBase64,
  };
}

function createFrom(current: StoredIdentity): LoadedIdentity {
  if (current.kind === 'ready') return current.identity;
  const identity = generateIdentity();
  storeIdentity(identity, current);
  return identity;
}

function publicIdentity(identity: LoadedIdentity): AppIdentity {
  return { publicKey: identity.publicKey, clientId: identity.clientId,
    ...(identity.guest ? { guest: true, nickname: identity.nickname } : {}) };
}
export function createGuestIdentity(nickname: string): AppIdentity {
  const name = nicknameSchema.parse(nickname);
  if (loadIdentity().kind === 'ready') throw new Error('Sign out before entering as a guest.');
  guestIdentity = { ...generateIdentity(), guest: true, nickname: name };
  return publicIdentity(guestIdentity);
}

export function isGuestIdentity(): boolean {
  return guestIdentity !== null;
}

export function getIdentityStatus(): AppIdentityStatus {
  const stored = loadIdentity();
  if (stored.kind === 'unreadable') return { state: 'unreadable', reason: stored.reason };
  return { state: stored.kind };
}

export function hasIdentity(): boolean {
  return getIdentityStatus().state === 'ready';
}

/**
 * Every file that may hold this computer's private key: identity.json, the
 * copies kept aside when it could not be read (or, by older versions, when it
 * was replaced), and the temporary files an interrupted write leaves next to any of them.
 */
function isIdentityFileName(name: string): boolean {
  const target = /^\.(.+)\.[0-9a-f]+\.tmp$/.exec(name)?.[1] ?? name;
  return /^identity(?:\.(?:unreadable|replaced)-\d+(?:-\d+)?)?\.json$/.test(target);
}

/**
 * Logout: removes the stored identity and every copy of its key; the next
 * launch asks for a new or imported one. The copies go first, so a file that
 * cannot be removed leaves the account as it was for another try.
 */
export function deleteIdentity(): void {
  if (guestIdentity) { guestIdentity = null; return; }
  const filePath = getIdentityFilePath();
  const directory = path.dirname(filePath);
  let names: string[] = [];
  try {
    names = fs.readdirSync(directory);
  } catch (error) {
    if (fileErrorCode(error) !== 'ENOENT') throw error;
  }
  for (const name of names) {
    if (name !== IDENTITY_FILE_NAME && isIdentityFileName(name)) fs.rmSync(path.join(directory, name), { force: true });
  }
  fs.rmSync(filePath, { force: true });
  loaded = null;
}

/**
 * The user asked for a new identity: generates one unless a readable identity
 * exists (then that one is kept and returned). An unreadable file is set aside.
 */
export function createIdentity(): AppIdentity {
  return publicIdentity(createFrom(loadIdentity()));
}

/**
 * The current identity. With `createIfMissing`, a computer that has none gets
 * one; an identity that exists but cannot be read throws instead.
 */
export function getIdentity(createIfMissing?: true): AppIdentity;
export function getIdentity(createIfMissing: boolean): AppIdentity | null;
export function getIdentity(createIfMissing = true): AppIdentity | null {
  const stored = loadIdentity();
  if (stored.kind === 'missing') return createIfMissing ? publicIdentity(createFrom(stored)) : null;
  return publicIdentity(readyIdentity(stored));
}

export function getClientId(): string {
  return requireIdentity().clientId;
}

/**
 * Signs a server's sign-in challenge. With a binding (server-key-auth, #821)
 * the server's proof of its key is checked first, and the signature names that
 * key; the renderer decided beforehand, from its pins, that this key is the one
 * expected at this address. Without one, the bare nonce of a server that never
 * presented a key.
 */
export function signChallenge(nonceHex: string, binding?: ServerChallengeBinding): SignChallengeResult {
  if (typeof nonceHex !== 'string' || !/^[a-fA-F0-9]{64}$/.test(nonceHex)) {
    throw new Error('Nonce inválido.');
  }

  const identity = requireIdentity();
  const privateKey = createPrivateKey({
    key: Buffer.from(identity.privateKeyDerBase64, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });

  if (binding === undefined) return { signature: sign(null, Buffer.from(nonceHex, 'hex'), privateKey).toString('hex') };
  const { serverKey, serverSignature } = serverChallengeBindingSchema.parse(binding);
  let proven = false;
  try {
    proven = verify(null, Buffer.from(serverAuthChallenge(nonceHex, serverKey), 'utf8'),
      createPublicKey({ key: Buffer.from(serverKey, 'hex'), format: 'der', type: 'spki' }), Buffer.from(serverSignature, 'hex'));
  } catch {
    proven = false;
  }
  if (!proven) return { refused: 'server-signature' };
  return { signature: sign(null, Buffer.from(memberAuthChallenge(nonceHex, serverKey), 'utf8'), privateKey).toString('hex') };
}

/**
 * Keyring for friends/DMs (#743), derived from the identity seed. Main-process
 * only: the private key never reaches the renderer. Null without an identity.
 */
export function createDmKeyring(): DmKeyring | null {
  const stored = loadIdentity();
  if (stored.kind === 'missing') return null;
  const identity = readyIdentity(stored);
  return new DmKeyring(identity.publicKey, identity.privateKeyDerBase64);
}

/** Seals the identity in the format that `monky create` also reads (#490). */
export async function exportIdentity(password: string, extras?: string, dm?: unknown): Promise<string> {
  if (guestIdentity) throw new Error('Temporary guest identities cannot be exported.');
  const identity = requireIdentity();
  try {
    return await sealIdentityExport({
      publicKey: identity.publicKey,
      privateKeyDerBase64: identity.privateKeyDerBase64,
      // Saved servers and app settings ride along inside the same encrypted
      // envelope (#472). The main process never inspects them: the renderer owns
      // the format and hands over an opaque string.
      extras: extras && extras.length > 0 ? extras : undefined,
      dm: dm ?? undefined,
    }, password);
  } catch (error) {
    throw secretEnvelopeError(error, 'identity');
  }
}

/** Opens an identity file with its password; nothing is written. */
async function openExport(exportedIdentity: string, password: string): Promise<{ identity: LoadedIdentity; extras?: string; dm?: unknown }> {
  try {
    const payload = await openIdentityExport(exportedIdentity, password);
    try {
      return { identity: createIdentityFromPrivateKey(payload.privateKeyDerBase64), extras: payload.extras, dm: payload.dm };
    } catch {
      throw new SecretEnvelopeError('invalid_content');
    }
  } catch (error) {
    throw secretEnvelopeError(error, 'identity');
  }
}

/** What the file holds, so the person sees it before anything is restored. */
export async function inspectIdentityExport(exportedIdentity: string, password: string): Promise<AppIdentityFileSummary> {
  const { identity, extras, dm } = await openExport(exportedIdentity, password);
  const current = loadIdentity();
  return {
    ...publicIdentity(identity),
    current: current.kind === 'ready' && current.identity.publicKey === identity.publicKey,
    ...(extras ? { extras } : {}),
    ...describeDmExport(dm),
  };
}

/**
 * Imports an identity file: on a computer without a usable identity, or to
 * restore the identity already in use. Another account in use (a guest one
 * included) is never replaced: switching accounts means signing out first.
 */
export async function importIdentity(exportedIdentity: string, password: string): Promise<AppIdentityImport> {
  const { identity, extras, dm } = await openExport(exportedIdentity, password);
  const current = loadIdentity();
  if (current.kind === 'ready' && current.identity.publicKey !== identity.publicKey) {
    throw new Error(mt('identity.importOtherAccount'));
  }
  storeIdentity(identity, current);
  return { ...publicIdentity(identity), extras, dm };
}
