import { isSecretEnvelope, type AppIdentityFileSummary, type AppIdentityResult, type DmExportMode } from '@monky/shared';
import { html, trustedHtml, type SafeHtml } from '../utils/html';
import { t } from '../i18n';
import { openModal } from '../utils/modalShell';
import { setSurfaceVisible } from '../utils/surfaceVisibility';
import { errorMessage, reportError } from '../utils/feedback';
import { renderSwitch } from '../utils/formControls';
import { getAvatarUrl } from '../utils/avatar';
import {
  applyBackup, backupProfile, BACKUP_FILE_EXTENSION, collectBackup, parseBackup, scopesInBackup,
  type BackupScope, type MonkyBackup,
} from '../utils/backup';
import { setButtonLoading, withButtonLoading } from '../utils/buttonLoading';
import { lockedBlock } from '../utils/desktopOnly';
import { renderSettingsCard } from './settings/settingsLayout';
import { acceptExportPassword, exportPasswordHint } from './exportPassword';
import { showSuccessToast } from './CopyToast';
import { connectionStore } from '../stores/connectionStore';
import { dmStore } from '../stores/dmStore';
import { applyProfileEverywhere, recordProfileChange } from '../core/profileSync';

/**
 * The identity file (#472, #490): the one way an account leaves this device.
 * It always carries the key and the profile, and optionally the saved servers,
 * friends, conversations and app settings, sealed with a password.
 *
 * Importing it is for a device without an account (the first screen). With an
 * account in use, the same file only restores that account's data: entering
 * with another account means signing out first, so it is never a silent swap.
 */

type OptionalPart = 'servers' | 'friends' | 'history' | 'settings';

interface PartCard {
  part: OptionalPart;
  icon: string;
  title: string;
  description: string;
}

function optionalParts(): PartCard[] {
  return [
    { part: 'servers', icon: 'dns', title: t('identity.partServers'), description: t('identity.partServersHint') },
    { part: 'friends', icon: 'group', title: t('identity.partFriends'), description: t('identity.partFriendsHint') },
    { part: 'history', icon: 'forum', title: t('identity.partHistory'), description: t('identity.partHistoryHint') },
    { part: 'settings', icon: 'tune', title: t('identity.partSettings'), description: t('identity.partSettingsHint') },
  ];
}

/** One part of the file, with its switch at the right. */
function partCard(card: PartCard, idPrefix: string, checked: boolean): SafeHtml {
  const titleId = `${idPrefix}-${card.part}-title`;
  return renderSettingsCard({
    icon: card.icon,
    title: card.title,
    titleId,
    description: card.description,
    control: renderSwitch({ id: `${idPrefix}-${card.part}`, checked, labelledBy: titleId }),
    attributes: html`data-identity-part="${card.part}"`,
  });
}

/** The profile that always goes: picture, name and what it stands for. */
function profileCard(nickname: string, avatar: string): SafeHtml {
  return html`<div class="settings-card settings-card-item identity-file-profile" data-identity-part="profile">
    <img class="identity-file-avatar" src="${getAvatarUrl(avatar || null)}" alt="" data-fallback="avatar">
    <div class="settings-card-info">
      <span class="settings-card-title">${nickname || t('identity.profileUnnamed')}</span>
      <div class="settings-card-desc">${t('identity.partProfileHint')}</div>
    </div>
  </div>`;
}

function fileName(nickname: string): string {
  const slug = nickname.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return `monky-${slug || t('identity.fileNameFallback')}.${BACKUP_FILE_EXTENSION}`;
}

/** Marks the card of a part whose switch cannot be used now (history without friends). */
function syncDependentPart(card: HTMLElement | null, input: HTMLInputElement, enabled: boolean): void {
  input.disabled = !enabled;
  card?.classList.toggle('is-disabled', !enabled);
}

