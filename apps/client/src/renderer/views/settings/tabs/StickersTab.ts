import { settingsStore } from '../../../stores/settingsStore';
import { stickerService } from '../../../core/StickerService';
import { t, tCount } from '../../../i18n';
import { escapeHtml } from '../../../utils/html';
import { mediaFolderLabel, mediaSourceButton } from '../../../platform/mediaFolders';
import { setButtonLoading } from '../../../utils/buttonLoading';

/**
 * Sticker folder settings (#356). Mirrors SoundboardTab: the folder is picked
 * from inside the emoji picker too, but having it here is what makes it
 * discoverable alongside every other app-level setting.
 */
export class StickersTab {
  public renderHtml(): string {
    const source = mediaSourceButton('stickers', t('emojiPicker.chooseFolder'));
    return `
      <div class="settings-group" data-settings-section="sticker-folder" data-settings-label="${escapeHtml(t('settings.stickerFolder'))}">
        <div class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">mood</span>
          ${t('settings.stickersSection')}
        </div>
        <div class="settings-folder-row">
          <input id="input-stickers-path" type="text" readonly value="${escapeHtml(mediaFolderLabel(settingsStore.stickersFolderPath || ''))}" placeholder="${t('settings.noFolderPlaceholder')}" aria-label="${escapeHtml(t('settings.stickerFolder'))}">
          <button type="button" id="btn-refresh-stickers" class="btn btn-secondary" title="${t('emojiPicker.refresh')}">
            <span class="material-symbols-outlined md-14" aria-hidden="true">refresh</span>
          </button>
          <button type="button" id="btn-select-stickers-folder" class="btn btn-secondary">
            <span class="material-symbols-outlined md-14" aria-hidden="true">${source.icon}</span>
            ${source.label}
          </button>
        </div>
        <div class="settings-card-desc" id="stickers-folder-info">
          ${this.folderInfo()}
        </div>
        <p class="settings-group-desc">${t('settings.stickersHint')}</p>
      </div>
    `;
  }

  private folderInfo(): string {
    if (!settingsStore.stickersFolderPath) return t('settings.stickersFormats');
    if (stickerService.didListingFail()) return t('emojiPicker.folderUnavailableTitle');
    return tCount('emojiPicker.stickersFound', stickerService.getStickers().length);
  }

  public attachEvents(container: HTMLElement): void {
    const inputPath = container.querySelector<HTMLInputElement>('#input-stickers-path');
    const btnSelectFolder = container.querySelector<HTMLButtonElement>('#btn-select-stickers-folder');
    const btnRefresh = container.querySelector<HTMLButtonElement>('#btn-refresh-stickers');
    let pickingFolder = false;

    const updateInfo = () => {
      const info = container.querySelector<HTMLElement>('#stickers-folder-info');
      if (info) info.textContent = this.folderInfo();
    };

    const handlePickFolder = async () => {
      if (!window.api?.selectStickersFolder || pickingFolder) return;
      pickingFolder = true;
      setButtonLoading(btnSelectFolder, true);
      if (inputPath) inputPath.disabled = true;
      try {
        const folder = await window.api.selectStickersFolder();
        if (!folder) return;
        settingsStore.stickersFolderPath = folder;
        settingsStore.save();
        if (inputPath) inputPath.value = mediaFolderLabel(folder);
        await stickerService.loadStickers(true);
        updateInfo();
      } finally {
        pickingFolder = false;
        setButtonLoading(btnSelectFolder, false);
        if (inputPath) inputPath.disabled = false;
      }
    };

    btnSelectFolder?.addEventListener('click', handlePickFolder);
    inputPath?.addEventListener('click', handlePickFolder);

    btnRefresh?.addEventListener('click', () => {
      void stickerService.loadStickers(true).then(updateInfo);
    });

    // The folder can change on disk while the app runs, so the count shown here
    // is refreshed as soon as the tab is rendered rather than trusting a cache.
    void stickerService.loadStickers(true).then(updateInfo);
  }
}
