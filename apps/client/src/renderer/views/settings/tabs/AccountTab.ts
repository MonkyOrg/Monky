import { escapeHtml } from '../../../utils/html';
import { renderChoiceCards, renderSwitch } from '../../../utils/formControls';
import { getAvatarUrl } from '../../../utils/avatar';
import { serverStore } from '../../../stores/serverStore';
import { settingsStore } from '../../../stores/settingsStore';
import { connectionStore } from '../../../stores/connectionStore';
import { getLanguage, setLanguage, SUPPORTED_LANGUAGES, t, SupportedLanguage } from '../../../i18n';
import { pickAndCropImage } from '../../ImageCropModal';
import { showIdentityExportDialog, showIdentityRestoreDialog } from '../../IdentityDialogs';
import { html } from '../../../utils/html';
import { renderSettingsCard, renderSettingsSection } from '../settingsLayout';
import { showAlert } from '../../Dialog';
import { attachInputEmojiPicker } from '../../../utils/inputEmojiPicker';
import { nicknameError } from '../../../utils/nickname';
import { DM_MAX_FILE_BYTES_OPTIONS, MessageType, normalizeNickname } from '@monky/shared';
import { dmStore } from '../../../stores/dmStore';
import { formatBytes } from '../../../utils/attachment';
import { appEvents } from '../../../core/EventBus';
import { currentPresenceStatus, sessionManager, type PresenceStatus } from '../../../core/SessionManager';
import { CustomStatusEditor } from '../../CustomStatusModal';
import { setSurfaceVisible } from '../../../utils/surfaceVisibility';
import { customStatusLabel } from '../../../utils/presenceTag';
import type { TranslationKey } from '../../../i18n';
import { lockedBlock } from '../../../utils/desktopOnly';
import { mountOwnIdentitySessions, renderOwnIdentitySessions } from '../../OwnIdentitySessions';
import { GameLibrarySettings } from '../GameLibrarySettings';

const PRESENCE_OPTIONS: ReadonlyArray<{ status: PresenceStatus; icon: string; label: TranslationKey; description: TranslationKey }> = [
  { status: 'online', icon: 'circle', label: 'main.statusOnline', description: 'settings.presenceOnlineDesc' },
  { status: 'brb', icon: 'schedule', label: 'main.statusBrb', description: 'settings.presenceBrbDesc' },
  { status: 'invisible', icon: 'visibility_off', label: 'main.statusInvisible', description: 'settings.appearOfflineHint' },
];

export class AccountTab {
  private detachEmojiPicker: (() => void) | null = null;
  private detachPresenceSync: (() => void) | null = null;
  private detachIdentitySessions: (() => void) | null = null;
  /** Games added by hand (#675); detection only runs on Windows. */
  private gameLibrary: GameLibrarySettings | null = null;
  /**
   * The custom status editor opens inline, under the status cards. Opening it
   * as a second modal replaced the Settings card with a smaller one, which
   * read as one window blinking into another.
   */
  private customEditor: CustomStatusEditor | null = null;

  /**
   * The custom status card: picks the saved status, or opens the editor when
   * there is none. Its edit action is a corner icon inside the card, so the
   * four status cards keep the same size.
   */
  private renderCustomCard(): string {
    return `<div class="presence-custom-card" data-presence-custom>
      <button type="button" class="voice-mode-card input-mode-card" data-presence-custom-select aria-pressed="false">
        <span class="input-mode-card-title"><span class="material-symbols-outlined md-18 presence-menu-icon presence-custom-icon"
          data-presence-custom-icon aria-hidden="true">circle</span>${t('customStatus.title')}</span>
        <span class="input-mode-card-description" data-presence-custom-description></span>
      </button>
      <button type="button" class="presence-custom-edit" data-presence-custom-edit
        aria-expanded="false" aria-controls="settings-custom-status-editor">
        <span class="material-symbols-outlined md-18" aria-hidden="true">edit</span></button>
    </div>`;
  }

  private renderGameLibrary(): string {
    this.gameLibrary?.destroy();
    this.gameLibrary = new GameLibrarySettings();
    return this.gameLibrary.renderHtml().toString();
  }