export async function showIdentityExportDialog(): Promise<void> {
  const nickname = connectionStore.savedNickname;
  const avatar = connectionStore.savedAvatarBase64 || '';
  const defaults: Record<OptionalPart, boolean> = { servers: true, friends: true, history: false, settings: true };
  const parts = optionalParts();
  const dmParts = parts.filter(card => card.part === 'friends' || card.part === 'history');
  const shell = openModal({
    card: html`
    <div class="modal-card dialog-card identity-file-dialog" aria-labelledby="identity-export-title">
      <div class="modal-header">
        <div class="modal-title" id="identity-export-title">
          <span class="material-symbols-outlined" aria-hidden="true">download</span>
          <span>${t('identity.exportTitle')}</span>
        </div>
        <button type="button" class="modal-close-btn" data-action="cancel" data-modal-close aria-label="${t('common.close')}">&times;</button>
      </div>
      <p class="identity-file-intro">${t('identity.exportIntro')}</p>
      <div class="identity-file-group">
        <div class="identity-file-group-title">${t('identity.alwaysIncluded')}</div>
        ${profileCard(nickname, avatar)}
      </div>
      <div class="identity-file-group">
        <div class="identity-file-group-title">${t('identity.optionalParts')}</div>
        ${partCard(parts[0], 'identity-export', defaults.servers)}
        ${trustedHtml(lockedBlock('directMessages', 'directMessages',
          `<div class="identity-file-group">${dmParts.map(card => partCard(card, 'identity-export', defaults[card.part])).join('')}</div>`))}
        ${partCard(parts[3], 'identity-export', defaults.settings)}
      </div>
      <div class="form-group">
        <label for="identity-export-password">${t('identity.passwordLabel')}</label>
        <input id="identity-export-password" type="password" placeholder="${t('identity.passwordPlaceholder')}" aria-describedby="identity-export-password-hint" autocomplete="new-password">
        <p class="dialog-option-hint" id="identity-export-password-hint">${exportPasswordHint()}</p>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-action="cancel" data-modal-close>${t('common.cancel')}</button>
        <button type="button" id="btn-run-export-identity" class="btn btn-primary">
          <span class="material-symbols-outlined md-18" aria-hidden="true">download</span>${t('identity.saveFile')}
        </button>
      </div>
    </div>
  `.toString(),
    initialFocus: '#identity-export-password',
  });
  const card = shell.card;
  const options = { signal: shell.signal };
  const passwordInput = card.querySelector<HTMLInputElement>('#identity-export-password')!;
  const exportButton = card.querySelector<HTMLButtonElement>('#btn-run-export-identity')!;
  const input = (part: OptionalPart) => card.querySelector<HTMLInputElement>(`#identity-export-${part}`)!;
  // History travels with the friends list; without friends it has no owner.
  const syncHistory = () => syncDependentPart(card.querySelector('[data-identity-part="history"]'), input('history'), input('friends').checked);
  input('friends').addEventListener('change', syncHistory, options);
  syncHistory();
  passwordInput.addEventListener('input', () => passwordInput.removeAttribute('aria-invalid'), options);
  passwordInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    exportButton.click();
  }, options);

  let running = false;
  exportButton.addEventListener('click', async () => {
    if (running || !acceptExportPassword(passwordInput)) return;
    running = true;
    setButtonLoading(exportButton, true);
    try {
      const scopes: BackupScope[] = ['profile'];
      if (input('servers').checked) scopes.push('servers');
      if (input('settings').checked) scopes.push('settings');
      const friends = input('friends').checked && !input('friends').disabled;
      const dmMode: DmExportMode = !friends ? 'none' : input('history').checked ? 'history' : 'friends';
      const exported = await window.api.exportIdentity(passwordInput.value, JSON.stringify(collectBackup(scopes)), dmMode);
      if (shell.closed) return;
      const saved = await window.api.saveBackupFile(exported, fileName(nickname));
      if (shell.closed) return;
      if (saved.success) {
        showSuccessToast(t('identity.exportSaved'));
        shell.close('button');
      } else if (saved.error) {
        reportError(saved.error, { log: 'IDENTITY' });
      }
    } catch (error: unknown) {
      if (!shell.closed) reportError(errorMessage(error, t('identity.exportError')), { log: 'IDENTITY', error });
    } finally {
      running = false;
      setButtonLoading(exportButton, false);
    }
  }, options);
}

/** The file chooser and the password of the import and restore dialogs. */
function fileFields(idPrefix: string): SafeHtml {
  return html`
    ${renderSettingsCard({
      icon: 'description',
      title: t('identity.fileLabel'),
      titleId: `${idPrefix}-file-title`,
      description: html`<span id="${idPrefix}-file-name">${t('identity.noFileChosen')}</span>`,
      control: html`<button type="button" class="btn btn-secondary" id="${idPrefix}-file" aria-describedby="${idPrefix}-file-name">
        <span class="material-symbols-outlined md-16" aria-hidden="true">folder_open</span>${t('identity.chooseFile')}</button>`,
    })}
    <div class="form-group">
      <label for="${idPrefix}-password">${t('identity.passwordLabel')}</label>
      <input id="${idPrefix}-password" type="password" placeholder="${t('identity.passwordUnlockPlaceholder')}" autocomplete="current-password">
    </div>`;
}

