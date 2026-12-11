import { createMMKV } from 'react-native-mmkv';
import { randomId, type KeyValueStorage } from '@monky/client-core';

/**
 * Preferences and saved servers, as the desktop keeps them in its local storage.
 * The identity key never goes here: it lives in the system keystore.
 */
const storage = createMMKV({ id: 'monky' });

export const keyValueStorage: KeyValueStorage = {
  getItem: key => storage.getString(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => { storage.remove(key); },
};

/** A stored JSON value, or `undefined` when it is missing or does not parse. */
export function readJson(key: string): unknown {
  const text = storage.getString(key);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function writeJson(key: string, value: unknown): void {
  storage.set(key, JSON.stringify(value));
}

const DEVICE_ID_KEY = 'monky_device_id';

/**
 * Stable id of this installation, apart from the identity: the same person
 * signed in on two devices is two sessions (#309).
 */
export function deviceId(): string {
  const stored = storage.getString(DEVICE_ID_KEY);
  if (stored) return stored;
  const generated = randomId();
  storage.set(DEVICE_ID_KEY, generated);
  return generated;
}
