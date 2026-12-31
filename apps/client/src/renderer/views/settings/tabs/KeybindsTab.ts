import { settingsStore } from '../../../stores/settingsStore';
import { keybindService, KEYBIND_ACTIONS, KeybindActionDefinition } from '../../../core/KeybindService';
import { t, type TranslationKey } from '../../../i18n';
import { escapeHtml, html } from '../../../utils/html';
import { openShortcutCaptureDialog } from '../../ShortcutCaptureDialog';

export class KeybindsTab {
  public renderHtml(): string {
    return `
      <div class="settings-group" data-settings-section="keybinds" data-settings-label="${escapeHtml(t('keybinds.title'))}">
        <div class="settings-group-title">
          <span class="material-symbols-outlined md-16" aria-hidden="true">keyboard</span>
          ${t('keybinds.title')}
        </div>
        <div class="settings-group-desc">
          ${t('keybinds.description')}
        </div>
        <div id="keybinds-actions-list-container" class="settings-group-list">
          ${this.renderActionsList()}
        </div>
      </div>
    `;
  }

  public renderActionsList(): string {
    const rows = KEYBIND_ACTIONS.map((action: KeybindActionDefinition) => {
      const binding = settingsStore.keybindShortcuts[action.id];
      const displayKey = binding ? binding.display : '—';
      const hasShortcut = Boolean(binding);

      return `
        <div class="settings-card settings-card-item keybind-action-row">
          <span class="settings-card-media material-symbols-outlined md-18" aria-hidden="true">${action.icon}</span>
          <div class="settings-card-info">
            <div class="settings-card-title">${t(action.nameKey as TranslationKey)}</div>
            <div class="settings-card-desc">${t(action.descKey as TranslationKey)}</div>
          </div>
          <div class="settings-card-control">
            <span class="settings-key-badge keybind-badge ${hasShortcut ? 'has-key' : ''}">
              ${escapeHtml(displayKey)}
            </span>
            <button type="button" class="btn-bind-action btn btn-secondary" data-action-id="${action.id}" title="${hasShortcut ? t('keybinds.editShortcut') : t('keybinds.recordShortcut')}">
              ${hasShortcut ? t('keybinds.editShortcut') : t('keybinds.recordShortcut')}
            </button>
            ${hasShortcut ? `
              <button type="button" class="btn-clear-action-keybind btn btn-icon settings-key-clear" data-action-id="${action.id}" title="${t('keybinds.clearShortcut')}">
                <span class="material-symbols-outlined md-16" aria-hidden="true">close</span>
              </button>
            ` : ''}
          </div>
        </div>
      `;
    }).join('');

    return rows;
  }

  public attachEvents(container: HTMLElement): void {
    container.querySelectorAll('.btn-bind-action').forEach((btn) => {
      btn.addEventListener('click', () => {
        const actionId = btn.getAttribute('data-action-id');
        if (actionId) this.openKeybindModal(container, actionId);
      });
    });

    container.querySelectorAll('.btn-clear-action-keybind').forEach((btn) => {
      btn.addEventListener('click', () => {
        const actionId = btn.getAttribute('data-action-id');
        if (actionId) {
          delete settingsStore.keybindShortcuts[actionId];
          settingsStore.save();
          keybindService.syncShortcuts();
          const listContainer = container.querySelector<HTMLElement>('#keybinds-actions-list-container');
          if (listContainer) {
            listContainer.innerHTML = this.renderActionsList();
            this.attachEvents(container);
          }
        }
      });
    });
  }

  private openKeybindModal(container: HTMLElement, actionId: string): void {
    const actionDef = KEYBIND_ACTIONS.find((a) => a.id === actionId);
    const actionName = actionDef ? t(actionDef.nameKey as TranslationKey) : actionId;
    openShortcutCaptureDialog({
      idPrefix: 'keybind-capture',
      title: t('keybinds.recordShortcut'),
      prompt: html`<strong>${actionName}</strong><br>${t('keybinds.pressKeyPrompt')}`,
      owner: container,
      onCaptured: (combo) => {
        settingsStore.keybindShortcuts[actionId] = combo;
        settingsStore.save();
        keybindService.syncShortcuts();
        const listContainer = container.querySelector<HTMLElement>('#keybinds-actions-list-container');
        if (listContainer) {
          listContainer.innerHTML = this.renderActionsList();
          this.attachEvents(container);
        }
      },
    });
  }
}
