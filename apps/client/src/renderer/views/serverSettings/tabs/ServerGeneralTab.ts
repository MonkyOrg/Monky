import { escapeHtml, html } from '../../../utils/html';
import { renderSwitch } from '../../../utils/formControls';
import { setSurfaceVisible } from '../../../utils/surfaceVisibility';
import { getAvatarUrl } from '../../../utils/avatar';
import { serverStore } from '../../../stores/serverStore';
import { t } from '../../../i18n';
import { LIMITS, Permission } from '@monky/shared';
import type { ServerCommunitySettings } from '../ServerCommunitySettings';
import { bindVersionCopyButton, renderVersionCopyButton } from '../../VersionCopyButton';
import logoUrl from '../../../assets/Logo.png';
import {
  renderWhatPassesWhereTableHtml,
  renderCapacityEstimatorHtml,
  renderVoiceModeCards,
  attachCapacityEstimatorEvents,
} from '../../../utils/voiceModeInfo';

export class ServerGeneralTab {
  /**
   * Registered members, which is what the cap counts (#403).
   *
   * The store's known-member map also receives people who joined after login;
   * the live list alone would count devices rather than registered people.
   */
  private getMemberCount(): number {
    const s = serverStore.serverDetails;
    if (!s) return 0;
    return Math.max(serverStore.knownMembers.size, new Set(s.members.map((m) => m.id)).size);
  }