  /** The account and the one file that carries it: exporting it, and restoring this same account from it. */
  private renderIdentitySection(): string {
    const ready = connectionStore.hasIdentity && !connectionStore.guest;
    return renderSettingsSection({
      id: 'identity',
      label: t('identity.sectionTitle'),
      icon: 'manage_accounts',
      description: connectionStore.guest ? t('identity.guestHint') : ready ? t('identity.sectionReady') : t('identity.sectionMissing'),
      content: html`
        ${renderSettingsCard({
          icon: 'fingerprint',
          title: t('identity.clientIdLabel'),
          description: html`<span class="identity-key-text">${connectionStore.clientId || '—'}</span>
            <span class="identity-key-label">${t('identity.publicKeyLabel')}</span>
            <span class="identity-key-text">${connectionStore.publicKey || '—'}</span>`,
        })}
        ${renderSettingsCard({
          icon: 'download',
          title: t('identity.exportTitle'),
          description: t('identity.exportCardHint'),
          control: html`<button type="button" id="btn-export-identity" class="btn btn-secondary"${ready ? null : html` disabled`}>
            <span class="material-symbols-outlined md-16" aria-hidden="true">download</span>${t('identity.exportAction')}</button>`,
        })}
        ${renderSettingsCard({
          icon: 'settings_backup_restore',
          title: t('identity.restoreTitle'),
          description: t('identity.restoreCardHint'),
          control: html`<button type="button" id="btn-restore-identity" class="btn btn-secondary">
            <span class="material-symbols-outlined md-16" aria-hidden="true">settings_backup_restore</span>${t('identity.restoreAction')}</button>`,
        })}`,
    }).toString();
  }

  private openCustomEditor(container: HTMLElement): void {
    const host = container.querySelector<HTMLElement>('[data-presence-custom-editor]');
    if (!host) return;
    if (this.customEditor) {
      this.customEditor.focus();
      return;
    }
    const editor = new CustomStatusEditor({
      idPrefix: 'settings-custom-status',
      onClose: () => this.closeCustomEditor(container),
    });
    this.customEditor = editor;
    host.innerHTML = editor.renderHtml();
    editor.mount(host);
    setSurfaceVisible(host, true, 'panel');
    container.querySelector('[data-presence-custom-edit]')?.setAttribute('aria-expanded', 'true');
    editor.focus();
  }

  private closeCustomEditor(container: HTMLElement, restoreFocus = true): void {
    const editor = this.customEditor;
    if (!editor) return;
    this.customEditor = null;
    editor.destroy();
    const host = container.querySelector<HTMLElement>('[data-presence-custom-editor]');
    const edit = container.querySelector<HTMLElement>('[data-presence-custom-edit]');
    edit?.setAttribute('aria-expanded', 'false');
    if (host) {
      // The form stays painted while it slides away, then is dropped.
      setSurfaceVisible(host, false, 'panel', undefined, () => { if (!this.customEditor) host.innerHTML = ''; });
    }
    if (restoreFocus && edit?.isConnected) edit.focus({ preventScroll: true });
  }

  /** Reflects the saved custom status in place, keeping focus on whatever was clicked. */
  private syncCustomCard(container: HTMLElement): void {
    const saved = settingsStore.customStatus;
    container.querySelector('[data-presence-custom-select]')?.setAttribute('aria-pressed', String(currentPresenceStatus() === 'custom'));
    const icon = container.querySelector<HTMLElement>('[data-presence-custom-icon]');
    if (icon) icon.style.color = saved?.color ?? '';
    const description = container.querySelector('[data-presence-custom-description]');
    if (description) description.textContent = saved ? customStatusLabel(saved) : t('customStatus.cardHint');
    const edit = container.querySelector<HTMLElement>('[data-presence-custom-edit]');
    if (edit) {
      const label = t(saved ? 'customStatus.edit' : 'customStatus.set');
      edit.setAttribute('aria-label', label);
      edit.title = label;
    }
  }

