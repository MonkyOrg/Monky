import { t } from '../i18n';
import { clientLog } from '../core/ClientLogService';
import { forgetAccountData } from '../core/accountData';
import { sessionManager } from '../core/SessionManager';
import { webRtcManager } from '../core/WebRtcManager';
import { connectionStore } from '../stores/connectionStore';
import { escapeHtml } from '../utils/html';
import { openModal } from '../utils/modalShell';
import { reportError } from '../utils/feedback';
import { showIdentityExportDialog } from './IdentityDialogs';

/**
 * Leaves every server, forgets what belongs to the identity and asks the main
 * process to delete the identity, friends and DMs. Monky then relaunches on the
 * create/import screen. Device preferences (audio, language, shortcuts) stay.
 * A guest only releases temporary state; an unreadable previous account stays.
 */
export async function logOut(): Promise<void> {
  clientLog.info('IDENTITY', 'Logging out: leaving servers and deleting the local account');
  try {
    await webRtcManager.prepareForQuit();
  } catch (error: unknown) {
    clientLog.warn('IDENTITY', 'Could not release media before logging out', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  await sessionManager.removeAll();
  if (!connectionStore.guest) forgetAccountData();
  const result = await window.api.logOut();
  if (!result?.success) throw new Error(result?.error || 'logout failed');
}

/** Confirmation with a shortcut to export the identity before it is deleted. */
export function showLogoutDialog(): Promise<void> {
  return new Promise((resolve) => {
    let busy = false;
    const shell = openModal({
      stack: true,
      card: `
      <div class="modal-card dialog-card logout-dialog" aria-labelledby="logout-dialog-title">
        <div class="modal-header">
          <div class="modal-title" style="display: flex; align-items: center; gap: 8px;">
            <span class="material-symbols-outlined" style="color: var(--danger);" aria-hidden="true">logout</span>
            <span id="logout-dialog-title">${escapeHtml(t('settings.logoutTitle'))}</span>
          </div>
        </div>
        <div class="dialog-message">${escapeHtml(t(connectionStore.guest ? 'identity.guestLogout' : 'settings.logoutMessage'))}</div>
        <div class="dialog-message logout-dialog-keeps">${escapeHtml(t('settings.logoutKeeps'))}</div>
        <div class="modal-footer logout-dialog-footer">
          ${connectionStore.guest ? '' : `<button type="button" class="btn btn-secondary" data-action="export" id="logout-dialog-export">
            <span class="material-symbols-outlined md-18" aria-hidden="true">qr_code_2</span>
            <span>${escapeHtml(t('settings.logoutExport'))}</span>
          </button>`}
          <span class="logout-dialog-spacer"></span>
          <button type="button" class="btn btn-secondary" data-action="cancel" id="logout-dialog-cancel" data-modal-close>${escapeHtml(t('common.cancel'))}</button>
          <button type="button" class="btn btn-danger" data-action="confirm" id="logout-dialog-confirm">${escapeHtml(t('settings.logoutConfirm'))}</button>
        </div>
      </div>
    `,
      initialFocus: '#logout-dialog-cancel',
      // While the account is being deleted, nothing dismisses the dialog.
      canClose: () => !busy,
      onClose: () => resolve(),
    });

    const buttons = [...shell.card.querySelectorAll<HTMLButtonElement>('button')];
    const confirmButton = shell.card.querySelector<HTMLButtonElement>('#logout-dialog-confirm')!;

    shell.card.querySelector('#logout-dialog-export')?.addEventListener('click', () => {
      void showIdentityExportDialog(connectionStore.clientId || '');
    }, { signal: shell.signal });
    confirmButton.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      for (const button of buttons) button.disabled = true;
      try {
        await logOut();
        // The main process relaunches Monky; keep the dialog up until it does.
      } catch (error: unknown) {
        busy = false;
        for (const button of buttons) button.disabled = false;
        const message = error instanceof Error ? error.message : String(error);
        clientLog.error('IDENTITY', 'Logout failed', { error: message });
        reportError(t('settings.logoutFailed', { error: message }));
      }
    }, { signal: shell.signal });
  });
}