  public renderHtml(community: ServerCommunitySettings | null = null): string {
    const s = serverStore.serverDetails;
    if (!s) return '';

    const memberCount = this.getMemberCount();
    const hasLimit = (s.maxUsers ?? LIMITS.MAX_USERS_UNLIMITED) > LIMITS.MAX_USERS_UNLIMITED;
    // The field starts from a sensible number even when the limit is off, so
    // turning the switch on never shows an empty or invalid box.
    const limitValue = hasLimit ? s.maxUsers : Math.max(memberCount, LIMITS.MAX_USERS_DEFAULT);

    const iconSrc = s.iconUrl ? getAvatarUrl(s.iconUrl) : logoUrl;

    return `
      <fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_SERVER}">
      <div data-settings-section="server-profile" data-settings-label="${escapeHtml(t('serverSettings.nameLabel'))}" style="padding: 14px; background: var(--bg-card); border-radius: var(--radius-md); margin-bottom: 16px; border: 1px solid var(--border-color);">
        <div style="display: flex; gap: 16px; align-items: center;">
        <button type="button" id="server-icon-wrapper" class="settings-avatar-wrapper" style="border-radius: var(--radius-lg); width: 64px; height: 64px; padding: 0; border: 0; flex-shrink: 0;" title="${t('serverSettings.iconTitle')}">
          ${html`<img id="server-icon-preview" class="settings-avatar-img" style="border-radius: var(--radius-lg); width: 64px; height: 64px; object-fit: cover;" src="${iconSrc}" alt="${t('serverSettings.iconAlt')}">`}
          <div class="settings-avatar-overlay" style="border-radius: var(--radius-lg);">
            <span class="material-symbols-outlined md-20" aria-hidden="true">photo_camera</span>
          </div>
        </button>
        <div style="flex: 1; min-width: 0;">
          <div class="form-group" style="margin-bottom: 0;">
            <label for="input-server-name" style="margin-bottom: 4px;">${t('serverSettings.nameLabel')}</label>
            <div class="input-with-emoji-container">
              <input id="input-server-name" type="text" value="${escapeHtml(s.name)}" required minlength="2" maxlength="50" style="padding-right: 36px;">
              <button type="button" id="btn-emoji-server-name" class="btn-input-emoji" title="${t('chat.emojiPickerTitle')}">
                <span class="material-symbols-outlined md-18" aria-hidden="true">sentiment_satisfied</span>
              </button>
            </div>
          </div>
        </div>
        </div>
        ${community?.renderBannerHtml() ?? ''}
      </div>
      </fieldset>

      ${community?.renderEventsHtml() ?? ''}

      <fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_SERVER}">
      <div data-settings-section="message-limit" data-settings-label="${escapeHtml(t('serverSettings.messageLimit'))}" class="form-group">
        <div class="settings-switch-row">
          <label for="input-message-limit">${t('serverSettings.messageLimit')}</label>
          ${renderSwitch({ id: 'toggle-message-limit', label: t('serverSettings.messageLimit'),
    checked: (s.maxMessageLength ?? LIMITS.MAX_MESSAGE_LENGTH) > 0, disabled: !s.protocol?.features.includes('message-length-setting') })}
        </div>
        ${html`<input id="input-message-limit" type="number" min="1" step="1" value="${s.maxMessageLength || LIMITS.MAX_MESSAGE_LENGTH}"
          ${s.protocol?.features.includes('message-length-setting') && s.maxMessageLength !== 0 ? '' : 'disabled'}>`}
        <small>${t(s.protocol?.features.includes('message-length-setting') ? 'serverSettings.messageLimitHint' : 'chat.featureUpdateRequired')}</small>
      </div>
      <div data-settings-section="member-limit" data-settings-label="${escapeHtml(t('serverSettings.memberLimitLabel'))}" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px; margin-bottom: 16px;">
        <div class="settings-switch-row">
          <div>
            <div id="server-member-limit-label" style="font-size: 13px; font-weight: 600; color: var(--text-primary); margin-bottom: 2px;">${t('serverSettings.memberLimitLabel')}</div>
            <div id="server-member-limit-desc" style="font-size: 11px; color: var(--text-muted);">${t('serverSettings.memberLimitDesc')}</div>
          </div>
          ${renderSwitch({ id: 'checkbox-limit-members', labelledBy: 'server-member-limit-label', describedBy: 'server-member-limit-desc', checked: hasLimit })}
        </div>

        <div id="max-users-group" class="form-group" style="margin-top: 12px; margin-bottom: 0;" ${hasLimit ? '' : 'hidden'}>
          <label for="input-max-users" style="margin-bottom: 4px;">${t('serverSettings.memberLimitValueLabel')}</label>
          ${html`<input id="input-max-users" type="number" min="1" step="1" value="${limitValue}">`}
          <div id="server-settings-member-limit-hint" style="font-size: 11px; color: var(--text-muted); margin-top: 4px;">
            ${t('serverSettings.memberLimitHint', { count: memberCount })}
          </div>
        </div>
      </div>

      <div data-settings-section="voice-mode" data-settings-label="${escapeHtml(t('serverSettings.voiceModeLabel'))}" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px; margin-bottom: 16px;">
        <div style="font-size: 13px; font-weight: 600; color: var(--text-primary); margin-bottom: 4px; display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-18" style="color: var(--accent-primary);" aria-hidden="true">hub</span>
          <span>${t('serverSettings.voiceModeLabel')}</span>
        </div>
        <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 12px;">
          ${t('serverSettings.voiceModeDesc')}
        </div>

        ${renderVoiceModeCards('server-voice-mode-cards', s.voiceMode === 'sfu' ? 'sfu' : 'p2p')}
        ${html`<input type="hidden" id="input-server-voice-mode" value="${s.voiceMode || 'p2p'}" />`}

        ${renderWhatPassesWhereTableHtml()}
        ${renderCapacityEstimatorHtml('general')}
      </div>

      <div data-settings-section="server-info" data-settings-label="${escapeHtml(t('serverSettings.generalInfo'))}" style="background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px;">
        <div style="font-size: 13px; font-weight: 700; color: var(--text-primary); margin-bottom: 10px; display: flex; align-items: center; gap: 6px;">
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
          ${html`<div style="grid-column: span 2; font-size: 11px; color: var(--text-muted); word-break: break-all;"><strong>ID:</strong> ${s.id}</div>`}
        </div>
      </div>
      </fieldset>
    `;
  }

  /**
   * Shows the number box only while the limit is switched on (#403), and hands
   * back a detach function so the modal does not leak the listener on close.
   */
  public attach(root: HTMLElement): () => void {
    const messageToggle = root.querySelector<HTMLInputElement>('#toggle-message-limit');
    const messageInput = root.querySelector<HTMLInputElement>('#input-message-limit');
    const syncMessageLimit = () => {
      if (messageInput && messageToggle) messageInput.disabled = !messageToggle.checked || messageToggle.disabled;
    };
    messageToggle?.addEventListener('change', syncMessageLimit);
    const toggle = root.querySelector('#checkbox-limit-members') as HTMLInputElement | null;
    const group = root.querySelector('#max-users-group') as HTMLElement | null;

    const sync = () => {
      if (toggle && group) setSurfaceVisible(group, toggle.checked);
    };
    if (toggle && group) {
      toggle.addEventListener('change', sync);
      sync();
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
      messageToggle?.removeEventListener('change', syncMessageLimit);
      if (toggle && group) toggle.removeEventListener('change', sync);
      cleanupCapacity();
      cleanupVersion?.();
    };
  }
}
