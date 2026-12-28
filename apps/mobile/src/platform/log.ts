import Constants from 'expo-constants';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { AppState, Platform } from 'react-native';
import type { CoreLogger } from '@monky/client-core';
import type { ClientLogBundle, ClientLogCategory, ClientLogOwner, ClientLogSource, LogLevel } from '@monky/shared';
import { LogBook, type LogFolder } from './logBook';
import { keyValueStorage } from './storage';

const ENABLED_KEY = 'monky_logs_enabled';
/** The phone keeps less than the desktop's 50 MB: enough for days of calls. */
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Entries are written in batches: at most this long after the first one waits, or at once past FLUSH_BYTES. */
const FLUSH_DELAY_MS = 2000;
const FLUSH_BYTES = 256 * 1024;

const directory = new Directory(Paths.document, 'client-logs');

const folder: LogFolder = {
  list: () => (directory.exists ? directory.list() : [])
    .flatMap(entry => entry instanceof File ? [{ name: entry.name, size: entry.size ?? 0 }] : []),
  append: (name, text) => {
    if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
    const file = new File(directory, name);
    if (!file.exists) file.create();
    file.writeSync(text, { append: true });
  },
  tail: (name, length) => {
    const handle = new File(directory, name).open(FileMode.ReadOnly);
    try {
      const size = handle.size ?? 0;
      const start = Math.max(0, size - length);
      handle.offset = start;
      return handle.readBytesSync(size - start);
    } finally {
      handle.close();
    }
  },
  remove: name => new File(directory, name).delete(),
};

const book = new LogBook({
  folder, now: () => new Date(), maxBytes: MAX_BYTES, maxFileBytes: MAX_FILE_BYTES,
  enabled: keyValueStorage.getItem(ENABLED_KEY) !== 'false',
});

let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  try {
    book.flush();
  } catch (error) {
    // A full or unwritable disk must never break what was being logged.
    console.warn('[APP] The logs could not be written', error);
  }
}

function record(level: LogLevel, category: ClientLogCategory, message: string, data?: Record<string, unknown>): void {
  book.record(level, category, message, data);
  if (book.waitingBytes >= FLUSH_BYTES) flush();
  else if (!flushTimer && book.waitingBytes > 0) flushTimer = setTimeout(flush, FLUSH_DELAY_MS);
}

/** The app's log: kept on the phone to be sent from Settings, and in the console the system keeps (logcat, the Xcode console). */
export const mobileLog: CoreLogger = {
  info: (category, message, data) => {
    console.log(`[${category}] ${message}`, data ?? '');
    record('INFO', category, message, data);
  },
  warn: (category, message, data) => {
    console.warn(`[${category}] ${message}`, data ?? '');
    record('WARN', category, message, data);
  },
  error: (category, message, data) => {
    console.error(`[${category}] ${message}`, data ?? '');
    record('ERROR', category, message, data);
  },
};

/** The app and the phone it runs on, as the header of an exported log names them. */
export function logSource(): ClientLogSource {
  const version = Constants.expoConfig?.version ?? '';
  if (Platform.OS !== 'android') return { version, system: `${Platform.OS} ${String(Platform.Version)}` };
  const { Release, Manufacturer, Model } = Platform.constants;
  return { version, system: `android ${Release} (API ${Platform.Version}) · ${Manufacturer} ${Model}` };
}

export const appLogs = {
  get enabled(): boolean {
    return book.enabled;
  },
  setEnabled(enabled: boolean): void {
    if (enabled === book.enabled) return;
    if (!enabled) mobileLog.info('APP', 'Log recording disabled');
    flush();
    book.setEnabled(enabled);
    keyValueStorage.setItem(ENABLED_KEY, String(enabled));
    if (enabled) mobileLog.info('APP', 'Log recording enabled');
  },
  usedBytes: (): number => book.usedBytes(),
  clearOld: (): void => book.clearOld(),
  bundle: (maxBytes: number, owner: ClientLogOwner): ClientLogBundle => book.bundle(maxBytes, owner, logSource()),
};

/**
 * Starts the session's log: what runs where, every uncaught error (written at
 * once, as the app may be about to close), and the waiting entries kept when the
 * app leaves the foreground, where Android may end it without warning.
 */
export function startAppLog(): void {
  const { version, system } = logSource();
  mobileLog.info('APP', `Application started — version ${version}, platform ${system}`);
  const previous = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error: unknown, isFatal?: boolean) => {
    book.record('ERROR', 'APP', isFatal ? 'Fatal JavaScript error' : 'Uncaught JavaScript error', {
      error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : String(error),
    });
    flush();
    previous(error, isFatal);
  });
  AppState.addEventListener('change', state => {
    mobileLog.info('APP', 'App state changed', { state });
    if (state !== 'active') flush();
  });
}
