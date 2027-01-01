import { z } from 'zod';
import { deflateSync, Inflate } from 'fflate';
import { ED25519_SPKI_PUBLIC_KEY_DER_PREFIX_HEX } from './constants.js';
import { ownerClaimSchema, serverPublicKeySchema } from './serverAuth.js';

/**
 * The web version of Monky (#858). It only reaches servers over TLS, so the
 * invitation page offers it only for an invitation marked `tls`.
 */
// Both domains (this one and the miniapps' below) are the ones Vercel gave each project; the release deploy pins them from here, so this is the one place to change them.
export const MONKY_WEB_APP_URL = 'https://monkyweb.vercel.app/';

// The invitation page: it reads the fragment, offers the app and the download.
export const SERVER_INVITE_WEB_URL = 'https://monkyorg.github.io/Monky/convite/';
const SERVER_INVITE_WEB_URL_EN = 'https://monkyorg.github.io/Monky/en/convite/';
// Link previews (WhatsApp, Discord…) never receive the fragment, so an invitation
// with a name carries it in the path of these addresses, which only build the
// card (`api/invite.ts`) and pass the person on to the page above.
const SERVER_INVITE_CARD_URL = `${MONKY_WEB_APP_URL}convite/`;
const SERVER_INVITE_CARD_URL_EN = `${MONKY_WEB_APP_URL}invite/`;
const SERVER_INVITE_CARD_PATH = /^\/(?:convite|invite)\/([^/]*)$/;
// Links shared before the dedicated page keep opening from the docs home.
const SERVER_INVITE_WEB_PATHS = new Set(['/Monky', '/Monky/en', '/Monky/convite', '/Monky/en/convite']
  .flatMap(base => [base, `${base}/`, `${base}/index.html`]));
export type ServerInviteLanguage = 'pt-BR' | 'en';
export const SERVER_INVITE_SCHEME = 'monky';
export const SERVER_INVITE_FRAGMENT_PREFIX = '~';
export const MAX_SERVER_INVITE_LENGTH = 16384;
const MAX_INVITE_NAME_LENGTH = 100;
// The longest address before the fragment: a name takes up to 9 characters for each of its own.
const MAX_INVITE_PREFIX_LENGTH = SERVER_INVITE_CARD_URL.length + MAX_INVITE_NAME_LENGTH * 9 + 1;
const MAX_INVITE_BYTES = 4800;
// This is part of the invitation format, not a configurable server default.
const INVITE_DEFAULT_PORT = 3000;
const encoder = new TextEncoder();
// A leading U+FEFF belongs to the field, including when that field is a password.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

class InviteSizeError extends Error {}

/**
 * The extension: fields that older apps must not trip on. The header has no bit
 * left and older readers refuse leftover body bytes, but they stop inflating at
 * the end of the deflate stream, so the extension follows it, in an invitation
 * that is then always compressed:
 *
 *   deflate stream | fields | flags (1) | fields length (1) | "M" "K" | version (1)
 *
 * Each flag bit announces a field, and the fields go in bit order. A field with
 * no bytes (`tls`) is the bit alone. A reader that does not know a bit skips it:
 * the length tells where the stream ends, and the fields it knows come first.
 */
const EXTENSION_MARKER = [0x4d, 0x4b, 1] as const;
const EXTENSION_TAIL = 2 + EXTENSION_MARKER.length;
const EXTENSION_TLS = 1;
/** The 32 raw bytes of the server's Ed25519 key (server-key-auth, #821); the SPKI prefix is the same for every server. */
const EXTENSION_SERVER_KEY = 2;
const SERVER_KEY_BYTES = 32;
/** The channel the link opens once inside the server: its length, then its id. */
const EXTENSION_CHANNEL = 4;
/** The 16 raw bytes of a one-time owner claim (owner-claim): the link `monky create` prints for the owner. */
const EXTENSION_OWNER_CLAIM = 8;
const OWNER_CLAIM_BYTES = 16;
/**
 * The other addresses of the server, all plain and on one port: how many (with
 * DIRECT_OWN_PORT when a port follows, for one that is not the main address's),
 * then each as 0 and its 4 bytes when IPv4, or its length and text.
 */
const EXTENSION_DIRECT = 16;
const DIRECT_OWN_PORT = 0x80;
export const MAX_INVITE_DIRECT_HOSTS = 8;
/** The length of all the fields together must fit one byte, next to the longest of the others. */
const MAX_DIRECT_BYTES = 64;

