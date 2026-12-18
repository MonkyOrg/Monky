import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpGetError, httpGet } from './net/httpGet';
import { sanitizeDownloadFileName } from '@monky/shared';

const IDLE_TIMEOUT_MS = 30_000;

/**
 * Name offered by the save dialog: the one the renderer knows, otherwise the
 * last segment of the URL. A malformed escape in that segment is kept as typed
 * instead of failing the whole download.
 */
export function suggestedDownloadName(url: URL, fileName: unknown): string {
  if (typeof fileName === 'string' && fileName.trim()) return sanitizeDownloadFileName(fileName);
  const segment = path.posix.basename(url.pathname) || 'download';
  try {
    return sanitizeDownloadFileName(decodeURIComponent(segment));
  } catch {
    return sanitizeDownloadFileName(segment);
  }
}

/** The messages the download toast has always shown. */
function downloadError(error: unknown): unknown {
  if (error instanceof HttpGetError) {
    switch (error.failure) {
      case 'refused': return new Error(`Refused to download from a ${error.url.protocol} URL`);
      case 'redirects': return new Error('Too many redirects');
      case 'invalid-redirect': return new Error('The download redirected to an invalid address');
      case 'timeout': return new Error('Download timeout');
    }
  }
  // Node's error for a body whose connection closed before all of it arrived.
  if (error instanceof Error && error.message === 'aborted' && 'code' in error && error.code === 'ECONNRESET') {
    return new Error('Download aborted');
  }
  return error;
}

export interface DownloadToFileOptions {
  /** The connection may stay silent this long, before or during the body. */
  idleTimeoutMs?: number;
  /** Cancels the download; nothing is left at the destination. */
  signal?: AbortSignal;
  /** Bytes received so far, of the size the server announced (null when it did not). */
  onProgress?: (receivedBytes: number, totalBytes: number | null) => void;
}

/** The size the server announced for the body, when it is a plain byte count. */
function announcedLength(value: string | string[] | undefined): number | null {
  const length = Number(Array.isArray(value) ? value[0] : value);
  return value !== undefined && Number.isSafeInteger(length) && length >= 0 ? length : null;
}

/**
 * Downloads a web URL (an attachment of a connected server, possibly on the
 * LAN) into `destPath` through a temporary file. Any http(s) host is allowed,
 * because the attachment comes from the server the user chose to join, but
 * every hop must stay on http(s) (see `httpGet`). The download fails once the
 * connection stays silent for `idleTimeoutMs`, before or during the body.
 */
export async function downloadToFile(url: string, destPath: string, options: DownloadToFileOptions = {}): Promise<void> {
  const { idleTimeoutMs = IDLE_TIMEOUT_MS, signal, onProgress } = options;
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    throw new Error('Invalid download URL');
  }
  const tempPath = `${destPath}.downloading`;
  try {
    const response = await httpGet(address, {
      allows: () => true, headers: { 'User-Agent': 'Monky-App' }, idleTimeoutMs, signal,
    });
    if (response.status !== 200) {
      response.body.resume();
      throw new Error(`HTTP ${response.status}`);
    }
    const total = announcedLength(response.headers['content-length']);
    let received = 0;
    onProgress?.(0, total);
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.length;
        onProgress?.(received, total);
        done(null, chunk);
      },
    });
    await pipeline(response.body, counter, fs.createWriteStream(tempPath), { signal });
    try {
      await fs.promises.rm(destPath, { force: true });
      await fs.promises.rename(tempPath, destPath);
    } catch {
      // Fallback para cross-device ou locks temporários do Windows
      await fs.promises.copyFile(tempPath, destPath);
    }
  } catch (error) {
    // Cancelling closes the connection first, which would otherwise read as a dropped download.
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('Download cancelled', 'AbortError');
    throw downloadError(error);
  } finally {
    await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
  }
}
