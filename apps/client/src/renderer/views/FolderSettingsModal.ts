import { t } from '../i18n';
import { DEFAULT_FOLDER_COLOR, FOLDER_SWATCHES } from '@monky/client-core';
import { connectionStore } from '../stores/connectionStore';
import { bindColorSwatches, renderColorSwatch, selectColorSwatch } from '../utils/formControls';
import { escapeHtml } from '../utils/html';
import { openModal, type ModalShell } from '../utils/modalShell';
import { normalizeHexColor } from '../utils/colors';
import { ColorPicker } from './ColorPicker';

/**
 * Name and colour of a server folder on the rail. Edits apply on "Done";
 * closing any other way discards them.
 */
export class FolderSettingsModal {
  private shell: ModalShell | null = null;
  private root: HTMLElement | null = null;
  private readonly colorPicker = new ColorPicker({ id: 'folder-settings-custom-color', label: 'folderSettings.customColor', presets: FOLDER_SWATCHES });
  private folderId: string | null = null;
  private color: string = DEFAULT_FOLDER_COLOR;

  public open(folderId: string, returnFocus?: HTMLElement | null): void {
    const folder = connectionStore.findFolder(folderId);
    if (!folder) return;
    this.close();
    this.folderId = folderId;
    this.color = folder.color ?? DEFAULT_FOLDER_COLOR;
    const shell = openModal({
      card: `<div class="modal-card modal-sheet folder-settings-modal" aria-labelledby="folder-settings-title">
      <div class="modal-header">
        <div class="modal-title" id="folder-settings-title">${t('folderSettings.title')}</div>
        <button type="button" class="modal-close-btn" data-folder-settings-cancel data-modal-close aria-label="${escapeHtml(t('common.close'))}">&times;</button>
      </div>
      <form class="folder-settings-form" novalidate>
        <div class="form-group">
          <label for="folder-settings-name">${t('folderSettings.nameLabel')}</label>
          <input id="folder-settings-name" type="text" autocomplete="off" maxlength="100"
            placeholder="${escapeHtml(t('folderSettings.namePlaceholder'))}" value="${escapeHtml(folder.name)}">
        </div>
        <div class="form-group">
          <span class="folder-settings-label" id="folder-settings-color-label">${t('folderSettings.colorLabel')}</span>
          <div class="folder-settings-colors">
            <div class="folder-settings-swatches" role="radiogroup" aria-labelledby="folder-settings-color-label">
              ${renderColorSwatch({ color: DEFAULT_FOLDER_COLOR, label: t('folderSettings.defaultColor'), large: true })}
              <div class="folder-settings-grid">
                ${FOLDER_SWATCHES.map((color) => String(renderColorSwatch({ color, label: t('folderSettings.swatch', { color: color.toUpperCase() }) }))).join('')}
              </div>
            </div>
            <div class="folder-settings-custom">${this.colorPicker.renderHtml(this.color)}</div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="submit" class="btn btn-primary folder-settings-done" data-folder-settings-done>${t('folderSettings.done')}</button>
        </div>
      </form>
    </div>`,
      // Opened from a menu that is gone by now: focus goes back to the folder itself.
      returnFocus: returnFocus ?? document.activeElement,
      initialFocus: '#folder-settings-name',
      onClose: () => {
        if (this.shell !== shell) return;
        this.colorPicker.cleanup();
        this.shell = null;
        this.root = null;
        this.folderId = null;
      },
    });
    this.shell = shell;
    this.root = shell.card;
    this.bind(shell.card, shell.signal);
    this.renderSelection();
  }

  public close(): void {
    this.shell?.close('api');
  }

  private bind(root: HTMLElement, signal: AbortSignal): void {
    const options = { signal };
    const swatches = root.querySelector<HTMLElement>('.folder-settings-swatches');
    if (swatches) bindColorSwatches(swatches, (color) => this.setColor(color), signal);
    this.colorPicker.attachEvents(root, (color) => this.setColor(color, false));
    root.querySelector('form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      this.save();
    }, options);
  }

  private setColor(value: string, syncPicker = true): void {
    const color = normalizeHexColor(value);
    if (!color) return;
    this.color = color;
    if (syncPicker) this.colorPicker.setValue(color);
    this.renderSelection();
  }

  private renderSelection(): void {
    const root = this.root;
    if (!root) return;
    // A custom colour leaves no swatch selected.
    const matched = selectColorSwatch(root, this.color);
    root.querySelector<HTMLElement>('.folder-settings-custom')?.classList.toggle('selected', !matched);
  }

  private save(): void {
    const folderId = this.folderId;
    const name = this.root?.querySelector<HTMLInputElement>('#folder-settings-name')?.value ?? '';
    if (folderId) connectionStore.updateFolder(folderId, { name, color: this.color });
    this.close();
  }
}

export const folderSettingsModal = new FolderSettingsModal();
