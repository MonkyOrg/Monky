import { settingsStore } from '../../../stores/settingsStore';
import { soundboardService, SoundItem } from '../../../core/SoundboardService';
import { t, tCount, tTouch } from '../../../i18n';
import { platformSupports } from '../../../platform/capabilities';
import { isDesktopOnly, lockedAttributes, lockedBadge } from '../../../utils/desktopOnly';
import { mediaFolderLabel, mediaSourceButton } from '../../../platform/mediaFolders';
import { escapeHtml } from '../../../utils/html';
import { FavoriteListMotion, type FavoriteMotionKind } from '../../../utils/favoriteMotion';
import { appEvents } from '../../../core/EventBus';
import { favoritesStore, soundFavoriteKey } from '../../../stores/favoritesStore';
import { clientLog } from '../../../core/ClientLogService';
import { visibleSounds } from '../../../core/SoundboardLibrary';
import { renderFavoriteToggle, renderFavoritesFilter, updateFavoritesFilter } from '../../FavoritesControls';
import { showAlert } from '../../Dialog';
import { renderSwitch } from '../../../utils/formControls';
import { setButtonLoading } from '../../../utils/buttonLoading';
import type { SoundboardDownloadAvailability } from '@monky/shared';
import { renderLoadingError, renderLoadingSkeleton } from '../../../utils/loadingSkeleton';
import { bindSoundboardLimiterControls, renderSoundboardLimiterControls } from '../../SoundboardLimiterControls';
import { bindSoundboardVolumeSlider } from '../../SoundboardSettings';
import { clearSoundShortcut, openSoundShortcutDialog } from '../../SoundboardShortcutDialog';

export class SoundboardTab {
  private searchQuery: string = '';
  private unbindSounds: (() => void) | null = null;
  private unbindLoading: (() => void) | null = null;
  private unbindSettings: (() => void) | null = null;
  private unbindFolderControls: (() => void) | null = null;
  private folderContainer: HTMLElement | null = null;
  private folderCheckGeneration = 0;
  private favoritesOnly = false;
  private pickingFolder = false;
  private readonly favoriteMotion = new FavoriteListMotion();

  public cleanup(): void {
    this.unbindSounds?.();
    this.unbindSounds = null;
    this.unbindLoading?.();
    this.unbindLoading = null;
    this.unbindSettings?.();
    this.unbindSettings = null;
    this.unbindFolderControls?.();
    this.unbindFolderControls = null;
    this.folderContainer = null;
    this.folderCheckGeneration++;
    this.favoriteMotion.cancel();
  }

