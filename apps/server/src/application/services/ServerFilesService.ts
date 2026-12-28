import {
  Permission, SERVER_FILES_LIMITS, marksNextRemoval,
  type ServerFile, type ServerFilesCursor, type ServerFilesListPayload, type ServerFilesPagePayload, type ServerFilesSort,
} from '@monky/shared';
import type { AttachmentRecord, StoredFileRecord } from '../../domain/entities';
import type { IAttachmentRepository } from '../../domain/repositories';
import type { AttachmentService } from './AttachmentService';
import type { ChannelService } from './ChannelService';

/** The value a page is ordered by, which is also where the next one starts. */
function sortValue(file: Pick<AttachmentRecord, 'createdAt' | 'sizeBytes'>, sort: ServerFilesSort): number {
  return sort === 'largest' ? file.sizeBytes : file.createdAt;
}

/** Whether the cleanup, which goes oldest first, reaches the file before it stops at `cutoff`. */
function beforeCutoff(file: Pick<AttachmentRecord, 'createdAt' | 'id'>, cutoff: ServerFilesCursor | null): boolean {
  return cutoff !== null && (file.createdAt < cutoff.value || (file.createdAt === cutoff.value && file.id <= cutoff.id));
}

/**
 * The chat files the server keeps, as its managers list and remove them
 * (server-files). Only files of channels the manager may read are listed or
 * removed: managing the server does not open private channels.
 */
export class ServerFilesService {
  constructor(
    private readonly attachments: Pick<AttachmentService, 'getStorageInfo' | 'nextRemovalBytes' | 'removeFiles' | 'toMeta'>,
    private readonly repository: Pick<IAttachmentRepository, 'listStored' | 'countStored' | 'removalCutoff' | 'findByIds'>,
    private readonly channels: Pick<ChannelService, 'listChannels' | 'accessScope'>,
  ) {}

  /** The channels whose messages `userId` may read, with the name the list shows for each. */
  private async readableChannels(userId: string): Promise<Map<string, string>> {
    const listed = await this.channels.listChannels();
    const names = new Map(listed.map((channel) => [channel.id, channel.name]));
    // Forum topics are channels too: all of them are checked from this one read.
    const access = this.channels.accessScope(listed);
    const readable = new Map<string, string>();
    await Promise.all(listed.map(async (channel) => {
      if (!await access.can(userId, channel.id, Permission.READ_MESSAGES)) return;
      const forum = channel.forumId ? names.get(channel.forumId) : undefined;
      readable.set(channel.id, forum ? `${forum} › ${channel.name}` : channel.name);
    }));
    return readable;
  }

  public async list(userId: string, request: ServerFilesListPayload): Promise<ServerFilesPagePayload> {
    const channels = await this.readableChannels(userId);
    const filter = { sort: request.sort, query: request.query, channelIds: [...channels.keys()] };
    const rows = await this.repository.listStored({ ...filter, after: request.after, limit: SERVER_FILES_LIMITS.PAGE_SIZE + 1 });
    const { count, bytes } = await this.repository.countStored(filter);
    const storage = await this.attachments.getStorageInfo();
    const cutoff = marksNextRemoval(storage)
      ? await this.repository.removalCutoff(await this.attachments.nextRemovalBytes())
      : null;
    const page = rows.slice(0, SERVER_FILES_LIMITS.PAGE_SIZE);
    const last = page.at(-1);
    return {
      files: page.map((row) => this.toFile(row, channels, cutoff)),
      total: count,
      totalBytes: bytes,
      ...(rows.length > page.length && last ? { next: { value: sortValue(last, request.sort), id: last.id } } : {}),
      storage,
    };
  }

  /**
   * Removes the files of sent messages in channels `userId` may read; the
   * others are left as they are. Returns what was removed, or null, removing
   * nothing, when `current` says access moved while the channels were read.
   */
  public async remove(userId: string, ids: readonly string[], current: () => boolean = () => true): Promise<AttachmentRecord[] | null> {
    const channels = await this.readableChannels(userId);
    const records = await this.repository.findByIds([...new Set(ids)]);
    if (!current()) return null;
    const allowed = records.filter((record) => record.messageId && !record.evicted && channels.has(record.channelId));
    return this.attachments.removeFiles(allowed.map((record) => record.id), 'admin');
  }

  private toFile(row: StoredFileRecord, channels: ReadonlyMap<string, string>, cutoff: ServerFilesCursor | null): ServerFile {
    return {
      id: row.id,
      messageId: row.messageId,
      channelId: row.channelId,
      channelName: channels.get(row.channelId) ?? '',
      uploaderId: row.userId,
      uploaderName: row.uploaderName ?? '',
      kind: row.kind,
      originalName: row.originalName,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      createdAt: row.createdAt,
      url: this.attachments.toMeta(row).url ?? '',
      nextToRemove: beforeCutoff(row, cutoff),
    };
  }
}