  public renderHtml(): string {
    return `
      <div class="settings-intro">
        ${t('settings.accountIntro')}
      </div>
      <!-- Nickname & Profile -->
      <div data-settings-section="profile" data-settings-label="${escapeHtml(t('settings.tabAccount'))}" class="settings-profile-card">
        <button type="button" id="settings-avatar-wrapper" class="settings-avatar-wrapper" title="${t('settings.avatarTitle')}">
          <img id="settings-avatar-preview" class="settings-avatar-img" src="${connectionStore.savedAvatarBase64 ? getAvatarUrl(connectionStore.savedAvatarBase64) : getAvatarUrl(serverStore.currentUser?.avatarUrl)}" alt="Avatar" data-fallback="avatar">
          <div class="settings-avatar-overlay">
            <span class="material-symbols-outlined md-20" aria-hidden="true">photo_camera</span>
          </div>
        </button>
        <div class="settings-profile-fields">
          <div class="form-group">
            <label for="settings-nickname-input">${t('connection.nicknameLabel')}</label>
            <div class="settings-folder-row">
              <div class="input-with-emoji-container">
                <input id="settings-nickname-input" type="text" value="${escapeHtml(connectionStore.savedNickname || serverStore.currentUser?.nickname || '')}" maxlength="32">
                <button type="button" id="btn-emoji-nickname" class="btn-input-emoji" title="${t('chat.emojiPickerTitle')}">
                  <span class="material-symbols-outlined md-18" aria-hidden="true">mood</span>
                </button>
              </div>
              <button id="btn-save-nickname" class="btn btn-secondary">${t('common.save')}</button>
            </div>
          </div>
        </div>
      </div>

      <!-- Status: online, "Volto já" or invisible (#561, user-brb) -->
      <div data-settings-section="visibility" data-settings-label="${escapeHtml(t('settings.appearOfflineSection'))}" class="settings-group">
        <label class="settings-group-title" id="settings-presence-label">
          <span class="material-symbols-outlined md-16" aria-hidden="true">radio_button_checked</span>
          ${t('settings.appearOfflineSection')}
        </label>
        <div class="input-mode-cards presence-cards" role="group" aria-labelledby="settings-presence-label">
          ${PRESENCE_OPTIONS.map(({ status, icon, label, description }) => `
          <button type="button" class="voice-mode-card input-mode-card" data-presence="${status}" aria-pressed="${currentPresenceStatus() === status}">
            <span class="input-mode-card-title"><span class="material-symbols-outlined md-18 presence-menu-icon presence-menu-icon--${status}" aria-hidden="true">${icon}</span>${t(label)}</span>
            <span class="input-mode-card-description">${t(description)}</span>
          </button>`).join('')}
          ${this.renderCustomCard()}
        </div>
        <div class="presence-custom-editor" id="settings-custom-status-editor" data-presence-custom-editor
          role="region" aria-label="${escapeHtml(t('customStatus.title'))}" hidden></div>
      </div>

      <!-- Game activity (#675); detecting games needs the desktop (#858) -->
      ${lockedBlock('gamePresence', 'gamePresence', `<div data-settings-section="game-activity" data-settings-label="${escapeHtml(t('settings.gameActivitySection'))}" class="settings-group">
        <label class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">sports_esports</span>
          ${t('settings.gameActivitySection')}
        </label>
        <div class="settings-card settings-card-item">
          <div class="settings-card-info">
            <div class="settings-card-title" id="game-activity-label">${t('settings.gameActivityLabel')}</div>
            <div class="settings-card-desc" id="game-activity-hint">${t('settings.gameActivityHint')}</div>
          </div>
          ${renderSwitch({ id: 'toggle-game-activity', labelledBy: 'game-activity-label', describedBy: 'game-activity-hint', checked: settingsStore.shareGameActivity })}
        </div>
        ${window.api?.platform === 'win32' ? `
        <div class="settings-card settings-card-item">
          <div class="settings-card-info">
            <div class="settings-card-title" id="game-share-suggestion-label">${t('settings.gameShareSuggestionLabel')}</div>
            <div class="settings-card-desc" id="game-share-suggestion-hint">${t('settings.gameShareSuggestionHint')}</div>
          </div>
          ${renderSwitch({ id: 'toggle-game-share-suggestion', labelledBy: 'game-share-suggestion-label', describedBy: 'game-share-suggestion-hint', checked: settingsStore.suggestGameShare })}
        </div>
        ${this.renderGameLibrary()}` : ''}
      </div>`)}

      <div data-settings-section="connections" data-settings-label="${escapeHtml(t('settings.connectionsSection'))}" class="settings-group">
        <label class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">hub</span>
          ${t('settings.connectionsSection')}
        </label>
        <div class="settings-card settings-card-item">
          <div class="settings-card-info">
            <div class="settings-card-title" id="auto-connect-servers-label">${t('settings.autoConnectServersLabel')}</div>
            <div class="settings-card-desc" id="auto-connect-servers-hint">${t('settings.autoConnectServersHint')}</div>
          </div>
          ${renderSwitch({ id: 'toggle-auto-connect-servers', labelledBy: 'auto-connect-servers-label', describedBy: 'auto-connect-servers-hint', checked: settingsStore.autoConnectServers })}
        </div>
      </div>

      ${dmStore.available ? `
      <div data-settings-section="direct-messages" data-settings-label="${escapeHtml(t('settings.dmSection'))}" class="settings-group">
        <label class="settings-group-title" for="select-dm-max-file">
          <span class="material-symbols-outlined md-16" aria-hidden="true">forum</span>
          ${t('settings.dmSection')}
        </label>
        <div class="settings-card settings-card-item">
          <div class="settings-card-info">
            <div class="settings-card-title">${t('settings.dmMaxFileLabel')}</div>
            <div class="settings-card-desc">${t('settings.dmMaxFileHint')}</div>
          </div>
          <select id="select-dm-max-file" class="settings-card-select">
            ${DM_MAX_FILE_BYTES_OPTIONS.map((bytes) =>
              `<option value="${bytes}" ${bytes === dmStore.snapshot.settings.maxFileBytes ? 'selected' : ''}>${formatBytes(bytes)}</option>`
            ).join('')}
          </select>
        </div>
      </div>
      ` : ''}

      <!-- Language (#16) -->
      <div data-settings-section="language" data-settings-label="${escapeHtml(t('settings.languageSection'))}" class="settings-group">
        <div class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">language</span>
          ${t('settings.languageSection')}
        </div>
        ${renderChoiceCards<SupportedLanguage>({
          id: 'language-choice', label: t('settings.languageSection'), attribute: 'data-language', selected: getLanguage(),
          choices: SUPPORTED_LANGUAGES.map(({ code, label }) => ({ value: code, title: label })),
        })}
        <small class="settings-group-desc">
          ${t('settings.languageHint')}
        </small>
      </div>

      ${this.renderIdentitySection()}
      ${renderOwnIdentitySessions()}
    `;
  }

