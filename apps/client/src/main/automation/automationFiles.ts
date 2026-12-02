import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AUTOMATION_INLINE_MAX_BYTES, AUTOMATION_UPLOAD_MAX_BYTES, AutomationError, sanitizeDownloadFileName, uniqueFileName,
  type AutomationContent, type AutomationFile,
} from '@monky/shared';
import { downloadToFile } from '../attachmentDownload';

/** Saved attachments are working copies for an assistant, not an archive. */
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.mp4': 'video/mp4',
  '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.pdf': 'application/pdf',
  '.zip': 'application/zip', '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain',
  '.md': 'text/markdown', '.csv': 'text/csv', '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
};
const TEXT_MIME = new Set(['application/json', 'application/xml', 'application/javascript', 'application/x-yaml', 'image/svg+xml']);
const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.yaml', '.yml', '.toml', '.ini', '.log', '.html', '.css', '.svg',
  '.js', '.ts', '.tsx', '.jsx', '.py', '.java', '.c', '.cpp', '.h', '.cs', '.go', '.rs', '.rb', '.php', '.sh', '.ps1', '.sql',
]);
/** Formats MCP clients and models accept as image content. */
const INLINE_IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export interface AutomationFileInfo { name: string; mimeType: string; sizeBytes: number }
export type AutomationAttachmentSource =
  | { url: string; attachment: AutomationFileInfo }
  | { dm: { peer: string; messageId: string; fileId: string } };
export interface DeliveredAttachment { attachment: AutomationFileInfo; path?: string; content?: AutomationContent[] }
export type DmAttachmentReader = (peer: string, messageId: string, fileId: string) => { name: string; mime: string; data: Uint8Array };

const noDirectMessages: DmAttachmentReader = () => { throw new AutomationError('feature_unavailable'); };

function mimeFor(name: string): string {
  return MIME_BY_EXTENSION[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
}

function inlineKind(info: AutomationFileInfo): AutomationContent['type'] {
  const mimeType = info.mimeType.toLowerCase();
  if (INLINE_IMAGES.has(mimeType)) return 'image';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('text/') || TEXT_MIME.has(mimeType) || TEXT_EXTENSIONS.has(path.extname(info.name).toLowerCase())) return 'text';
  throw new AutomationError('inline_unavailable');
}

function inlineContent(info: AutomationFileInfo, data: Uint8Array): AutomationContent {
  const type = inlineKind(info);
  if (type !== 'text') return { type, data: Buffer.from(data).toString('base64'), mimeType: info.mimeType.toLowerCase() };
  try {
    return { type, text: new TextDecoder('utf-8', { fatal: true }).decode(data) };
  } catch {
    throw new AutomationError('inline_unavailable');
  }
}

/**
 * Moves files between this computer and the MCP integration: local files an
 * assistant attaches, and attachments it reads inline or saves to `folder`.
 * Server attachments are fetched here rather than in the renderer, so their
 * bytes never cross the IPC bridge or the structured tool result.
 */
export class AutomationFiles {
  constructor(readonly folder: string, private readonly readDm: DmAttachmentReader = noDirectMessages) {}

  async readUploads(paths: readonly string[]): Promise<AutomationFile[]> {
    const files: AutomationFile[] = [];
    for (const filePath of paths) {
      if (!path.isAbsolute(filePath) || filePath.includes('\0')) throw new AutomationError('invalid_input');
      let stat: fs.Stats;
      try { stat = await fs.promises.stat(filePath); } catch { throw new AutomationError('not_found'); }
      if (!stat.isFile()) throw new AutomationError('invalid_input');
      if (stat.size > AUTOMATION_UPLOAD_MAX_BYTES) throw new AutomationError('too_large');
      const data = await fs.promises.readFile(filePath);
      // The file may have grown since it was measured.
      if (data.length > AUTOMATION_UPLOAD_MAX_BYTES) throw new AutomationError('too_large');
      const name = sanitizeDownloadFileName(path.basename(filePath));
      files.push({ name, mime: mimeFor(name), data });
    }
    return files;
  }

  async deliver(mode: 'read' | 'save', source: AutomationAttachmentSource, signal: AbortSignal): Promise<DeliveredAttachment> {
    if ('dm' in source) {
      let file: { name: string; mime: string; data: Uint8Array };
      try { file = this.readDm(source.dm.peer, source.dm.messageId, source.dm.fileId); }
      catch (error) { throw error instanceof AutomationError ? error : new AutomationError('not_found'); }
      const attachment = { name: sanitizeDownloadFileName(file.name), mimeType: file.mime || mimeFor(file.name), sizeBytes: file.data.length };
      if (mode === 'save') return { attachment, path: await this.save(attachment.name, destination => fs.promises.writeFile(destination, file.data)) };
      if (file.data.length > AUTOMATION_INLINE_MAX_BYTES) throw new AutomationError('too_large');
      return { attachment, content: [inlineContent(attachment, file.data)] };
    }
    const { attachment, url } = source;
    if (mode === 'save') return { attachment, path: await this.save(attachment.name, destination => downloadToFile(url, destination)) };
    if (attachment.sizeBytes > AUTOMATION_INLINE_MAX_BYTES) throw new AutomationError('too_large');
    // Refused before downloading anything the model could not receive anyway.
    inlineKind(attachment);
    const temporary = path.join(os.tmpdir(), `monky-mcp-${randomUUID()}`);
    try {
      await downloadToFile(url, temporary);
      if (signal.aborted) throw new AutomationError('cancelled');
      if ((await fs.promises.stat(temporary)).size > AUTOMATION_INLINE_MAX_BYTES) throw new AutomationError('too_large');
      const data = await fs.promises.readFile(temporary);
      return { attachment: { ...attachment, sizeBytes: data.length }, content: [inlineContent(attachment, data)] };
    } catch (error) {
      throw error instanceof AutomationError ? error : new AutomationError('failed');
    } finally {
      await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  private async save(name: string, write: (destination: string) => Promise<void>): Promise<string> {
    try {
      await fs.promises.mkdir(this.folder, { recursive: true });
      await this.prune();
      const destination = path.join(this.folder, uniqueFileName(sanitizeDownloadFileName(name),
        candidate => fs.existsSync(path.join(this.folder, candidate))));
      await write(destination);
      return destination;
    } catch (error) {
      throw error instanceof AutomationError ? error : new AutomationError('failed');
    }
  }

  private async prune(): Promise<void> {
    const cutoff = Date.now() - RETENTION_MS;
    for (const entry of await fs.promises.readdir(this.folder, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(this.folder, entry.name);
      const stat = await fs.promises.stat(file).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) await fs.promises.rm(file, { force: true }).catch(() => undefined);
    }
  }
}