interface ChosenFile {
  contents: string;
}

/**
 * Wires the file button: the chosen file's name shows in the card, and the
 * password is next. Reports a file that cannot be read in the shared toast.
 */
function bindFileChooser(card: HTMLElement, idPrefix: string, signal: AbortSignal, onChosen: () => void): () => ChosenFile | null {
  let chosen: ChosenFile | null = null;
  const button = card.querySelector<HTMLButtonElement>(`#${idPrefix}-file`)!;
  const name = card.querySelector<HTMLElement>(`#${idPrefix}-file-name`)!;
  const password = card.querySelector<HTMLInputElement>(`#${idPrefix}-password`)!;
  button.addEventListener('click', async () => {
    try {
      const result = await withButtonLoading(button, () => window.api.openBackupFile());
      if (!result || signal.aborted) return;
      if (!result.success) {
        if (result.error) reportError(result.error, { log: 'IDENTITY' });
        return;
      }
      chosen = { contents: (result.contents || '').trim() };
      name.textContent = result.name || t('identity.fileChosen');
      onChosen();
      password.focus();
    } catch (error: unknown) {
      if (!signal.aborted) reportError(errorMessage(error, t('identity.importError')), { log: 'IDENTITY', error });
    }
  }, { signal });
  return () => chosen;
}

/** Explains a file that is not an identity: a backup of servers and settings from before, or anything else. */
function notAnIdentity(contents: string): string {
  return isSecretEnvelope(contents, 'backup') ? t('identity.legacyBackupOnImport') : t('identity.notAnIdentityFile');
}

/**
 * First screen: enters with the identity file saved on another device. The
 * profile, servers and settings it carries are restored with it.
 */
export async function showIdentityImportDialog(): Promise<AppIdentityResult | null> {
  return await new Promise((resolve) => {
    let imported: AppIdentityResult | null = null;
    const shell = openModal({
      card: html`
      <div class="modal-card dialog-card identity-file-dialog" aria-labelledby="identity-import-title">
        <div class="modal-header">
          <div class="modal-title" id="identity-import-title">
            <span class="material-symbols-outlined" aria-hidden="true">upload_file</span>
            <span>${t('identity.importTitle')}</span>
          </div>
          <button type="button" class="modal-close-btn" data-action="cancel" data-modal-close aria-label="${t('common.close')}">&times;</button>
        </div>
        <p class="identity-file-intro">${t('identity.importIntro')}</p>
        ${fileFields('identity-import')}
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-action="cancel" data-modal-close>${t('common.cancel')}</button>
          <button type="button" id="btn-import-identity-run" class="btn btn-primary">${t('identity.importAction')}</button>
        </div>
      </div>
    `.toString(),
      initialFocus: '#identity-import-file',
      onClose: () => resolve(imported),
    });
    const card = shell.card;
    const importButton = card.querySelector<HTMLButtonElement>('#btn-import-identity-run')!;
    const passwordInput = card.querySelector<HTMLInputElement>('#identity-import-password')!;
    const chosen = bindFileChooser(card, 'identity-import', shell.signal, () => {});
    let running = false;

    const run = async () => {
      if (running) return;
      const file = chosen();
      if (!file) {
        reportError(t('identity.chooseFileFirst'), { field: card.querySelector<HTMLElement>('#identity-import-file'), focus: true });
        return;
      }
      if (!passwordInput.value) {
        reportError(t('backup.passwordRequired'), { field: passwordInput, focus: true });
        return;
      }
      if (!isSecretEnvelope(file.contents, 'identity')) {
        reportError(notAnIdentity(file.contents), { log: 'IDENTITY' });
        return;
      }
      running = true;
      setButtonLoading(importButton, true);
      try {
        const identity = await window.api.importIdentity(file.contents, passwordInput.value);
        if (identity.extras) {
          // A corrupt or foreign extras blob must not cost the identity that was already imported.
          try {
            const backup = parseBackup(identity.extras);
            applyBackup(backup, scopesInBackup(backup));
          } catch (error: unknown) {
            reportError(t('identity.extrasRestoreFailed'), { log: 'IDENTITY', error });
          }
        }
        imported = { publicKey: identity.publicKey, clientId: identity.clientId };
        shell.close('button');
      } catch (error: unknown) {
        if (!shell.closed) reportError(errorMessage(error, t('identity.importError')), { log: 'IDENTITY', error });
      } finally {
        running = false;
        setButtonLoading(importButton, false);
      }
    };
    importButton.addEventListener('click', () => { void run(); }, { signal: shell.signal });
    passwordInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      void run();
    }, { signal: shell.signal });
  });
}