  public attachEvents(
    container: HTMLElement,
    callbacks: {
      onSaveNickname: (name: string) => Promise<void>;
      onAvatarChanged: (base64: string) => Promise<void>;
      onReloadModal: () => void;
      showError: (msg: string) => void;
      onPresenceChanged?: (status: PresenceStatus) => void;
      /** Either game setting changed: detection and what servers see follow both. */
      onGameActivityChanged?: () => void;
      onDevicesCounted?: (count: number | null) => void;
    }
  ): void {
    const inputNickname = container.querySelector<HTMLInputElement>('#settings-nickname-input');
    const btnSaveNickname = container.querySelector<HTMLButtonElement>('#btn-save-nickname');
    const languageChoice = container.querySelector<HTMLElement>('#language-choice');
    const avatarWrapper = container.querySelector<HTMLElement>('#settings-avatar-wrapper');
    const btnExportIdentity = container.querySelector<HTMLButtonElement>('#btn-export-identity');
    const btnRestoreIdentity = container.querySelector<HTMLButtonElement>('#btn-restore-identity');
    this.detachIdentitySessions?.();
    this.detachIdentitySessions = mountOwnIdentitySessions(container, callbacks.onDevicesCounted);
    this.gameLibrary?.mount(container);

    const btnEmojiNickname = container.querySelector<HTMLElement>('#btn-emoji-nickname');
    if (btnEmojiNickname && inputNickname) {
      this.detachEmojiPicker = attachInputEmojiPicker(inputNickname, btnEmojiNickname);
    }

    let savedNick = normalizeNickname(inputNickname?.value ?? '');
    const syncSaveNickname = () => {
      if (btnSaveNickname) btnSaveNickname.disabled = normalizeNickname(inputNickname?.value ?? '') === savedNick;
    };
    syncSaveNickname();
    inputNickname?.addEventListener('input', syncSaveNickname);

    btnSaveNickname?.addEventListener('click', async () => {
      // Checked before anything is applied: the name is saved locally and synced
      // to the other devices, so a refused one would break every next connection.
      const nextNick = normalizeNickname(inputNickname?.value ?? '');
      const error = nicknameError(nextNick);
      if (error) {
        callbacks.showError(error);
        return;
      }
      await callbacks.onSaveNickname(nextNick);
      savedNick = nextNick;
      syncSaveNickname();
    });

    avatarWrapper?.addEventListener('click', async () => {
      const croppedBase64 = await pickAndCropImage(avatarWrapper);
      if (croppedBase64) {
        await callbacks.onAvatarChanged(croppedBase64);
        const preview = container.querySelector<HTMLImageElement>('#settings-avatar-preview');
        if (preview) preview.src = croppedBase64;
      }
    });

    languageChoice?.addEventListener('click', async (event) => {
      const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-language]') : null;
      const newLang = SUPPORTED_LANGUAGES.find(({ code }) => code === card?.dataset.language)?.code;
      if (!newLang || newLang === getLanguage()) return;
      setLanguage(newLang);
      if (window.api?.setLanguage) {
        await window.api.setLanguage(newLang);
      }
      callbacks.onReloadModal();
    });

