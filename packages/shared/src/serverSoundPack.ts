import { z } from 'zod';
import { LIMITS } from './constants.js';

/**
 * Every sound the app plays on its own (server-sound-pack): the same keys name
 * a person's custom sounds and the sounds of a server's pack.
 */
export const APP_SOUND_KEYS = [
  'mic_mute', 'mic_unmute', 'deafen', 'undeafen', 'join_voice', 'leave_voice',
  'screen_share_start', 'screen_share_stop', 'chat_message', 'ptt_press', 'ptt_release', 'reconnecting', 'attention',
] as const;
export type AppSoundKey = typeof APP_SOUND_KEYS[number];
export const appSoundKeySchema = z.enum(APP_SOUND_KEYS);

export function isAppSoundKey(value: unknown): value is AppSoundKey {
  return APP_SOUND_KEYS.some(key => key === value);
}

/** The formats a pack accepts, the ones every Monky app plays. */
export const serverSoundMimeTypeSchema = z.enum(['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/webm']);
export type ServerSoundMimeType = z.infer<typeof serverSoundMimeTypeSchema>;

export const SERVER_SOUND_EXTENSIONS: Readonly<Record<ServerSoundMimeType, string>> = {
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
};

/** Where a server serves a pack sound: named by its SHA-256, so its bytes never change under the same address. */
export const SERVER_SOUND_PATH = /^\/server-sounds\/[a-f0-9]{64}\.(?:mp3|wav|ogg|webm)$/u;

/**
 * The format the bytes themselves show, whatever the file was called: an
 * upload is accepted only when its declared type is what its bytes are.
 */
export function serverSoundMimeTypeOf(bytes: Uint8Array): ServerSoundMimeType | null {
  const ascii = (offset: number, text: string) =>
    bytes.length >= offset + text.length && [...text].every((char, index) => bytes[offset + index] === char.charCodeAt(0));
  if (ascii(0, 'RIFF') && ascii(8, 'WAVE')) return 'audio/wav';
  if (ascii(0, 'OggS')) return 'audio/ogg';
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'audio/webm';
  if (ascii(0, 'ID3')) return 'audio/mpeg';
  // An MPEG audio frame sync whose layer bits are set: AAC's ADTS header shares the sync but leaves them at zero.
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0) return 'audio/mpeg';
  return null;
}

export const serverSoundSchema = z.object({
  url: z.string().regex(SERVER_SOUND_PATH),
  mimeType: serverSoundMimeTypeSchema,
  sizeBytes: z.number().int().positive().max(LIMITS.MAX_SERVER_SOUND_SIZE),
}).strict();
export type ServerSound = z.infer<typeof serverSoundSchema>;

/** The sounds a server replaced; a key it left out plays the app's own default. */
export const serverSoundPackSchema = z.record(appSoundKeySchema, serverSoundSchema);
export type ServerSoundPack = z.infer<typeof serverSoundPackSchema>;

const MAX_SERVER_SOUND_BASE64 = Math.ceil(LIMITS.MAX_SERVER_SOUND_SIZE / 3) * 4;

export const serverSoundSetSchema = z.object({
  sound: appSoundKeySchema,
  mimeType: serverSoundMimeTypeSchema,
  audioBase64: z.string().min(4).max(MAX_SERVER_SOUND_BASE64),
}).strict();
export type ServerSoundSetPayload = z.infer<typeof serverSoundSetSchema>;

export const serverSoundRemoveSchema = z.object({
  sound: appSoundKeySchema,
}).strict();
export type ServerSoundRemovePayload = z.infer<typeof serverSoundRemoveSchema>;

export const serverSoundPackUpdatedSchema = z.object({
  soundPack: serverSoundPackSchema,
}).strict();
export type ServerSoundPackUpdatedPayload = z.infer<typeof serverSoundPackUpdatedSchema>;
