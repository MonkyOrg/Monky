import { app, dialog, type BrowserWindow } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  createGuestIdentity, createIdentity, deleteIdentity, exportIdentity, getClientId, getIdentity, getIdentityStatus, importIdentity,
  inspectIdentityExport, isGuestIdentity, signChallenge,
} from '../identityService';
import { exportDirectMessages, importDirectMessages, resetDirectMessages, wipeDirectMessages } from '../dm/dmIpc';
import { serverChallengeBindingSchema } from '@monky/shared';
import { openBackup } from '../secretEnvelope';
import { mt } from '../i18n';
import type { IpcRegistry } from './registry';

export interface IdentityIpcDeps {
  window: BrowserWindow;
  sanitizeFileName: (name: string) => string;
  /** Graceful quit (leaves servers, stops the hosted server) used by logout. */
  quitApplication?: () => void;
}

const failure = (error: unknown): { success: false; error: string } =>
  ({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });

/** The identity that signs in to every server, and the encrypted backup of servers and settings (#472). */
export function registerIdentityIpc(registry: IpcRegistry, { window, sanitizeFileName, quitApplication }: IdentityIpcDeps): void {
  registry.handle('identity:status', 'main', async () => getIdentityStatus());
  registry.handle('identity:create', 'main', async () => createIdentity());
  registry.handle('identity:guest', 'main', async (_event, nickname) => createGuestIdentity(nickname));
  registry.handle('identity:get', 'main', async () => getIdentity(true));
  registry.handle('identity:get-client-id', 'main', async () => getClientId());
  registry.handle('identity:sign-challenge', 'main', async (_event, nonceHex, binding) => {
    // A binding the page made up is refused before the identity key is touched.
    const parsed = binding === undefined ? undefined : serverChallengeBindingSchema.safeParse(binding);
    if (parsed && !parsed.success) throw new Error('Vínculo de servidor inválido.');
    return signChallenge(nonceHex, parsed?.data);
  });
  registry.handle('identity:export', 'main', async (_event, password, extras, dmMode) =>
    exportIdentity(
      password,
      typeof extras === 'string' ? extras : undefined,
      exportDirectMessages(dmMode === 'friends' || dmMode === 'history' ? dmMode : 'none'),
    ));
  registry.handle('identity:inspect', 'main', async (_event, exportedIdentity, password) =>
    inspectIdentityExport(exportedIdentity, password));
  registry.handle('identity:import', 'main', async (_event, exportedIdentity, password) => {
    const { dm, ...imported } = await importIdentity(exportedIdentity, password);
    // Friends and history are merged into the store of the imported identity, never replacing what it has.
    resetDirectMessages();
    importDirectMessages(dm);
    return imported;
  });

  // Logout: the identity only exists on this computer, so leaving it means
  // deleting it together with friends and DMs. The renderer already cleared
  // the identity-bound localStorage; relaunching gives a clean process that
  // lands on the create/import screen.
  let loggingOut = false;
  registry.handle('identity:logout', 'main', async () => {
    if (loggingOut) return { success: true };
    loggingOut = true;
    try {
      const guest = isGuestIdentity();
      deleteIdentity();
      if (guest) resetDirectMessages();
      else await wipeDirectMessages();
      await window.webContents.session.flushStorageData();
    } catch (error) {
      loggingOut = false;
      console.error('[Identity] Logout failed:', error);
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
    setImmediate(() => {
      app.relaunch();
      if (quitApplication) quitApplication();
      else app.quit();
    });
    return { success: true };
  });

  // The identity file goes to disk and back through here; the renderer owns
  // its contents (profile, servers and settings live in localStorage).
  //
  // Servers and settings used to be exported in a file of their own (#472);
  // those files still open, so a backup made before keeps restoring.
  registry.handle('backup:decrypt', 'main', async (_event, payload, password) => {
    if (typeof payload !== 'string' || !payload) {
      return { success: false, error: 'Arquivo de backup inválido.' };
    }
    try {
      return { success: true, contents: await openBackup(payload, password) };
    } catch (error) {
      return failure(error);
    }
  });

  registry.handle('backup:save-file', 'main', async (_event, contents, suggestedName) => {
    if (typeof contents !== 'string' || !contents) {
      return { success: false, error: 'Conteúdo de backup inválido.' };
    }
    try {
      const safeName = sanitizeFileName(suggestedName || 'monky.monkybackup');
      const result = await dialog.showSaveDialog(window, {
        title: mt('dialog.saveBackup'),
        defaultPath: path.join(app.getPath('documents'), safeName),
        filters: [{ name: 'Monky', extensions: ['monkybackup', 'json'] }],
      });
      if (result.canceled || !result.filePath) return { success: false };
      await writeFile(result.filePath, contents, 'utf8');
      return { success: true, filePath: result.filePath };
    } catch (error) {
      return failure(error);
    }
  });

  registry.handle('backup:open-file', 'main', async () => {
    try {
      const result = await dialog.showOpenDialog(window, {
        title: mt('dialog.openBackup'),
        filters: [{ name: 'Monky', extensions: ['monkybackup', 'json'] }],
        properties: ['openFile'],
      });
      if (result.canceled || result.filePaths.length === 0) return { success: false };
      return { success: true, contents: await readFile(result.filePaths[0], 'utf8'), name: path.basename(result.filePaths[0]) };
    } catch (error) {
      return failure(error);
    }
  });
}
