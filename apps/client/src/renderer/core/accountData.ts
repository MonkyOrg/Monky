import { clientLog } from './ClientLogService';
import { connectionStore } from '../stores/connectionStore';
import { settingsStore } from '../stores/settingsStore';
import { RECENT_EMOJIS_KEY } from '../emoji/recentEmojis';
import { COMMAND_USAGE_STORAGE_KEY } from '../utils/commandCatalog';
import { UPDATE_CALL_STORAGE_KEY } from './updateCallNote';

/** Personal activity kept outside the stores: recent emojis, command usage, per-server UI state, the call an update interrupted. */
const ACCOUNT_STORAGE_KEYS = [RECENT_EMOJIS_KEY, COMMAND_USAGE_STORAGE_KEY, UPDATE_CALL_STORAGE_KEY];
const ACCOUNT_STORAGE_PREFIXES = ['monky.categories.collapsed.', '["monky-hidden-activity"'];

function clearAccountStorage(): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key && (ACCOUNT_STORAGE_KEYS.includes(key) || ACCOUNT_STORAGE_PREFIXES.some(prefix => key.startsWith(prefix)))) {
        keys.push(key);
      }
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch (error: unknown) {
    clientLog.warn('IDENTITY', 'Could not clear local account activity', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Forgets everything this device saved for an identity: servers and their
 * passwords, profile, favorites of servers, status and recent activity.
 * Device preferences (audio, language, shortcuts) stay. Never called for a
 * guest, whose account data only ever lived in memory.
 */
export function forgetAccountData(): void {
  connectionStore.clearAccountData();
  settingsStore.clearAccountData();
  clearAccountStorage();
}