type InviteExtension = Pick<ServerInvite, 'tls' | 'serverKey' | 'channelId' | 'ownerClaim' | 'direct'>;

function directHostBytes(hosts: readonly string[]): number[] {
  return hosts.flatMap(host => {
    if (isIpv4(host)) return [0, ...host.split('.').map(Number)];
    const text = encoder.encode(host);
    return [text.length, ...text];
  });
}

function inviteExtension(invite: ServerInvite): number[] | null {
  let flags = 0;
  const fields: number[] = [];
  if (invite.tls) flags |= EXTENSION_TLS;
  if (invite.serverKey !== undefined) {
    flags |= EXTENSION_SERVER_KEY;
    fields.push(...hexBytes(invite.serverKey.slice(ED25519_SPKI_PUBLIC_KEY_DER_PREFIX_HEX.length)));
  }
  if (invite.channelId !== undefined) {
    flags |= EXTENSION_CHANNEL;
    const channel = encoder.encode(invite.channelId);
    fields.push(channel.length, ...channel);
  }
  if (invite.ownerClaim !== undefined) {
    flags |= EXTENSION_OWNER_CLAIM;
    fields.push(...hexBytes(invite.ownerClaim));
  }
  if (invite.direct !== undefined) {
    flags |= EXTENSION_DIRECT;
    const { port, hosts } = invite.direct;
    if (port === invite.port) fields.push(hosts.length);
    else fields.push(hosts.length | DIRECT_OWN_PORT, port >>> 8, port & 255);
    fields.push(...directHostBytes(hosts));
  }
  return flags ? [...fields, flags, fields.length, ...EXTENSION_MARKER] : null;
}

/** Where the deflate stream ends and how to read the fields after it, when the bytes close with an extension. */
function readInviteExtension(bytes: Uint8Array): { streamEnd: number; fields: (mainPort: number) => InviteExtension } | null {
  const tail = bytes.length - EXTENSION_TAIL;
  if (tail < 2 || EXTENSION_MARKER.some((value, index) => bytes[tail + 2 + index] !== value)) return null;
  const flags = bytes[tail];
  const fields = bytes.subarray(tail - bytes[tail + 1], tail);
  const streamEnd = tail - fields.length;
  if (streamEnd < 2) return null;
  return {
    streamEnd,
    fields: (mainPort) => {
      const extension: InviteExtension = {};
      let offset = 0;
      if (flags & EXTENSION_TLS) extension.tls = true;
      if (flags & EXTENSION_SERVER_KEY) {
        if (fields.length < SERVER_KEY_BYTES) throw new Error('Truncated invitation extension');
        extension.serverKey = ED25519_SPKI_PUBLIC_KEY_DER_PREFIX_HEX
          + [...fields.subarray(0, SERVER_KEY_BYTES)].map(byte => byte.toString(16).padStart(2, '0')).join('');
        offset = SERVER_KEY_BYTES;
      }
      if (flags & EXTENSION_CHANNEL) {
        const length = fields[offset];
        if (length === undefined || offset + 1 + length > fields.length) throw new Error('Truncated invitation extension');
        extension.channelId = decoder.decode(fields.subarray(offset + 1, offset + 1 + length));
        offset += 1 + length;
      }
      if (flags & EXTENSION_OWNER_CLAIM) {
        if (offset + OWNER_CLAIM_BYTES > fields.length) throw new Error('Truncated invitation extension');
        extension.ownerClaim = [...fields.subarray(offset, offset + OWNER_CLAIM_BYTES)]
          .map(byte => byte.toString(16).padStart(2, '0')).join('');
        offset += OWNER_CLAIM_BYTES;
      }
      if (flags & EXTENSION_DIRECT) extension.direct = readDirectAddresses(fields.subarray(offset), mainPort);
      return extension;
    },
  };
}

function readDirectAddresses(fields: Uint8Array, mainPort: number): ServerInvite['direct'] {
  let offset = 0;
  const take = (length: number): Uint8Array => {
    if (offset + length > fields.length) throw new Error('Truncated invitation extension');
    offset += length;
    return fields.subarray(offset - length, offset);
  };
  const [header] = take(1);
  const portBytes = header & DIRECT_OWN_PORT ? take(2) : null;
  const hosts = Array.from({ length: header & ~DIRECT_OWN_PORT }, () => {
    const [length] = take(1);
    return length === 0 ? [...take(4)].join('.') : decoder.decode(take(length));
  });
  return { port: portBytes ? (portBytes[0] << 8) | portBytes[1] : mainPort, hosts };
}

