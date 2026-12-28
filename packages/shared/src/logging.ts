/**
 * Shapes for server logs that are consumed outside the server process.
 *
 * The server writes to the console, but the desktop app hosting a server and
 * the CLI both need the same entries in a structured form, so the vocabulary
 * lives here instead of being redeclared by each consumer.
 */
export type LogCategory =
  | 'INFO'
  | 'WARN'
  | 'ERROR'
  | 'SECURITY'
  | 'NETWORK'
  | 'DATABASE'
  | 'WEBRTC'
  | 'SFU'
  | 'SOUNDBOARD'
  | 'ATTACHMENT'
  | 'BOT';

/** Categories used by the desktop client's logging system (#444). */
export type ClientLogCategory =
  | 'APP'
  | 'IPC'
  | 'NETWORK'
  | 'WEBRTC'
  | 'SFU'
  | 'AUDIO'
  | 'VIDEO'
  | 'UI'
  | 'STORE'
  | 'CONNECTION'
  | 'IDENTITY'
  | 'UPDATE'
  | 'SERVER_HOST'
  | 'SCREEN_SHARE'
  | 'SOUNDBOARD'
  | 'MEDIA'
  | 'DM';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

export interface LogEntry {
  /** ISO-8601, assigned when the entry is recorded. */
  timestamp: string;
  level: LogLevel;
  category: LogCategory;
  message: string;
}

/** Entry produced by the client logging system (#444). */
export interface ClientLogEntry {
  timestamp: string;
  level: LogLevel;
  category: ClientLogCategory;
  message: string;
  /** Optional structured metadata (stack traces, IDs, etc.). */
  data?: Record<string, unknown>;
}

/** Persisted client log settings (#444). */
export interface ClientLogConfig {
  /** Whether logging is enabled. */
  enabled: boolean;
  /** Maximum total log size in bytes before rotation. Default 50 MB. */
  maxSizeBytes: number;
}

export const CLIENT_LOG_DEFAULTS: ClientLogConfig = {
  enabled: true,
  maxSizeBytes: 50 * 1024 * 1024, // 50 MB
};

export const LOG_LEVELS: LogLevel[] = ['INFO', 'WARN', 'ERROR'];

/** The client logs gathered into one text file, ready to attach to a message. */
export type ClientLogBundle =
  | { success: true; fileName: string; content: string; truncated: boolean }
  | { success: false; error: 'no-logs' | 'failed' };

/** Whose logs these are: the renderer knows the nickname and key in use. */
export interface ClientLogOwner {
  nickname: string;
  publicKey: string;
}

/** Where the logs come from, filled in by the platform that keeps them. */
export interface ClientLogSource {
  version: string;
  system: string;
}

const pad = (value: number): string => String(Math.abs(value)).padStart(2, '0');

/** Text from the renderer or the system on a single line: a newline would forge header lines. */
const oneLine = (value: string): string => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();

/**
 * The end of the public key, as the app shows it elsewhere ("public key
 * suffix"): the start of an Ed25519 SPKI key is the same for everyone.
 */
export function clientLogOwnerId(publicKey: string): string {
  const key = publicKey.trim().toLowerCase();
  return /^[0-9a-f]{24,}$/.test(key) ? key.slice(-12) : '';
}

/** The nickname as part of a file name: Windows refuses `<>:"/\|?*`, and spaces become dashes. */
function fileNamePart(nickname: string): string {
  return [...oneLine(nickname).replace(/[<>:"/\\|?*]+/g, '').replace(/\s+/g, '-').replace(/^[.-]+|[.-]+$/g, '')]
    .slice(0, 32).join('');
}

/**
 * Name of the file the client logs are exported to, on disk or in a channel:
 * the nickname, so several people's logs tell apart at a glance, then local
 * date and time down to the second, so exports of the same day neither
 * collide nor sort out of order. Windows refuses `:` in file names.
 */
export function clientLogExportName(nickname = '', now: Date = new Date()): string {
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const owner = fileNamePart(nickname);
  return `monky-logs-${owner ? `${owner}-` : ''}${date}_${time}.txt`;
}

/** Local date and time with the UTC offset, since entries are in UTC and the reader may be elsewhere. */
function localTime(now: Date): string {
  const offset = -now.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
    + `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} `
    + `(UTC${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)})`;
}

/**
 * Opens every exported or sent log file, and is never cut with the oldest
 * entries: who it belongs to and which app and system produced it.
 */
export function clientLogHeader(owner: ClientLogOwner, source: ClientLogSource, now: Date = new Date()): string {
  const nickname = oneLine(owner.nickname) || '(unknown)';
  const id = clientLogOwnerId(owner.publicKey);
  return [
    'Monky client logs',
    `User: ${nickname}${id ? ` (public key …${id})` : ''}`,
    `App: v${oneLine(source.version)} · ${oneLine(source.system)}`,
    `Exported: ${localTime(now)}`,
  ].join('\n') + '\n';
}

const NEWLINE = 0x0a;

/**
 * The newest `maxBytes` of UTF-8 log text, starting at a whole line: the oldest
 * entries go first, and a cut never leaves half an entry or half a character.
 */
export function newestLogBytes(bytes: Uint8Array, maxBytes: number): Uint8Array {
  if (bytes.length <= maxBytes) return bytes;
  if (maxBytes <= 0) return bytes.subarray(bytes.length);
  const tail = bytes.subarray(bytes.length - maxBytes);
  // The byte just before the tail ending a line means the tail already starts on one.
  if (bytes[bytes.length - maxBytes - 1] === NEWLINE) return tail;
  const lineEnd = tail.indexOf(NEWLINE);
  return lineEnd < 0 ? tail.subarray(tail.length) : tail.subarray(lineEnd + 1);
}

/** One log file as an export reads it: its name and size, and its last bytes on demand. */
export interface ClientLogFile {
  name: string;
  size: number;
  /** The last `length` bytes, or the whole file when it is shorter. */
  tail(length: number): Uint8Array;
}

/** The line that opens each file's part of an exported or sent log. */
export function clientLogSectionHeader(file: Pick<ClientLogFile, 'name' | 'size'>): string {
  return `\n--- ${file.name} (${(file.size / 1024).toFixed(1)} KB) ---\n`;
}

/**
 * The logs as one text of at most `maxBytes`: `header`, then each file, oldest
 * first, under its section line. What does not fit is the oldest: whole older
 * files first, then the start of the oldest file kept. The header always stays;
 * null when not even it fits. The desktop and the phone send the same layout.
 */
export function bundleClientLogFiles(
  header: string, files: readonly ClientLogFile[], maxBytes: number,
): { content: Uint8Array; truncated: boolean } | null {
  const encoder = new TextEncoder();
  const head = encoder.encode(header);
  if (head.length > maxBytes) return null;
  const parts: Uint8Array[] = [];
  let room = maxBytes - head.length;
  let truncated = false;
  for (const file of [...files].reverse()) {
    const title = encoder.encode(clientLogSectionHeader(file));
    const bodyRoom = room - title.length;
    if (bodyRoom <= 0) {
      truncated = true;
      break;
    }
    // One byte more than fits tells whether the cut falls on a line boundary.
    const tail = file.tail(bodyRoom + 1);
    const body = newestLogBytes(tail, bodyRoom);
    truncated = tail.length > bodyRoom;
    if (body.length > 0 || !truncated) parts.unshift(title, body);
    room = bodyRoom - body.length;
    if (truncated) break;
  }
  const all = [head, ...parts];
  const content = new Uint8Array(all.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of all) {
    content.set(part, offset);
    offset += part.length;
  }
  return { content, truncated };
}
