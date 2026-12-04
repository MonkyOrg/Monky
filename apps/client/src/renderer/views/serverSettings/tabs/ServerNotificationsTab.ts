import { t } from '../../../i18n';
import { escapeHtml, html } from '../../../utils/html';
import { renderSwitch } from '../../../utils/formControls';
import { renderSettingsCard } from '../../settings/settingsLayout';
import { LIMITS, Permission } from '@monky/shared';
import { serverStore } from '../../../stores/serverStore';

export class ServerNotificationsTab {
  public renderHtml(): string {
    return `
      <fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_SERVER}">
        <div class="settings-group-list">
        ${([
          { id: 'checkbox-allow-everyone-mention', icon: 'alternate_email', label: 'serverSettings.allowEveryoneMention', description: 'serverSettings.allowEveryoneMentionDesc', enabled: serverStore.serverDetails?.allowEveryoneMention !== false },
          { id: 'checkbox-allow-message-edit', icon: 'edit', label: 'serverSettings.allowMessageEdit', description: 'serverSettings.allowMessageEditDesc', enabled: serverStore.serverDetails?.allowMessageEdit !== false },
        ] as const).map((setting) => renderSettingsCard({
          // Same title as the tab's other cards ("Som de mensagens", "Mostrar cargos para todos").
          item: true, icon: setting.icon, title: t(setting.label), titleId: `${setting.id}-title`, description: t(setting.description),
          control: renderSwitch({ id: setting.id, labelledBy: `${setting.id}-title`, checked: setting.enabled }),
          attributes: html`data-settings-section="${setting.id}" data-settings-label="${t(setting.label)}"`,
        })).join('')}
        </div>
        <div class="dialog-text-field" data-settings-section="delete-undo" data-settings-label="${escapeHtml(t('serverSettings.deleteUndo'))}">
          <label for="input-delete-undo">${t('serverSettings.deleteUndo')}</label>
          <input id="input-delete-undo" class="input-field" type="number" min="1" max="${LIMITS.MAX_MESSAGE_DELETE_UNDO_SECONDS}" step="1"
            value="${serverStore.serverDetails?.messageDeleteUndoSeconds ?? LIMITS.MESSAGE_DELETE_UNDO_SECONDS}"
            ${serverStore.serverDetails?.protocol?.features.includes('message-delete-undo') ? '' : 'disabled'}>
          <small>${t('serverSettings.deleteUndoHint')}</small>
          ${serverStore.serverDetails?.protocol?.features.includes('message-delete-undo') ? '' : `<small>${t('chat.featureUpdateRequired')}</small>`}
        </div>
      </fieldset>
      <div data-settings-section="chat-sound" data-settings-label="${escapeHtml(t('serverSettings.chatSoundLabel'))}" style="background: var(--bg-card); padding: 14px; border-radius: var(--radius-md); border: 1px solid var(--border-color);">
        <label for="select-server-chat-sound" style="font-size: 13px; font-weight: 600; color: var(--text-primary); display: flex; align-items: center; gap: 6px; margin-bottom: 6px; cursor: pointer;">
          <span class="material-symbols-outlined md-18" style="color: var(--accent-primary);">notifications</span>
          <span>${t('serverSettings.chatSoundLabel')}</span>
        </label>
        <select id="select-server-chat-sound" style="width: 100%;">
          <option value="inherit">${t('chatSound.inheritGeneral')}</option>
          <option value="all">${t('chatSound.all')}</option>
          <option value="mentions">${t('chatSound.mentions')}</option>
          <option value="none">${t('chatSound.none')}</option>
        </select>
        <div style="font-size: 11px; color: var(--text-muted); margin-top: 8px;">
          ${t('serverSettings.chatSoundHint')}
        </div>
      </div>
    `;
  }
}