function validUnicode(value: string): boolean {
  return !/[\uD800-\uDFFF]/u.test(value);
}

function normalizeHost(value: string): string | null {
  const host = value.trim();
  if (!host || /[\s/?#@\\%]/u.test(host)) return null;
  try {
    const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    const url = new URL(`ws://${bracketed}:1`);
    if (!url.hostname || url.port !== '1' || url.pathname !== '/' || url.username || url.password) return null;
    return url.hostname.length <= 255 ? url.hostname : null;
  } catch {
    return null;
  }
}

/** An event or channel id an invitation points at. */
const inviteTargetIdSchema = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);

/** Whether a channel can be the destination of an invitation link. */
export function isInviteChannelId(value: string): boolean {
  return inviteTargetIdSchema.safeParse(value).success;
}

const inviteHostSchema = z.string().min(1).max(255).transform((value, context) => {
  const host = normalizeHost(value);
  if (host) return host;
  context.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid server invitation host' });
  return z.NEVER;
});
const invitePortSchema = z.number().int().min(1).max(65535);

export const serverInviteSchema = z.object({
  v: z.literal(1),
  host: inviteHostSchema,
  port: invitePortSchema,
  name: z.string().min(1).max(100).refine(validUnicode).optional(),
  password: z.string().min(1).max(1024).refine(validUnicode).refine(value => !/[\x00-\x1f\x7f]/.test(value)).optional(),
  eventId: inviteTargetIdSchema.optional(),
  /** The channel the link opens once inside. Apps that predate it ignore it and just enter the server. */
  channelId: inviteTargetIdSchema.optional(),
  /** Reached over TLS (`wss://`), as behind a reverse proxy. Apps that predate it ignore it and connect plain. */
  tls: z.literal(true).optional(),
  /** The server's identity (server-key-auth, #821): the only way the app accepts a key other than the one it pinned. */
  serverKey: serverPublicKeySchema.optional(),
  /**
   * A one-time secret that makes whoever opens the link the server's owner (owner-claim). The
   * server keeps only its hash. Apps that predate it ignore it and enter as an ordinary member.
   */
  ownerClaim: ownerClaimSchema.optional(),
  /**
   * Other addresses of the same server, reached plain and without a proxy: the VPN, the home
   * network. The app only uses one that proves to hold `serverKey`, before sending it anything.
   * Apps that predate them ignore them and use `host`.
   */
  direct: z.object({
    port: invitePortSchema,
    hosts: z.array(inviteHostSchema).min(1).max(MAX_INVITE_DIRECT_HOSTS)
      .refine(hosts => new Set(hosts).size === hosts.length, 'Repeated invitation address')
      .refine(hosts => directHostBytes(hosts).length + 3 <= MAX_DIRECT_BYTES, 'Invitation addresses are too long'),
  }).strict().optional(),
}).strict().refine(invite => !invite.direct || invite.serverKey !== undefined, 'Other addresses need the server key');

export type ServerInvite = z.infer<typeof serverInviteSchema>;
export type ServerInviteResult =
  | { ok: true; invite: ServerInvite }
  | { ok: false; reason: 'invalid' | 'too_long' };

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function writeLength(output: number[], length: number): void {
  if (length >= 128) output.push((length & 127) | 128, length >>> 7);
  else output.push(length);
}

function writeText(output: number[], value: string): void {
  const bytes = encoder.encode(value);
  writeLength(output, bytes.length);
  output.push(...bytes);
}

/** A normalized host, so four numbers are always an IPv4 address. */
function isIpv4(host: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+$/.test(host);
}

function hostType(host: string): number {
  if (host === 'localhost') return 3;
  if (host === '127.0.0.1') return 4;
  if (host === '[::1]') return 5;
  if (isIpv4(host)) return 1;
  return host.startsWith('[') ? 2 : 0;
}

function hexBytes(value: string): number[] {
  return Array.from({ length: value.length / 2 }, (_, index) => parseInt(value.slice(index * 2, index * 2 + 2), 16));
}

function ipv6Bytes(host: string): number[] {
  const halves = host.slice(1, -1).split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const groups = halves.length === 1 ? left : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
  return groups.flatMap(group => {
    const word = parseInt(group, 16);
    return [word >>> 8, word & 255];
  });
}

function inviteToken(value: ServerInvite): string {
  const invite = serverInviteSchema.parse(value);
  const host = hostType(invite.host);
  const password = invite.password;
  const passwordMode = password === undefined ? 0
    : /^[0-9a-f]+$/.test(password) ? 2 : /^[0-9A-F]+$/.test(password) ? 3 : 1;
  const encode = (hostEncoding: number, passwordEncoding: number): Uint8Array => {
    // Version 1 ("~"): host(3 bits), custom port(1), name(1), password(2), deflate(1).
    const header = hostEncoding | (invite.port !== INVITE_DEFAULT_PORT ? 8 : 0)
      | (invite.name !== undefined ? 16 : 0) | (passwordEncoding << 5);
    const body: number[] = [];
    if (hostEncoding === 0) writeText(body, invite.host);
    else if (hostEncoding === 1) body.push(...invite.host.split('.').map(Number));
    else if (hostEncoding === 2) body.push(...ipv6Bytes(invite.host));
    if (invite.port !== INVITE_DEFAULT_PORT) body.push(invite.port >>> 8, invite.port & 255);
    if (invite.name !== undefined) writeText(body, invite.name);
    if (password !== undefined) {
      if (passwordEncoding === 1) writeText(body, password);
      else {
        writeLength(body, password.length);
        for (let index = 0; index < password.length; index += 2) {
          body.push(parseInt(password.slice(index, index + 2).padEnd(2, '0'), 16));
        }
      }
    }
    const raw = Uint8Array.from(body);
    const compressed = deflateSync(raw, { level: 9 });
    const extension = inviteExtension(invite);
    if (extension) return Uint8Array.from([header | 128, ...compressed, ...extension]);
    return compressed.length < raw.length
      ? Uint8Array.from([header | 128, ...compressed]) : Uint8Array.from([header, ...raw]);
  };
  const textPassword = password === undefined ? 0 : 1;
  let bytes = encode(host, textPassword);
  const keepShorter = (candidate: Uint8Array): void => {
    if (candidate.length < bytes.length) bytes = candidate;
  };
  // Repeated text across fields can compress better than their packed forms.
  if (host !== 0) keepShorter(encode(0, textPassword));
  if (passwordMode >= 2) {
    keepShorter(encode(host, passwordMode));
    if (host !== 0) keepShorter(encode(0, passwordMode));
  }
  const token = SERVER_INVITE_FRAGMENT_PREFIX + base64Url(bytes) + (invite.eventId ? `.event.${invite.eventId}` : '');
  if (token.length > MAX_SERVER_INVITE_LENGTH - MAX_INVITE_PREFIX_LENGTH) {
    throw new Error('Server invitation is too large');
  }
  return token;
}

/** The name as a single line of plain text: no control characters, nor the ones that reorder the text around them. */
function inviteNameLine(name: string): string {
  const line = name.replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(line).slice(0, MAX_INVITE_NAME_LENGTH).join('').trim();
}

/** `Sala do Zé` → `Sala-do-Z%C3%A9`; empty when no path segment can carry the name. */
function inviteNameSegment(name: string): string {
  const line = inviteNameLine(name);
  // URL parsers drop a `.` or `..` segment, even an escaped one.
  if (/^\.{1,2}$/.test(line)) return '';
  return encodeURIComponent(line.replace(/-/g, '\0')).replace(/%00/g, '%2D').replace(/%20/g, '-')
    // Chat apps end a link, or format its text, at these.
    .replace(/[!'()*~_]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** The server name in the path of an invitation link, for its preview card; null when there is none. */
export function serverInviteNameFromPath(pathname: string): string | null {
  const segment = SERVER_INVITE_CARD_PATH.exec(pathname)?.[1]?.replace(/-/g, ' ');
  if (!segment) return null;
  try {
    return inviteNameLine(decodeURIComponent(segment)) || null;
  } catch {
    // Not one of our links, or one cut in the middle of a character.
    return null;
  }
}

/**
 * The link to share. The language picks the text of the preview card other apps
 * show; the server name, when there is one, goes in the address so the card can
 * show it. The address, password and keys stay in the fragment.
 */
export function createServerInviteLink(invite: ServerInvite, language: ServerInviteLanguage = 'pt-BR'): string {
  const token = inviteToken(invite);
  const name = invite.name === undefined ? '' : inviteNameSegment(invite.name);
  if (!name) return createServerInviteSiteLink(invite, language);
  return `${language === 'en' ? SERVER_INVITE_CARD_URL_EN : SERVER_INVITE_CARD_URL}${name}#${token}`;
}

/** The invitation page itself, without the server name: every version of the app that reads compact invitations accepts this link. */
export function createServerInviteSiteLink(invite: ServerInvite, language: ServerInviteLanguage = 'pt-BR'): string {
  return `${serverInviteSiteUrl(language)}#${inviteToken(invite)}`;
}

export function serverInviteSiteUrl(language: ServerInviteLanguage): string {
  return language === 'en' ? SERVER_INVITE_WEB_URL_EN : SERVER_INVITE_WEB_URL;
}

export function createServerInviteAppLink(invite: ServerInvite): string {
  return `${SERVER_INVITE_SCHEME}://#${inviteToken(invite)}`;
}

/**
 * Where the web version opens bot miniapps: a site of its own, so a miniapp
 * never runs with the app's origin or under its CSP. With `{id}` in the host,
 * each document gets its own subdomain, as each gets its own origin on the
 * desktop; without it, each runs in an opaque, sandboxed origin.
 */
export const MONKY_MINIAPPS_URL = 'https://monky-miniapps.vercel.app/';

/** The CSP source that admits every document of a miniapps site; `{id}` must be the first label of its host. */
export function miniappsFrameSource(url: string): string {
  if (!url.includes('{id}')) return new URL(url).origin;
  if (!/^https?:\/\/\{id\}\.[^/{}]+\//.test(url)) throw new Error(`Unsupported miniapps URL: ${url}`);
  const site = new URL(url.replace('{id}', 'x'));
  return `${site.protocol}//*.${site.host.slice(2)}`;
}
/** The page of the miniapps site that receives a document from the app and shows it. */
export const MINIAPP_LOADER_PAGE = 'frame.html';
export const MINIAPP_LOADER_MESSAGES = {
  ready: 'monky-miniapp-loader', document: 'monky-miniapp-document',
  // The miniapp reached for a plain http/ws service, which a page served over HTTPS may not use.
  insecure: 'monky-miniapp-insecure',
} as const;

/** Opens the invitation in the web version, which reads it from the fragment as the app link does. */
export function createServerInviteWebAppLink(invite: ServerInvite): string {
  return `${MONKY_WEB_APP_URL}#${inviteToken(invite)}`;
}

function inflateBody(bytes: Uint8Array): Uint8Array {
  if (!bytes.length) throw new Error('Missing compressed invitation data');
  const chunks: Uint8Array[] = [];
  let length = 0;
  const stream = new Inflate(chunk => {
    length += chunk.length;
    if (length >= MAX_INVITE_BYTES) throw new InviteSizeError('Decoded invitation is too large');
    chunks.push(chunk.slice());
  });
  // Bound each expansion step, rather than inflating an untrusted stream at once.
  for (let offset = 0; offset < bytes.length; offset += 64) {
    stream.push(bytes.subarray(offset, offset + 64), offset + 64 >= bytes.length);
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
}

function readInvite(header: number, body: Uint8Array): ServerInvite {
  let offset = 0;
  const take = (length: number): Uint8Array => {
    if (offset + length > body.length) throw new Error('Truncated invitation');
    const bytes = body.subarray(offset, offset + length);
    offset += length;
    return bytes;
  };
  const readLength = (): number => {
    const first = take(1)[0];
    if (first < 128) return first;
    const next = take(1)[0];
    if (next === 0 || next >= 128) throw new Error('Invalid invitation field length');
    return (first & 127) | (next << 7);
  };
  const text = (): string => decoder.decode(take(readLength()));
  const kind = header & 7;
  let host: string;
  if (kind === 0) host = text();
  else if (kind === 1) host = [...take(4)].join('.');
  else if (kind === 2) {
    const bytes = take(16);
    const words: string[] = [];
    for (let index = 0; index < 16; index += 2) words.push(((bytes[index] << 8) | bytes[index + 1]).toString(16));
    host = `[${words.join(':')}]`;
  } else if (kind === 3) host = 'localhost';
  else if (kind === 4) host = '127.0.0.1';
  else if (kind === 5) host = '[::1]';
  else throw new Error('Unknown invitation host encoding');
  const portBytes = header & 8 ? take(2) : null;
  const port = portBytes ? (portBytes[0] << 8) | portBytes[1] : INVITE_DEFAULT_PORT;
  const name = header & 16 ? text() : undefined;
  const passwordMode = (header >>> 5) & 3;
  let password: string | undefined;
  if (passwordMode === 1) password = text();
  else if (passwordMode >= 2) {
    const digits = readLength();
    if (digits > 1024) throw new InviteSizeError('Invitation password is too large');
    const bytes = take(Math.ceil(digits / 2));
    if (digits % 2 && (bytes[bytes.length - 1] & 15)) throw new Error('Invalid hexadecimal padding');
    password = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('').slice(0, digits);
    if (passwordMode === 3) password = password.toUpperCase();
  }
  if (offset !== body.length) throw new Error('Unexpected invitation data');
  return serverInviteSchema.parse({
    v: 1, host, port,
    ...(name !== undefined ? { name } : {}),
    ...(password !== undefined ? { password } : {}),
  });
}

/** The body, inflated when compressed, and the extension after its deflate stream. */
function inviteBody(bytes: Uint8Array): { body: Uint8Array; extension: (mainPort: number) => InviteExtension } {
  if (!(bytes[0] & 128)) return { body: bytes.subarray(1), extension: () => ({}) };
  const extension = readInviteExtension(bytes);
  if (extension) {
    let body: Uint8Array | null = null;
    try {
      // A stream cut short does not inflate: success means the extension really followed it.
      body = inflateBody(bytes.subarray(1, extension.streamEnd));
    } catch (error: unknown) {
      if (error instanceof InviteSizeError) throw error;
    }
    // A real extension that cannot be read refuses the invitation, rather than dropping a field.
    if (body) return { body, extension: extension.fields };
  }
  return { body: inflateBody(bytes.subarray(1)), extension: () => ({}) };
}

export function decodeServerInviteToken(token: unknown): ServerInviteResult {
  if (typeof token !== 'string' || !token.startsWith(SERVER_INVITE_FRAGMENT_PREFIX)) return { ok: false, reason: 'invalid' };
  if (token.length > MAX_SERVER_INVITE_LENGTH) return { ok: false, reason: 'too_long' };
  const [base, marker, eventId, ...extra] = token.split('.');
  if (extra.length || (marker !== undefined && (marker !== 'event' || !eventId))) return { ok: false, reason: 'invalid' };
  const encoded = base.slice(SERVER_INVITE_FRAGMENT_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return { ok: false, reason: 'invalid' };
  try {
    const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    if (bytes.length > MAX_INVITE_BYTES) return { ok: false, reason: 'too_long' };
    if (base64Url(bytes) !== encoded) return { ok: false, reason: 'invalid' };
    const { body, extension } = inviteBody(bytes);
    const invite = readInvite(bytes[0], body);
    return { ok: true, invite: serverInviteSchema.parse({
      ...invite, ...extension(invite.port), ...(eventId !== undefined ? { eventId } : {}),
    }) };
  } catch (error: unknown) {
    return { ok: false, reason: error instanceof InviteSizeError ? 'too_long' : 'invalid' };
  }
}

export function parseServerInviteLink(value: unknown): ServerInviteResult {
  if (typeof value !== 'string' || !value.trim()) return { ok: false, reason: 'invalid' };
  if (value.length > MAX_SERVER_INVITE_LENGTH) return { ok: false, reason: 'too_long' };
  try {
    const url = new URL(value.trim());
    if (url.username || url.password || url.search) return { ok: false, reason: 'invalid' };
    const native = url.protocol === `${SERVER_INVITE_SCHEME}:` && url.hostname === ''
      && !url.port && (url.pathname === '' || url.pathname === '/');
    const web = url.origin === new URL(SERVER_INVITE_WEB_URL).origin && SERVER_INVITE_WEB_PATHS.has(url.pathname);
    // The name in the path is only for the card; the one that counts is in the token.
    const card = url.origin === new URL(MONKY_WEB_APP_URL).origin && SERVER_INVITE_CARD_PATH.test(url.pathname);
    return native || web || card ? decodeServerInviteToken(url.hash.slice(1)) : { ok: false, reason: 'invalid' };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}