    // Status cards: online, "Volto já", custom or invisible (#561, user-brb, custom-status).
    const presenceCards = [...container.querySelectorAll<HTMLButtonElement>('[data-presence]')];
    const syncPresenceCards = () => {
      const current = currentPresenceStatus();
      for (const card of presenceCards) card.setAttribute('aria-pressed', String(card.dataset.presence === current));
      this.syncCustomCard(container);
    };
    syncPresenceCards();
    for (const card of presenceCards) {
      card.addEventListener('click', () => {
        const status = PRESENCE_OPTIONS.find(option => option.status === card.dataset.presence)?.status;
        if (!status) return;
        callbacks.onPresenceChanged?.(status);
        syncPresenceCards();
      });
    }
    // Picks the saved custom status, or opens the editor when there is none yet.
    container.querySelector('.presence-cards')?.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-presence-custom-edit]')) {
        if (this.customEditor) this.closeCustomEditor(container);
        else this.openCustomEditor(container);
        return;
      }
      if (!target?.closest('[data-presence-custom-select]')) return;
      if (settingsStore.customStatus) callbacks.onPresenceChanged?.('custom');
      else this.openCustomEditor(container);
    });
    // Another device or the user card's menu may change it while this is open.
    this.detachPresenceSync?.();
    this.detachPresenceSync = appEvents.on('settings.updated', syncPresenceCards);

    const toggleGameActivity = container.querySelector<HTMLInputElement>('#toggle-game-activity');
    toggleGameActivity?.addEventListener('change', () => {
      settingsStore.shareGameActivity = toggleGameActivity.checked;
      settingsStore.save();
      callbacks.onGameActivityChanged?.();
    });

    const toggleGameShareSuggestion = container.querySelector<HTMLInputElement>('#toggle-game-share-suggestion');
    toggleGameShareSuggestion?.addEventListener('change', () => {
      settingsStore.suggestGameShare = toggleGameShareSuggestion.checked;
      settingsStore.save();
      callbacks.onGameActivityChanged?.();
    });

    const toggleAutoConnect = container.querySelector<HTMLInputElement>('#toggle-auto-connect-servers');
    toggleAutoConnect?.addEventListener('change', () => {
      settingsStore.autoConnectServers = toggleAutoConnect.checked;
      settingsStore.save();
    });

    const selectDmMaxFile = container.querySelector<HTMLSelectElement>('#select-dm-max-file');
    selectDmMaxFile?.addEventListener('change', async () => {
      const previous = dmStore.snapshot.settings.maxFileBytes;
      const failure = await dmStore.updateMaxFileBytes(Number(selectDmMaxFile.value));
      if (failure) {
        selectDmMaxFile.value = String(previous);
        callbacks.showError(t('dm.errorGeneric'));
      }
    });

    btnExportIdentity?.addEventListener('click', async () => {
      await showIdentityExportDialog();
    });

    btnRestoreIdentity?.addEventListener('click', async () => {
      // The settings reopen with what was restored: saved servers, profile and preferences.
      if (await showIdentityRestoreDialog()) callbacks.onReloadModal();
    });
  }

  public cleanup(): void {
    this.detachIdentitySessions?.();
    this.detachIdentitySessions = null;
    this.gameLibrary?.destroy();
    this.gameLibrary = null;
    this.customEditor?.destroy();
    this.customEditor = null;
    this.detachEmojiPicker?.();
    this.detachEmojiPicker = null;
    this.detachPresenceSync?.();
    this.detachPresenceSync = null;
  }
}
