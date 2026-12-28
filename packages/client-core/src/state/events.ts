import type { ServerDetails, UserSummary } from '@monky/shared';

/** Small values kept on the device, per account (category folding, command usage). */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** A storage that keeps values only while the app runs. */
export function memoryStorage(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
  };
}

export interface ServerStoreEvents {
  'server.updated': void;
  'server.meta_updated': ServerDetails;
  'server.members_updated': UserSummary[];
  'server.roles_updated': void;
  'server.commands_updated': void;
  'server.voice_restrictions_updated': void;
  'user.updated': UserSummary;
  'channel.selected': string;
}

export interface ParticipantEvents {
  'participants.updated': void;
  'participants.speaking_changed': { sessionId: string; speaking: boolean };
}
