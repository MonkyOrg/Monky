import { Directory, Paths } from 'expo-file-system';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  BOT_STORAGE_LIMITS, BotDeviceStorageEngine, BotDeviceStorageError, BotScreenStorageRateLimit, answerBotScreenStorageRequest,
  bindBotScreenStorage, botScreenStorageState,
  type BotDeviceStorageBackend, type BotDeviceStorageGrant, type BotDeviceStorageScope, type BotScreenStorageBinding,
} from '@monky/shared';
import { randomId, type MiniappStorageAccess } from '@monky/client-core';
import { MobileDmFileStore } from '../../platform/dmFiles';
import { mobileLog } from '../../platform/log';

/**
 * Bot storage "on this phone": the same rules as the desktop, over files of the app. Miniapps never see them:
 * they only reach them through their session, by what the person allowed when opening each one.
 *
 * `bot-storage/<scope>/index.json` and `bot-storage/<scope>/<object>.bin`, each replaced in one move.
 */
const INDEX = 'index.json';
const root = () => new Directory(Paths.document, 'bot-storage');
const scopeDirectory = (scopeId: string) => new Directory(root(), scopeId);
const files = (scopeId: string) => new MobileDmFileStore(scopeDirectory(scopeId));

const backend: BotDeviceStorageBackend = {
  scopeId: identity => Array.from(sha256(new TextEncoder().encode(identity)), byte => byte.toString(16).padStart(2, '0')).join(''),
  randomId,
  initialize: () => Promise.resolve(),
  async scopes() {
    return root().exists ? root().list().map(entry => entry.name) : [];
  },
  async hasScope(scopeId) {
    return scopeDirectory(scopeId).exists;
  },
  async readIndex(scopeId) {
    if (!scopeDirectory(scopeId).exists) return null;
    const bytes = files(scopeId).read(INDEX);
    if (bytes) return JSON.parse(new TextDecoder().decode(bytes));
    // The index is written last: without one, the first save stopped midway and nothing here was ever stored.
    scopeDirectory(scopeId).delete();
    return null;
  },
  async writeIndex(scopeId, index) {
    files(scopeId).write(INDEX, new TextEncoder().encode(JSON.stringify(index)));
  },
  async removeUnreferenced(scopeId, referenced) {
    const store = files(scopeId);
    for (const name of store.list('')) if (name !== INDEX && !referenced.has(name)) store.remove(name);
  },
  async writeObject(scopeId, file, bytes) {
    files(scopeId).write(file, bytes);
  },
  async readObject(scopeId, file) {
    const store = files(scopeId);
    const size = store.size(file);
    const bytes = size !== null && size <= BOT_STORAGE_LIMITS.objectBytes ? store.read(file) : null;
    if (!bytes) throw new BotDeviceStorageError('failed');
    return bytes;
  },
  async removeObject(scopeId, file) {
    try {
      files(scopeId).remove(file);
    } catch (error) {
      mobileLog.warn('STORE', 'Could not remove a stored file that is no longer used', { error: String(error) });
    }
  },
  async removeScope(scopeId) {
    if (scopeDirectory(scopeId).exists) scopeDirectory(scopeId).delete();
  },
};

const listeners = new Set<(scopeId: string) => void>();
let engine: BotDeviceStorageEngine | null = null;

/** What the bots' settings read and change. */
export function botStorage(): BotDeviceStorageEngine {
  engine ??= new BotDeviceStorageEngine(backend, scopeId => {
    for (const listener of [...listeners]) listener(scopeId);
  });
  return engine;
}

export function onBotStorageChanged(listener: (scopeId: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** One open miniapp's way into the storage, for as long as it is open and by the choice made when opening it. */
export async function openMiniappStorage(
  choice: { scope: BotDeviceStorageScope; grant: BotDeviceStorageGrant } | undefined,
): Promise<MiniappStorageAccess & { release: () => void }> {
  const owner = botStorage();
  let binding: BotScreenStorageBinding | null = choice ? await bindBotScreenStorage(owner, choice) : null;
  const rate = new BotScreenStorageRateLimit();
  return {
    state: () => botScreenStorageState(owner, binding),
    request: request => answerBotScreenStorageRequest(owner, binding, request, () => rate.allow('miniapp')),
    release: () => { binding = null; rate.clear(); },
  };
}

/** Signing out removes what every bot kept on this phone, after the operations in progress end. */
export async function wipeBotStorage(): Promise<void> {
  const current = engine;
  engine = null;
  await current?.dispose();
  if (root().exists) root().delete();
}
