import { t } from '../../../i18n';
import { html } from '../../../utils/html';
import { renderSwitch } from '../../../utils/formControls';
import { renderSettingsCard, renderSettingsSection } from '../../settings/settingsLayout';
import { LIMITS, Permission } from '@monky/shared';
import { serverStore } from '../../../stores/serverStore';

/**
 * The server's chat rules, which only managers change. The server's sound
 * pack follows as its own section (ServerSoundsTab). Each person's own message
 * sound for the server is not here: it is in the server's menus (serverNotifications.ts).
 */
export class ServerNotificationsTab {
  public renderHtml(): string {
    const details = serverStore.serverDetails;
    const undoSupported = details?.protocol?.features.includes('message-delete-undo') === true;
    const rules = html`<fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_SERVER}">
      <div class="settings-group-list">
        ${([
          { id: 'checkbox-allow-everyone-mention', icon: 'alternate_email', label: 'serverSettings.allowEveryoneMention', description: 'serverSettings.allowEveryoneMentionDesc', enabled: details?.allowEveryoneMention !== false },
          { id: 'checkbox-allow-message-edit', icon: 'edit', label: 'serverSettings.allowMessageEdit', description: 'serverSettings.allowMessageEditDesc', enabled: details?.allowMessageEdit !== false },
        ] as const).map((setting) => renderSettingsCard({
          // Same title as the tab's other cards, kept as written.
          item: true, icon: setting.icon, title: t(setting.label), titleId: `${setting.id}-title`, description: t(setting.description),
          control: renderSwitch({ id: setting.id, labelledBy: `${setting.id}-title`, checked: setting.enabled }),
        }))}
        ${renderSettingsCard({
          item: true, icon: 'undo', title: t('serverSettings.deleteUndo'), titleId: 'input-delete-undo-title',
          description: undoSupported ? t('serverSettings.deleteUndoHint') : t('chat.featureUpdateRequired'),
          control: html`<input id="input-delete-undo" class="input-field" type="number" min="1" max="${LIMITS.MAX_MESSAGE_DELETE_UNDO_SECONDS}" step="1"
            aria-labelledby="input-delete-undo-title" style="width: 84px;"
            value="${details?.messageDeleteUndoSeconds ?? LIMITS.MESSAGE_DELETE_UNDO_SECONDS}"${undoSupported ? null : html` disabled`}>`,
        })}
      </div>
    </fieldset>`;
    return renderSettingsSection({
      id: 'chat-rules', label: t('serverSettings.chatRulesSection'), icon: 'chat',
      description: t('serverSettings.chatRulesSectionDesc'), content: rules,
    }).toString();
  }
}