  public renderHtml(): string {
    this.favoriteMotion.cancel();
    return `
      <div class="settings-group" data-settings-section="sound-folder" data-settings-label="${escapeHtml(t('settings.soundFolder'))}">
        <div class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">music_note</span>
          ${t('settings.soundboardSection')}
        </div>
        <div class="settings-folder-row">
          <input id="input-soundboard-path" type="text" readonly value="${escapeHtml(mediaFolderLabel(settingsStore.soundboardFolderPath || ''))}" placeholder="${t('settings.noFolderPlaceholder')}" aria-label="${escapeHtml(t('settings.soundFolder'))}">
          <button type="button" id="btn-select-soundboard-folder" class="btn btn-secondary">
            <span class="material-symbols-outlined md-14" aria-hidden="true">${this.folderSource().icon}</span>
            ${this.folderSource().label}
          </button>
        </div>
        <div class="settings-card-desc" id="soundboard-folder-info">
          ${this.folderSummary()}
        </div>
        <p id="soundboard-download-folder-status" role="status" aria-live="polite" class="settings-group-desc" hidden></p>
        <button type="button" id="btn-confirm-soundboard-folder" class="btn btn-secondary settings-folder-confirm"${lockedAttributes('botSoundDownloads', 'botSounds')} hidden>
          ${t('soundboard.confirmFolder')}${lockedBadge('botSoundDownloads')}
        </button>
      </div>

      <div class="settings-group" data-settings-section="soundboard-volume" data-settings-label="${escapeHtml(t('settings.soundboardVolume'))}">
        <div class="settings-card settings-card-stack">
          <div class="settings-card-row">
            <span class="settings-card-title" id="soundboard-vol-label">
              <span class="material-symbols-outlined md-16" aria-hidden="true">volume_up</span>
              ${t('settings.soundboardVolume')}
            </span>
            <span class="settings-card-value" id="soundboard-vol-val">${settingsStore.soundboardVolume}%</span>
          </div>
          <input id="slider-soundboard-vol" aria-labelledby="soundboard-vol-label" class="sb-slider" type="range" min="0" max="100" value="${settingsStore.soundboardVolume}" style="--slider-progress: ${settingsStore.soundboardVolume}%;">
          <div class="settings-card-desc">
            ${t('settings.soundboardVolumeDesc')}
          </div>
        </div>
        <div class="settings-card">
          <div class="settings-card-info">
            <label class="settings-card-title" for="checkbox-soundboard-mute">
              <span class="material-symbols-outlined md-16" aria-hidden="true">volume_off</span>
              ${t('settings.soundboardMute')}
            </label>
            <div class="settings-card-desc">
              ${t('settings.soundboardMuteDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-soundboard-mute', label: t('settings.soundboardMute'), checked: settingsStore.soundboardMuted })}
        </div>
        <div class="settings-card settings-card-stack" data-settings-section="soundboard-limiter" data-settings-label="${escapeHtml(t('settings.soundboardLimiter'))}">
          ${renderSoundboardLimiterControls('soundboard')}
        </div>
      </div>

      <!-- Soundboard shortcuts are global: the desktop's, locked elsewhere (#858). -->
      <div class="settings-group" data-settings-section="soundboard-shortcuts" data-settings-label="${escapeHtml(t('soundboard.shortcut'))}">
        <div class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">keyboard</span>
          ${t('soundboard.shortcut')}
          ${lockedBadge('globalShortcuts')}
        </div>
        <div class="settings-group-desc">
          ${tTouch('soundboard.footerHint')}
        </div>
        <!-- Outside the list it filters: re-rendering the list never replaces the field being typed in. -->
        <div id="sb-shortcuts-controls" class="settings-group-list" ${this.showsControls() ? '' : 'hidden'}>
          ${renderFavoritesFilter('sb-settings-filter', this.favoritesOnly)}
          <div id="sb-shortcuts-search" class="search-field" ${this.showsSearch() ? '' : 'hidden'}>
            <span class="material-symbols-outlined md-18 search-field-icon" aria-hidden="true">search</span>
            <input
              id="sb-shortcuts-search-input"
              class="search-field-input"
              type="text"
              placeholder="${t('soundboard.searchPlaceholder')}"
              aria-label="${t('soundboard.searchPlaceholder')}"
              value="${escapeHtml(this.searchQuery)}"
            />
          </div>
        </div>
        <div id="soundboard-shortcuts-table-container">
          ${this.renderShortcutsTable()}
        </div>
      </div>
    `;
  }

  /** The filter and the search apply to a loaded, non-empty library. */
  private showsControls(): boolean {
    return soundboardService.getLoadStatus() === 'ready' && soundboardService.getSounds().length > 0;
  }

  /** A short list needs no search, unless one is already typed. */
  private showsSearch(): boolean {
    return soundboardService.getSounds().length > 3 || this.searchQuery !== '';
  }

