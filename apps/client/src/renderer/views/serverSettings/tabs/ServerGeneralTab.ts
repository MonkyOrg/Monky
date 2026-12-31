import { escapeHtml, html } from '../../../utils/html';
import { renderSwitch } from '../../../utils/formControls';
import { setSurfaceVisible } from '../../../utils/surfaceVisibility';
import { getAvatarUrl } from '../../../utils/avatar';
import { serverStore } from '../../../stores/serverStore';
import { t } from '../../../i18n';
import { LIMITS, Permission } from '@monky/shared';
import { registeredMemberCount } from '@monky/client-core';
import type { ServerCommunitySettings } from '../ServerCommunitySettings';
import { bindVersionCopyButton, renderVersionCopyButton } from '../../VersionCopyButton';
import logoUrl from '../../../assets/Logo.png';
import {
  renderWhatPassesWhereTableHtml,
  renderCapacityEstimatorHtml,
  renderVoiceModeCards,
  attachCapacityEstimatorEvents,
} from '../../../utils/voiceModeInfo';

/** Each limit's switch and what shows only while it is on. */
const LIMIT_GROUPS = [['#toggle-message-limit', '#message-limit-group'], ['#checkbox-limit-members', '#max-users-group']] as const;

/** Shows each limit's number only while its switch is on (#403), after the switches changed by code. */
export function syncLimitGroups(root: ParentNode): void {
  for (const [switchId, groupId] of LIMIT_GROUPS) {
    const group = root.querySelector<HTMLElement>(groupId);
    if (group) setSurfaceVisible(group, !!root.querySelector<HTMLInputElement>(switchId)?.checked);
  }
}

interface LimitCard {
  section: string;
  title: string;
  description: string;
  switchId: string;
  enabled: boolean;
  disabled?: boolean;
  /** What shows only while the limit is on: the field and its hint. */
  groupId: string;
  inputId: string;
  inputLabel: string;
  value: number;
  hint?: { id: string; text: string };
}

/** A limit the server may have or not: the switch, and its number while it is on. */
function renderLimitCard(card: LimitCard): string {
  const label = `${card.section}-label`;
  const description = `${card.section}-desc`;
  return html`<div data-settings-section="${card.section}" data-settings-label="${card.title}" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px; margin-bottom: 16px;">
        <div class="settings-switch-row">
          <div>
            <div id="${label}" style="font-size: var(--font-option-title); font-weight: 600; color: var(--text-primary); margin-bottom: 2px;">${card.title}</div>
            <div id="${description}" style="font-size: var(--font-option-hint); color: var(--text-muted);">${card.description}</div>
          </div>
          ${renderSwitch({ id: card.switchId, labelledBy: label, describedBy: description, checked: card.enabled, disabled: card.disabled })}
        </div>
        <div id="${card.groupId}" ${card.enabled ? '' : 'hidden'}>
          <label class="settings-card-field" for="${card.inputId}">
            <span>${card.inputLabel}</span>
            <input id="${card.inputId}" type="number" min="1" step="1" value="${card.value}" ${card.disabled ? 'disabled' : ''}>
          </label>
          ${card.hint ? html`<div id="${card.hint.id}" style="font-size: var(--font-option-hint); color: var(--text-muted); margin-top: 6px;">${card.hint.text}</div>` : ''}
        </div>
      </div>`.toString();
}

