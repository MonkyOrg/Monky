import { app, dialog, type BrowserWindow } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { LIMITS, RECENT_SOUND_EXTENSIONS, recentSoundMimeTypeSchema, type IpcInvokeChannels } from '@monky/shared';
import type { IpcRegistry } from './ipc/registry';

const CHANNEL = 'app:save-recent-sound' satisfies keyof IpcInvokeChannels;

export function registerRecentSoundSaveIpc(
  registry: IpcRegistry,
  mainWindow: BrowserWindow,
  sanitizeFileName: (name: string) => string,
): void {
  // Writes a file to disk, so only the main window may ask (E-MAIN-1).
  registry.handle(CHANNEL, { from: 'main', refused: { success: false, error: 'Unavailable sender' } }, async (_event, input) => {
    try {
      const mimeType = recentSoundMimeTypeSchema.safeParse(input?.mimeType);
      if (!input || typeof input !== 'object' || typeof input.fileName !== 'string'
        || !mimeType.success || typeof input.base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/u.test(input.base64)) {
        return { success: false, error: 'Invalid audio data' };
      }
      const bytes = Buffer.from(input.base64, 'base64');
      if (bytes.length < 1 || bytes.length > LIMITS.MAX_SOUNDBOARD_FILE_SIZE) {
        return { success: false, error: 'Invalid audio size' };
      }
      const extension = RECENT_SOUND_EXTENSIONS[mimeType.data];
      const rawName = sanitizeFileName(input.fileName);
      const suggestedName = rawName.toLowerCase().endsWith(`.${extension}`) ? rawName : `${rawName}.${extension}`;
      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: path.join(app.getPath('downloads'), suggestedName),
        filters: [{ name: 'Audio', extensions: [extension] }],
      });
      if (result.canceled || !result.filePath) return { success: false, canceled: true };
      await fs.writeFile(result.filePath, bytes);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });
}