/** What a file can restore on the account in use. */
interface Restorable {
  backup: MonkyBackup | null;
  scopes: BackupScope[];
  /** The friends (and conversations) of an identity file, merged through the identity import. */
  friends: { code: string; password: string; history: boolean } | null;
}

/** The other account's name, when the file says it, for the refusal. */
function otherAccountMessage(summary: AppIdentityFileSummary): string {
  let name = '';
  try {
    name = summary.extras ? backupProfile(parseBackup(summary.extras))?.nickname ?? '' : '';
  } catch {
    // Nameless: the message still says what to do.
  }
  return name ? t('identity.restoreOtherAccountNamed', { name }) : t('identity.importOtherAccount');
}

/**
 * With an account in use: restores, from a file of that same account, the
 * parts the person picks. A file of another account is refused with what to
 * do instead (sign out, then import it on the first screen). Backups of
 * servers and settings exported before they joined the identity file still open.
 * Resolves whether anything was restored.
 */
export async function showIdentityRestoreDialog(): Promise<boolean> {
  return await new Promise((resolve) => {
    let restored = false;
    let restorable: Restorable | null = null;
    const shell = openModal({
      card: html`
      <div class="modal-card dialog-card identity-file-dialog" aria-labelledby="identity-restore-title">
        <div class="modal-header">
          <div class="modal-title" id="identity-restore-title">
            <span class="material-symbols-outlined" aria-hidden="true">settings_backup_restore</span>
            <span>${t('identity.restoreTitle')}</span>
          </div>
          <button type="button" class="modal-close-btn" data-action="cancel" data-modal-close aria-label="${t('common.close')}">&times;</button>
        </div>
        <p class="identity-file-intro">${t('identity.restoreIntro')}</p>
        ${fileFields('identity-restore')}
        <div id="identity-restore-parts" class="identity-file-group" hidden>
          <div class="identity-file-group-title">${t('identity.restoreWhat')}</div>
          <div id="identity-restore-list" class="identity-file-group"></div>
          <p class="dialog-option-hint">${t('identity.restoreReplaces')}</p>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-action="cancel" data-modal-close>${t('common.cancel')}</button>
          <button type="button" id="btn-restore-identity-open" class="btn btn-primary">${t('identity.openFile')}</button>
          <button type="button" id="btn-restore-identity-run" class="btn btn-primary" hidden>${t('identity.restoreAction')}</button>
        </div>
      </div>
    `.toString(),
      initialFocus: '#identity-restore-file',
      onClose: () => resolve(restored),
    });
    const card = shell.card;
    const signal = shell.signal;
    const passwordInput = card.querySelector<HTMLInputElement>('#identity-restore-password')!;
    const openButton = card.querySelector<HTMLButtonElement>('#btn-restore-identity-open')!;
    const restoreButton = card.querySelector<HTMLButtonElement>('#btn-restore-identity-run')!;
    const partsPanel = card.querySelector<HTMLElement>('#identity-restore-parts')!;
    const list = card.querySelector<HTMLElement>('#identity-restore-list')!;
    // Another file or password starts over: what was listed belongs to the previous one.
    const reset = () => {
      restorable = null;
      setSurfaceVisible(partsPanel, false);
      openButton.hidden = false;
      restoreButton.hidden = true;
    };
    const chosen = bindFileChooser(card, 'identity-restore', signal, reset);
    passwordInput.addEventListener('input', reset, { signal });
    let running = false;

    const showParts = (found: Restorable) => {
      const cards: SafeHtml[] = [];
      const backupProfileValue = found.backup ? backupProfile(found.backup) : null;
      if (found.scopes.includes('profile') && backupProfileValue) {
        cards.push(renderSettingsCard({
          icon: 'account_circle', title: t('identity.partProfile'), titleId: 'identity-restore-profile-title',
          description: backupProfileValue.nickname || t('identity.partProfileHint'),
          control: renderSwitch({ id: 'identity-restore-profile', checked: true, labelledBy: 'identity-restore-profile-title' }),
        }));
      }
      for (const part of optionalParts()) {
        if (part.part === 'history') continue;
        const available = part.part === 'friends' ? found.friends !== null : found.scopes.includes(part.part);
        if (!available) continue;
        const title = part.part === 'friends' && found.friends?.history ? t('identity.partFriendsAndHistory') : part.title;
        cards.push(partCard({ ...part, title }, 'identity-restore', true));
      }
      list.innerHTML = cards.map(item => item.toString()).join('');
      setSurfaceVisible(partsPanel, true);
      openButton.hidden = true;
      restoreButton.hidden = false;
      restoreButton.focus();
    };

    const open = async () => {
      if (running) return;
      const file = chosen();
      if (!file) {
        reportError(t('identity.chooseFileFirst'), { field: card.querySelector<HTMLElement>('#identity-restore-file'), focus: true });
        return;
      }
      if (!passwordInput.value) {
        reportError(t('backup.passwordRequired'), { field: passwordInput, focus: true });
        return;
      }
      running = true;
      setButtonLoading(openButton, true);
      try {
        let found: Restorable;
        if (isSecretEnvelope(file.contents, 'backup')) {
          const opened = await window.api.decryptBackup(file.contents, passwordInput.value);
          if (!opened.success || !opened.contents) throw new Error(opened.error || t('backup.invalidFile'));
          const backup = parseBackup(opened.contents);
          found = { backup, scopes: scopesInBackup(backup), friends: null };
        } else if (isSecretEnvelope(file.contents, 'identity')) {
          const summary = await window.api.inspectIdentity(file.contents, passwordInput.value);
          if (!summary.current) {
            reportError(otherAccountMessage(summary), { log: 'IDENTITY' });
            return;
          }
          let backup: MonkyBackup | null = null;
          try {
            backup = summary.extras ? parseBackup(summary.extras) : null;
          } catch {
            // The friends may still restore; the unreadable part is simply not offered.
          }
          found = {
            backup,
            scopes: backup ? scopesInBackup(backup) : [],
            friends: summary.friends ? { code: file.contents, password: passwordInput.value, history: summary.history } : null,
          };
        } else {
          reportError(t('identity.notAnIdentityFile'), { log: 'IDENTITY' });
          return;
        }
        if (shell.closed) return;
        if (found.scopes.length === 0 && !found.friends) {
          reportError(t('backup.nothingToImport'), { log: 'IDENTITY' });
          return;
        }
        restorable = found;
        showParts(found);
      } catch (error: unknown) {
        if (!shell.closed) reportError(errorMessage(error, t('identity.importError')), { log: 'IDENTITY', error });
      } finally {
        running = false;
        setButtonLoading(openButton, false);
      }
    };

    const restore = async () => {
      const found = restorable;
      if (running || !found) return;
      const picked = (id: string) => card.querySelector<HTMLInputElement>(`#identity-restore-${id}`)?.checked === true;
      const scopes = found.scopes.filter(scope => picked(scope));
      const friends = found.friends && picked('friends') ? found.friends : null;
      if (scopes.length === 0 && !friends) {
        reportError(t('backup.pickAtLeastOne'), { focus: true, field: list.querySelector<HTMLElement>('input') });
        return;
      }
      running = true;
      setButtonLoading(restoreButton, true);
      try {
        if (friends) {
          await window.api.importIdentity(friends.code, friends.password);
          void dmStore.reload();
        }
        if (found.backup && scopes.length > 0) {
          const applied = applyBackup(found.backup, scopes);
          const profile = applied.includes('profile') ? backupProfile(found.backup) : null;
          if (profile) {
            // Restoring is an explicit choice, so the restored profile wins on the servers and the other devices too.
            applyProfileEverywhere({ nickname: profile.nickname || undefined, avatar: profile.avatar || undefined });
            void recordProfileChange({ nickname: !!profile.nickname, avatar: !!profile.avatar });
          }
        }
        restored = true;
        showSuccessToast(t('identity.restoreDone'));
        shell.close('button');
      } catch (error: unknown) {
        if (!shell.closed) reportError(errorMessage(error, t('identity.importError')), { log: 'IDENTITY', error });
      } finally {
        running = false;
        setButtonLoading(restoreButton, false);
      }
    };

    openButton.addEventListener('click', () => { void open(); }, { signal });
    restoreButton.addEventListener('click', () => { void restore(); }, { signal });
    passwordInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      void (restorable ? restore() : open());
    }, { signal });
  });
}