export class ServerGeneralTab {
  public renderHtml(community: ServerCommunitySettings | null = null): string {
    const s = serverStore.serverDetails;
    if (!s) return '';

    const memberCount = registeredMemberCount(serverStore);
    const hasLimit = (s.maxUsers ?? LIMITS.MAX_USERS_UNLIMITED) > LIMITS.MAX_USERS_UNLIMITED;
    // The field starts from a sensible number even when the limit is off, so
    // turning the switch on never shows an empty or invalid box.
    const limitValue = hasLimit ? s.maxUsers : Math.max(memberCount, LIMITS.MAX_USERS_DEFAULT);

    const canLimitMessages = !!s.protocol?.features.includes('message-length-setting');
    const messageLimit = s.maxMessageLength ?? LIMITS.MAX_MESSAGE_LENGTH;

    const iconSrc = s.iconUrl ? getAvatarUrl(s.iconUrl) : logoUrl;

    return `
      <div class="server-profile-card${community ? ' has-cover' : ''}" data-settings-section="server-profile" data-settings-label="${escapeHtml(t('serverSettings.nameLabel'))}">
        ${community?.renderCoverHtml() ?? ''}
        <div class="server-profile-row">
        <button type="button" id="server-icon-wrapper" class="settings-avatar-wrapper server-profile-picture" aria-haspopup="menu" aria-expanded="false" title="${t('serverSettings.iconTitle')}">
          ${html`<img id="server-icon-preview" class="settings-avatar-img" src="${iconSrc}" alt="${t('serverSettings.iconAlt')}">`}
          <div class="settings-avatar-overlay">
            <span class="material-symbols-outlined md-20" aria-hidden="true">photo_camera</span>
          </div>
        </button>
        <fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_SERVER}" style="flex: 1; min-width: 0;">
          <div class="form-group" style="margin-bottom: 0;">
            <label for="input-server-name" style="margin-bottom: 4px;">${t('serverSettings.nameLabel')}</label>
            <div class="input-with-emoji-container">
              <input id="input-server-name" type="text" value="${escapeHtml(s.name)}" required minlength="2" maxlength="50" style="padding-right: 36px;">
              <button type="button" id="btn-emoji-server-name" class="btn-input-emoji" title="${t('chat.emojiPickerTitle')}">
                <span class="material-symbols-outlined md-18" aria-hidden="true">sentiment_satisfied</span>
              </button>
            </div>
          </div>
        </fieldset>
        </div>
      </div>

      ${community?.renderEventsHtml() ?? ''}

      <fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_SERVER}">
      ${renderLimitCard({
    section: 'message-limit', title: t('serverSettings.messageLimit'), switchId: 'toggle-message-limit',
    description: t(canLimitMessages ? 'serverSettings.messageLimitHint' : 'chat.featureUpdateRequired'),
    enabled: messageLimit > 0, disabled: !canLimitMessages,
    groupId: 'message-limit-group', inputId: 'input-message-limit', inputLabel: t('serverSettings.messageLimitValueLabel'),
    value: messageLimit || LIMITS.MAX_MESSAGE_LENGTH,
  })}
      ${renderLimitCard({
    section: 'member-limit', title: t('serverSettings.memberLimitLabel'), switchId: 'checkbox-limit-members',
    description: t('serverSettings.memberLimitDesc'), enabled: hasLimit,
    groupId: 'max-users-group', inputId: 'input-max-users', inputLabel: t('serverSettings.memberLimitValueLabel'), value: limitValue,
    hint: { id: 'server-settings-member-limit-hint', text: t('serverSettings.memberLimitHint', { count: memberCount }) },
  })}

      <div data-settings-section="voice-mode" data-settings-label="${escapeHtml(t('serverSettings.voiceModeLabel'))}" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px; margin-bottom: 16px;">
        <div style="font-size: var(--font-option-title); font-weight: 600; color: var(--text-primary); margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-18" style="color: var(--accent-primary);" aria-hidden="true">hub</span>
          <span>${t('serverSettings.voiceModeLabel')}</span>
        </div>
        <div style="font-size: var(--font-option-hint); color: var(--text-muted); margin-bottom: 12px;">
          ${t('serverSettings.voiceModeDesc')}
        </div>

        ${renderVoiceModeCards('server-voice-mode-cards', s.voiceMode === 'sfu' ? 'sfu' : 'p2p')}
        ${html`<input type="hidden" id="input-server-voice-mode" value="${s.voiceMode || 'p2p'}" />`}

        ${renderWhatPassesWhereTableHtml()}
        ${renderCapacityEstimatorHtml('general', s.voiceMode === 'sfu' ? 'sfu' : 'p2p')}
      </div>

      <div data-settings-section="server-info" data-settings-label="${escapeHtml(t('serverSettings.generalInfo'))}" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px;">
        <div style="font-size: var(--font-option-title); font-weight: 700; color: var(--text-primary); margin-bottom: 10px; display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">info</span>
          <span>${t('serverSettings.generalInfo')}</span>
        </div>
        <div style="display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; font-size: 12px; color: var(--text-secondary);">
          <div style="grid-column: span 2;">
            <span>${t('serverSettings.serverVersion')}: </span>
            ${s.serverVersion
              ? renderVersionCopyButton('server-settings-version', s.serverVersion)
              : `<span id="server-settings-version-unavailable">${t('serverSettings.serverVersionUnavailable')}</span>`}
          </div>
          <div id="server-settings-channel-count">${t('serverSettings.channelsCount', { count: s.channels.length })}</div>
          <div id="server-settings-member-count">${t('serverSettings.membersCount', { count: memberCount })}</div>
          ${html`<div style="grid-column: span 2; font-size: var(--font-option-hint); color: var(--text-muted); word-break: break-all;"><strong>ID:</strong> ${s.id}</div>`}
        </div>
      </div>
      </fieldset>
    `;
  }

  /**
   * Shows each number only while its limit is switched on (#403), and hands
   * back a detach function so the modal does not leak the listeners on close.
   */
  public attach(root: HTMLElement): () => void {
    const listeners = new AbortController();
    for (const [switchId] of LIMIT_GROUPS) {
      root.querySelector(switchId)?.addEventListener('change', () => syncLimitGroups(root), { signal: listeners.signal });
    }

    // Specs come from the machine running the server, which is usually not this
    // one — an admin configuring a VPS from their desktop was being shown their
    // own hardware (#515).
    const cleanupCapacity = attachCapacityEstimatorEvents(
      root,
      'general',
      serverStore.serverDetails?.hostSpecs ?? null
    );
    const version = root.querySelector<HTMLButtonElement>('#server-settings-version');
    const cleanupVersion = version ? bindVersionCopyButton(version) : undefined;

    return () => {
      listeners.abort();
      cleanupCapacity();
      cleanupVersion?.();
    };
  }
}