  public renderShortcutsTable(): string {
    const status = soundboardService.getLoadStatus();
    if (status === 'loading') return renderLoadingSkeleton('lines', 4);
    if (status === 'error') return renderLoadingError(t('soundboard.loadFailed'));
    const sounds = soundboardService.getSounds();
    if (sounds.length === 0) {
      return `
        <div class="settings-card settings-group-empty favorite-motion-empty">
          ${t('soundboard.noAudioFilesTitle')}
        </div>
      `;
    }

    const filteredSounds = visibleSounds(sounds, this.searchQuery, this.favoritesOnly);

    if (this.favoritesOnly && !sounds.some(sound => favoritesStore.isSoundFavorite(sound.filePath))) {
      return `
        <div class="favorites-empty" role="status">
          <strong>${t('favorites.emptySoundsTitle')}</strong>
          <span>${t('favorites.emptySoundsDescription')}</span>
          <button type="button" id="sb-settings-show-all" class="btn btn-secondary">${t('favorites.showAll')}</button>
        </div>`;
    }

    if (filteredSounds.length === 0) {
      return `
        <div class="settings-card settings-group-empty favorite-motion-empty">
          ${t('soundboard.noSearchResultsTitle')}
        </div>
      `;
    }

    const rows = filteredSounds.map((sound: SoundItem) => {
      const shortcut = settingsStore.soundboardShortcuts[sound.name];
      const displayKey = shortcut ? shortcut.display : '—';
      const hasShortcut = Boolean(shortcut);

      return `
        <div class="settings-card settings-card-item sb-shortcut-row" data-soundname="${escapeHtml(sound.name)}">
          <span class="settings-card-title settings-card-title-fill">${escapeHtml(sound.name)}</span>
          <div class="settings-card-control">
            ${renderFavoriteToggle(soundFavoriteKey(sound.filePath), sound.name, favoritesStore.isSoundFavorite(sound.filePath))}
            <span class="settings-key-badge sb-keybind-badge ${hasShortcut ? 'has-key' : ''}">
              ${escapeHtml(displayKey)}
            </span>
            <button type="button" class="btn-bind-shortcut btn btn-secondary" data-sound-name="${escapeHtml(sound.name)}"${lockedAttributes('globalShortcuts', 'soundboardShortcuts')} title="${hasShortcut ? t('soundboard.keybindTitle') : t('soundboard.addShortcut')}">
              ${hasShortcut ? t('soundboard.keybindTitle') : t('soundboard.addShortcut')}
            </button>
            ${hasShortcut ? `
              <button type="button" class="btn-clear-shortcut btn btn-icon settings-key-clear" data-sound-name="${escapeHtml(sound.name)}"${lockedAttributes('globalShortcuts', 'soundboardShortcuts')} title="${t('soundboard.removeShortcut')}">
                <span class="material-symbols-outlined md-14" aria-hidden="true">close</span>
              </button>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="settings-group-list sb-shortcuts-list">${rows}</div>
    `;
  }

  private folderSource(): { icon: string; label: string } {
    return mediaSourceButton('soundboard', t('soundboard.chooseFolder'));
  }

  private folderSummary(): string {
    if (!settingsStore.soundboardFolderPath) return t('soundboard.formatsBadge');
    const status = soundboardService.getLoadStatus();
    if (status === 'loading') return t('common.loading');
    if (status === 'error') return t('soundboard.loadFailed');
    return tCount('settings.soundsFound', soundboardService.getSounds().length);
  }

  public attachEvents(container: HTMLElement): void {
    this.cleanup();
    this.folderContainer = container;
    this.unbindSounds = appEvents.on('soundboard.sounds_loaded', () => {
      if (!container.isConnected) return;
      const info = container.querySelector('#soundboard-folder-info');
      if (info) info.textContent = this.folderSummary();
      this.refreshTable(container);
      void this.refreshFolderDownloadState(container);
    });
    this.unbindLoading = appEvents.on('soundboard.sounds_loading', () => {
      if (this.folderContainer !== container || !container.isConnected) return;
      const info = container.querySelector('#soundboard-folder-info');
      if (info) info.textContent = t('common.loading');
      this.refreshTable(container);
    });
    const inputPath = container.querySelector<HTMLInputElement>('#input-soundboard-path');
    const btnSelectFolder = container.querySelector<HTMLButtonElement>('#btn-select-soundboard-folder');
    const btnConfirmFolder = container.querySelector<HTMLButtonElement>('#btn-confirm-soundboard-folder');
    const sliderVol = container.querySelector<HTMLInputElement>('#slider-soundboard-vol');
    const volVal = container.querySelector<HTMLElement>('#soundboard-vol-val');
    const checkboxMute = container.querySelector<HTMLInputElement>('#checkbox-soundboard-mute');
    const unbindLimiter = bindSoundboardLimiterControls(container);
    let observedFolder = settingsStore.soundboardFolderPath;
    this.unbindSettings = appEvents.on('settings.updated', () => {
      if (observedFolder === settingsStore.soundboardFolderPath) return;
      observedFolder = settingsStore.soundboardFolderPath;
      if (inputPath) inputPath.value = mediaFolderLabel(observedFolder);
      void this.refreshFolderDownloadState(container);
    });
    const handlePickFolder = async () => {
      if (this.pickingFolder) return;
      this.setPickingFolder(true);
      setButtonLoading(btnSelectFolder, true);
      try {
        const folder = await soundboardService.selectFolder();
        if (!folder || !container.isConnected) return;
        if (inputPath) inputPath.value = mediaFolderLabel(folder);
        const info = container.querySelector<HTMLElement>('#soundboard-folder-info');
        if (info) {
          info.textContent = this.folderSummary();
        }
        this.refreshTable(container);
      } catch (error: unknown) {
        clientLog.warn('AUDIO', 'Could not select the soundboard settings folder', {
          error: error instanceof Error ? error.message : String(error),
        });
        if (container.isConnected) {
          await showAlert({ title: t('common.error'), message: t('soundboard.chooseFolderFailed'), variant: 'danger' });
        }
      } finally {
        setButtonLoading(btnSelectFolder, false);
        this.setPickingFolder(false);
        if (this.folderContainer) await this.refreshFolderDownloadState(this.folderContainer);
      }
    };
    const handleConfirmFolder = async () => {
      if (this.pickingFolder) return;
      this.setPickingFolder(true);
      setButtonLoading(btnConfirmFolder, true);
      try {
        await soundboardService.confirmConfiguredFolder();
      } catch (error: unknown) {
        clientLog.warn('AUDIO', 'Could not authorize downloads in the configured soundboard folder', {
          error: error instanceof Error ? error.message : String(error),
        });
        if (this.folderContainer === container && container.isConnected) {
          await showAlert({ title: t('common.error'), message: t('soundboard.confirmFolderFailed'), variant: 'danger' });
        }
      } finally {
        setButtonLoading(btnConfirmFolder, false);
        this.setPickingFolder(false);
        if (this.folderContainer) await this.refreshFolderDownloadState(this.folderContainer);
      }
    };

    btnSelectFolder?.addEventListener('click', handlePickFolder);
    inputPath?.addEventListener('click', handlePickFolder);
    btnConfirmFolder?.addEventListener('click', handleConfirmFolder);
    this.unbindFolderControls = () => {
      btnSelectFolder?.removeEventListener('click', handlePickFolder);
      inputPath?.removeEventListener('click', handlePickFolder);
      btnConfirmFolder?.removeEventListener('click', handleConfirmFolder);
      unbindLimiter();
    };
    this.setPickingFolder(this.pickingFolder);
    void this.refreshFolderDownloadState(container);

    bindSoundboardVolumeSlider(sliderVol, volVal);

    checkboxMute?.addEventListener('change', () => {
      settingsStore.soundboardMuted = checkboxMute.checked;
      settingsStore.save();
    });

    container.querySelectorAll<HTMLButtonElement>('#sb-shortcuts-controls [data-favorites-filter]').forEach(button => {
      button.addEventListener('click', () => {
        this.favoritesOnly = button.dataset.favoritesFilter === 'favorites';
        this.refreshTable(container, 'filter');
      });
    });
    const searchInput = container.querySelector<HTMLInputElement>('#sb-shortcuts-search-input');
    searchInput?.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      this.refreshTable(container);
    });

    this.attachShortcutButtons(container);
  }

  private setPickingFolder(picking: boolean): void {
    this.pickingFolder = picking;
    this.folderContainer?.querySelectorAll<HTMLButtonElement>('#btn-select-soundboard-folder, #btn-confirm-soundboard-folder')
      .forEach(button => { button.disabled = picking; });
  }

  private async refreshFolderDownloadState(container: HTMLElement): Promise<void> {
    if (this.folderContainer !== container || !container.isConnected) return;
    const generation = ++this.folderCheckGeneration;
    const folder = settingsStore.soundboardFolderPath;
    const status = container.querySelector<HTMLElement>('#soundboard-download-folder-status');
    const confirm = container.querySelector<HTMLButtonElement>('#btn-confirm-soundboard-folder');
    if (!status || !confirm) return;
    // Bots saving sounds into the folder is the desktop's (#858): its step shows, locked.
    if (folder && isDesktopOnly('botSoundDownloads')) {
      status.hidden = true;
      confirm.hidden = false;
      return;
    }
    if (!folder || !platformSupports('botSoundDownloads') || !window.api?.soundDownloadAvailability) {
      status.hidden = true;
      confirm.hidden = true;
      return;
    }
    let availability: SoundboardDownloadAvailability | null = null;
    try {
      availability = await window.api.soundDownloadAvailability(folder);
    } catch (error: unknown) {
      clientLog.warn('AUDIO', 'Could not check soundboard download authorization', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (generation !== this.folderCheckGeneration || this.folderContainer !== container ||
        !container.isConnected || settingsStore.soundboardFolderPath !== folder) return;
    status.hidden = false;
    status.textContent = t(availability === null ? 'soundboard.downloadFolderCheckFailed'
      : availability === 'ready' ? 'soundboard.downloadFolderReady'
      : availability === 'confirmation_required' ? 'soundboard.downloadFolderNeedsConfirmation' : 'soundboard.downloadFolderUnavailable');
    confirm.hidden = availability !== 'confirmation_required' || !window.api?.confirmSoundboardFolder;
    confirm.disabled = this.pickingFolder;
  }

  public attachShortcutButtons(container: HTMLElement): void {
    const table = container.querySelector('#soundboard-shortcuts-table-container');
    table?.setAttribute('aria-busy', String(soundboardService.getLoadStatus() === 'loading'));
    table?.querySelector('[data-loading-retry]')?.addEventListener('click', () => {
      if (this.folderContainer === container) void soundboardService.loadSounds();
    });
    table?.querySelector('#sb-settings-show-all')?.addEventListener('click', () => {
      this.favoritesOnly = false;
      this.refreshTable(container, 'filter');
      container.querySelector<HTMLButtonElement>('#sb-settings-filter-all')?.focus();
    });
    table?.querySelectorAll<HTMLButtonElement>('.favorite-toggle').forEach(button => {
      button.addEventListener('click', async event => {
        event.preventDefault();
        event.stopPropagation();
        const key = button.dataset.favoriteKey;
        if (!key) return;
        try {
          favoritesStore.toggleSound(key);
          this.refreshTable(container, 'reorder');
        } catch (error: unknown) {
          clientLog.warn('STORE', 'Could not save the sound favorite in settings', {
            error: error instanceof Error ? error.message : String(error),
          });
          await showAlert({ title: t('common.error'), message: t('favorites.saveFailed'), variant: 'danger' });
        }
      });
    });

    const refresh = () => this.refreshTable(container);
    table?.querySelectorAll<HTMLButtonElement>('.btn-bind-shortcut').forEach((button) => {
      button.addEventListener('click', () => {
        const soundName = button.dataset.soundName;
        if (soundName) openSoundShortcutDialog(soundName, container, refresh);
      });
    });
    table?.querySelectorAll<HTMLButtonElement>('.btn-clear-shortcut').forEach((button) => {
      button.addEventListener('click', () => {
        const soundName = button.dataset.soundName;
        if (soundName) void clearSoundShortcut(soundName, refresh);
      });
    });
  }

  private refreshTable(container: HTMLElement, animate: FavoriteMotionKind | false = false): void {
    const table = container.querySelector<HTMLElement>('#soundboard-shortcuts-table-container');
    if (!table || !container.isConnected) return;
    this.syncShortcutControls(container);
    this.favoriteMotion.update(table, '.sb-shortcut-row', () => {
      const scrollTop = table.scrollTop;
      const listScrollTop = table.querySelector('.sb-shortcuts-list')?.scrollTop ?? 0;
      const focused = document.activeElement;
      const buttons = Array.from(table.querySelectorAll<HTMLButtonElement>('.favorite-toggle'));
      const favorite = focused instanceof HTMLButtonElement && buttons.includes(focused) ? focused : null;
      const favoriteIndex = favorite ? buttons.indexOf(favorite) : -1;
      table.innerHTML = this.renderShortcutsTable();
      this.attachShortcutButtons(container);
      table.scrollTop = scrollTop;
      const list = table.querySelector('.sb-shortcuts-list');
      if (list) list.scrollTop = listScrollTop;
      if (favorite) {
        const nextButtons = Array.from(table.querySelectorAll<HTMLButtonElement>('.favorite-toggle'));
        const next = nextButtons.find(button => button.dataset.favoriteKey === favorite.dataset.favoriteKey)
          ?? nextButtons[Math.min(favoriteIndex, nextButtons.length - 1)]
          ?? container.querySelector<HTMLButtonElement>('#sb-settings-filter-favorites');
        next?.focus({ preventScroll: true });
        next?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      }
    }, animate);
  }

  /** The filter and the search stay mounted while the list changes: only their state follows it. */
  private syncShortcutControls(container: HTMLElement): void {
    const controls = container.querySelector<HTMLElement>('#sb-shortcuts-controls');
    if (controls) {
      controls.hidden = !this.showsControls();
      updateFavoritesFilter(controls, this.favoritesOnly);
    }
    const search = container.querySelector<HTMLElement>('#sb-shortcuts-search');
    if (search) search.hidden = !this.showsSearch();
  }
}
