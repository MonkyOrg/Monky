import { clientLog } from './ClientLogService';
import { sessionManager } from './SessionManager';
import { voiceStore } from '../stores/voiceStore';
import { accountStorage } from '../utils/accountStorage';

export const UPDATE_CALL_STORAGE_KEY = 'monky_update_call';
/** On macOS the person reopens the app by hand after dragging the new version in. */
export const UPDATE_CALL_MAX_AGE_MS = 15 * 60_000;

/** The call an update interrupted: which room of which server to return to. */
export interface UpdateCall {
  host: string;
  port: number;
  /** Another server answering at the same address is not the call's server. */
  serverId: string;
  channelId: string;
  savedAt: number;
}

function isUpdateCall(value: unknown): value is UpdateCall {
  if (!value || typeof value !== 'object') return false;
  const call = value as Record<string, unknown>;
  return typeof call.host === 'string' && !!call.host
    && typeof call.port === 'number' && Number.isInteger(call.port) && call.port > 0 && call.port <= 65535
    && typeof call.serverId === 'string' && !!call.serverId
    && typeof call.channelId === 'string' && !!call.channelId
    && typeof call.savedAt === 'number' && Number.isFinite(call.savedAt);
}

/**
 * Notes the call in progress right before the app closes to install an
 * update, so the next launch can return to it. Without a call, whatever an
 * earlier update left is cleared. A guest's note lives in memory only.
 */
export function rememberCallForUpdate(now = Date.now()): void {
  try {
    const sessionKey = voiceStore.voiceSessionKey;
    const channelId = voiceStore.currentVoiceChannelId;
    const session = sessionKey ? sessionManager.get(sessionKey) : undefined;
    const serverId = session?.serverStore.serverDetails?.id;
    if (!session || !channelId || !serverId) {
      accountStorage.removeItem(UPDATE_CALL_STORAGE_KEY);
      return;
    }
    const call: UpdateCall = { host: session.host, port: session.port, serverId, channelId, savedAt: now };
    accountStorage.setItem(UPDATE_CALL_STORAGE_KEY, JSON.stringify(call));
  } catch (error: unknown) {
    clientLog.warn('APP', 'Could not remember the call before updating', { error: String(error) });
  }
}

/** The update did not go ahead: there is no restart to return from. */
export function forgetCallForUpdate(): void {
  try {
    accountStorage.removeItem(UPDATE_CALL_STORAGE_KEY);
  } catch {
    // Nothing was saved, or it expires on its own.
  }
}

/**
 * Reads the call an update interrupted, once: it is removed even when stale or
 * unreadable, so a failed return is never retried on every launch.
 */
export function takeCallAfterUpdate(now = Date.now()): UpdateCall | null {
  let raw: string | null;
  try {
    raw = accountStorage.getItem(UPDATE_CALL_STORAGE_KEY);
    if (raw === null) return null;
    accountStorage.removeItem(UPDATE_CALL_STORAGE_KEY);
  } catch {
    return null;
  }
  let call: unknown;
  try {
    call = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isUpdateCall(call)) return null;
  const age = now - call.savedAt;
  return age >= 0 && age <= UPDATE_CALL_MAX_AGE_MS ? call : null;
}
