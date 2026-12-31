import { settingsStore } from '../../../stores/settingsStore';
import { keybindService, KEYBIND_ACTIONS, KeybindActionDefinition } from '../../../core/KeybindService';
import { t, type TranslationKey } from '../../../i18n';
import { escapeHtml, html } from '../../../utils/html';
import { openShortcutCaptureDialog } from '../../ShortcutCaptureDialog';

export class KeybindsTab {
  public renderHtml(): string {
    return `
      <div data-settings-section="keybinds" data-settings-label="${escapeHtml(t('keybinds.title'))}" style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
        <span style="font-size: 13px; font-weight: 700; color: var(--text-primary); text-transform: uppercase; letter-spacing: 0.5px; display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">keyboard</span>
          ${t('keybinds.title')}
        </span>
      </div>

      <div style="font-size: var(--font-option-hint); color: var(--text-muted); margin-bottom: 16px; line-height: 1.5;">
        ${t('keybinds.description')}
      </div>

      <div id="keybinds-actions-list-container">
        ${this.renderActionsList()}
      </div>
    `;
  }

  public renderActionsList(): string {
    const rows = KEYBIND_ACTIONS.map((action: KeybindActionDefinition) => {
      const binding = settingsStore.keybindShortcuts[action.id];
      const displayKey = binding ? binding.display : '—';
      const hasShortcut = Boolean(binding);

      return `
        <div class="keybind-action-row" style="display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); margin-bottom: 8px; gap: 12px;">
          <div style="display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0;">
            <div style="width: 32px; height: 32px; border-radius: var(--radius-sm); background: color-mix(in srgb, var(--accent-primary) 12%, transparent); display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
              <span class="material-symbols-outlined md-18" style="color: var(--accent-primary);" aria-hidden="true">${action.icon}</span>
            </div>
            <div style="flex: 1; min-width: 0;">
              <div style="font-size: var(--font-option-title); font-weight: 600; color: var(--text-primary); margin-bottom: 2px;">
                ${t(action.nameKey as TranslationKey)}
              </div>
              <div style="font-size: var(--font-option-hint); color: var(--text-muted); line-height: 1.3;">
                ${t(action.descKey as TranslationKey)}
              </div>
            </div>
          </div>

          <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
            <span class="keybind-badge ${hasShortcut ? 'has-key' : ''}" style="font-family: var(--font-mono); font-size: 12px; font-weight: 600; padding: 4px 10px; background: rgba(255,255,255,0.06); border-radius: var(--radius-md); border: 1px solid var(--border-color); color: ${hasShortcut ? 'var(--accent-primary)' : 'var(--text-muted)'}; min-width: 70px; text-align: center;">
              ${escapeHtml(displayKey)}
            </span>
            <button type="button" class="btn-bind-action btn btn-secondary" data-action-id="${action.id}" style="font-size: 11px; padding: 4px 10px; height: 28px;" title="${hasShortcut ? t('keybinds.editShortcut') : t('keybinds.recordShortcut')}">
              ${hasShortcut ? t('keybinds.editShortcut') : t('keybinds.recordShortcut')}
            </button>
            ${hasShortcut ? `
              <button type="button" class="btn-clear-action-keybind btn btn-icon" data-action-id="${action.id}" style="width: 28px; height: 28px;" title="${t('keybinds.clearShortcut')}">
                <span class="material-symbols-outlined md-16" style="color: var(--danger);" aria-hidden="true">close</span>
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
      prompt: html`<strong style="color: var(--text-primary);">${actionName}</strong><br>${t('keybinds.pressKeyPrompt')}`,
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
