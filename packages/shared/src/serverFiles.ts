import { z } from 'zod';
import type { ProtocolFeature } from './protocolCompatibility.js';

/** The feature both sides announce to list and remove the server's chat files. */
export const SERVER_FILES_FEATURE = 'server-files' satisfies ProtocolFeature;

/** Who removed a chat file whose message stays: the automatic cleanup of a full storage, or a server manager. */
export const ATTACHMENT_REMOVERS = ['storage', 'admin'] as const;
export type AttachmentRemover = typeof ATTACHMENT_REMOVERS[number];

export const SERVER_FILES_LIMITS = {
  PAGE_SIZE: 50,
  /** Files one request may delete: a page, plus room for a message's own. */
  MAX_DELETE: 100,
  MAX_QUERY_LENGTH: 100,
  REQUEST_TIMEOUT_MS: 10_000,
  /**
   * From this share of the storage on, the files the next automatic cleanup takes
   * are marked. Below it they would be most of the server, marked for nothing.
   */
  NEXT_REMOVAL_RATIO: 0.75,
} as const;

/** How the list is ordered: newest or oldest first, or the largest files first. */
export const SERVER_FILES_SORTS = ['newest', 'oldest', 'largest'] as const;
export type ServerFilesSort = typeof SERVER_FILES_SORTS[number];

const id = z.string().min(1).max(128);
const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const name = z.string().max(255);

/** Where a page ends: the sorted value (date or size) and the id of its last file. */
export const serverFilesCursorSchema = z.object({ value: counter, id }).strict();

export const serverFilesListSchema = z.object({
  sort: z.enum(SERVER_FILES_SORTS),
  /** Part of the file name. */
  query: z.string().trim().max(SERVER_FILES_LIMITS.MAX_QUERY_LENGTH).optional(),
  after: serverFilesCursorSchema.optional(),
}).strict();

export const attachmentStorageInfoSchema = z.object({
  usedBytes: counter,
  maxTotalBytes: counter,
  maxFileBytes: counter,
}).strict();

export const serverFileSchema = z.object({
  id,
  messageId: id,
  channelId: id,
  /** The channel's name, or `forum › topic` for a forum topic. */
  channelName: name,
  uploaderId: id,
  uploaderName: name,
  kind: z.enum(['image', 'video', 'file']),
  originalName: name,
  mimeType: z.string().max(255),
  sizeBytes: counter,
  createdAt: counter,
  url: z.string().max(4096),
  /** Among the first the automatic cleanup removes when the storage fills up. */
  nextToRemove: z.boolean(),
}).strict();

export const serverFilesPageSchema = z.object({
  files: z.array(serverFileSchema).max(SERVER_FILES_LIMITS.PAGE_SIZE),
  /** Files that match, in the channels the member may read. */
  total: counter,
  totalBytes: counter,
  next: serverFilesCursorSchema.optional(),
  storage: attachmentStorageInfoSchema,
}).strict();

export const serverFilesDeleteSchema = z.object({
  ids: z.array(id).min(1).max(SERVER_FILES_LIMITS.MAX_DELETE),
}).strict();

export const serverFilesDeletedSchema = z.object({
  /** What was removed now; a file already gone, or out of reach, is left out. */
  removed: z.array(id).max(SERVER_FILES_LIMITS.MAX_DELETE),
  storage: attachmentStorageInfoSchema,
}).strict();

export type ServerFilesCursor = z.infer<typeof serverFilesCursorSchema>;
export type ServerFilesListPayload = z.infer<typeof serverFilesListSchema>;
export type ServerFile = z.infer<typeof serverFileSchema>;
export type ServerFilesPagePayload = z.infer<typeof serverFilesPageSchema>;
export type ServerFilesDeletePayload = z.infer<typeof serverFilesDeleteSchema>;
export type ServerFilesDeletedPayload = z.infer<typeof serverFilesDeletedSchema>;

/** Whether the storage is full enough for the files the next cleanup takes to be marked. */
export function marksNextRemoval(storage: { usedBytes: number; maxTotalBytes: number }): boolean {
  return storage.maxTotalBytes > 0 && storage.usedBytes >= storage.maxTotalBytes * SERVER_FILES_LIMITS.NEXT_REMOVAL_RATIO;
}
