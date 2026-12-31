import { AdminDeafenUserPayload, AdminMuteUserPayload, AdminVoiceRestrictionsGetPayload, MessageType, normalizePublicKeyHex, UserSummary, voiceRestrictionsUpdatedSchema, type SoftMuteAction } from '@monky/shared';
import { openIdentityBanDialog } from './IdentityBanDialog';
import { escapeHtml, html, trustedHtml, type SafeHtml } from '../utils/html';
import {
  activityIconSrc, changeMemberRole, formatElapsed, memberAdminActions, memberRoleChangedMessage, type SoftMuteOption,
} from '@monky/client-core';
import { getAvatarUrl } from '../utils/avatar';
import { renderRoleOption } from '../utils/roleOption';
import { settingsStore, type SaveTiming } from '../stores/settingsStore';
import { getActiveServerStore, serverStore } from '../stores/serverStore';
import { connectionStore } from '../stores/connectionStore';
import { voiceStore } from '../stores/voiceStore';
import { getVoiceControlModeration, toggleAudioDeafen, toggleMicrophoneMute } from '../core/voiceControls';
import { webRtcManager } from '../core/WebRtcManager';
import { appEvents } from '../core/EventBus';
import { participantManager, ParticipantViewModel } from '../core/ParticipantManager';
import { getActiveNetworkClient, networkClient } from '../core/NetworkClient';
import { errorMessage, reportError } from '../utils/feedback';
import { showErrorToast, showSuccessToast } from './CopyToast';
import { kickMember } from './memberActions';
import { openAvatarViewer } from './avatarViewer';
import { warnIfMoveBlocked } from '../utils/channelAccess';
import { t } from '../i18n';
import { animateEnter, ownSurface, ownsSurface, removeWithMotion, topModal } from '../utils/surfaceMotion';
import { setSurfaceVisible } from '../utils/surfaceVisibility';
import { nextIndex } from '../utils/rovingFocus';
import { memberPresence } from '../utils/memberPresence';
import { customStatusDotStyle } from '../utils/presenceTag';
import { renderRoleTags } from '../utils/roleTags';
import { PHONE_PAGE_QUERY } from '../utils/viewport';
import { botSettingsMenuItem } from './BotSettingsModal';
import { dmStore } from '../stores/dmStore';
import { gameShareRequests } from '../core/GameShareRequests';
import { canAskToWatchGame } from '@monky/client-core';
import { voiceAttention } from '../core/VoiceAttention';
import { voiceInvite } from '../core/VoiceInvite';
import { sessionManager } from '../core/SessionManager';
import { afkChannelIdOf } from '../utils/voiceRooms';
import { voiceSoftMute } from '../core/VoiceSoftMute';
import { canCallAttention as canCallAttentionOf, voiceInviteBlock } from '@monky/client-core';
import { confirmBlock, openDirectMessage, reportDmFailure, sendFriendRequest } from './home/friendActions';

const VOLUME_PRESETS = [0, 25, 50, 100, 200] as const;
/** Releasing the dragged slider this close to a multiple of 25% lands on it. */
const VOLUME_SNAP_STEP = 25;
const VOLUME_SNAP_RANGE = 3;
const VOLUME_WHEEL_STEP = 5;
/** Role tags in the phone's member card before the rest collapse into "+N". */
const CARD_ROLE_TAGS = 6;

/** First row of a submenu that takes the sheet's place on phones. */
const renderSubmenuBack = (): SafeHtml => html`<button type="button" class="ctx-submenu-item ctx-submenu-back">
  <span class="material-symbols-outlined md-18" aria-hidden="true">arrow_back</span>
  <span>${t('common.back')}</span>
</button>`;

export class UserContextMenu {
  private menuEl: HTMLElement | null = null;
  /** Dims the page behind the menu where it is a sheet, on phones. */
  private scrimEl: HTMLElement | null = null;
  /**
   * The row or name the menu was opened from: clicking it again closes the menu
   * instead of reopening it, and focus goes back to it when the menu closes.
   */
  private anchor: Element | null = null;
  private unbindGlobalListeners: Array<() => void> = [];
  /** Each submenu row and its list; an open list lives in <body>, outside the scrolling menu. */
  private submenus = new Map<HTMLElement, HTMLElement>();
  private submenuCloseTimer = 0;
  private static readonly VIEWPORT_MARGIN_PX = 12;
  private static readonly SUBMENU_GAP_PX = 2;
  private static readonly SUBMENU_MAX_HEIGHT_PX = 320;
  /** Lets the pointer cross the gap between a row and its submenu. */
  private static readonly SUBMENU_CLOSE_DELAY_MS = 150;

  public open(x: number, y: number, user: UserSummary, anchor?: Element): void {
    this.close();
    this.anchor = anchor ?? null;

    const phone = window.matchMedia(PHONE_PAGE_QUERY).matches;
    const isSelf = this.isSelf(user);
    const currentVol = isSelf ? 100 : settingsStore.getUserVolume(this.resolveVolumeTarget(user), user.clientId);
    const avatarSrc = getAvatarUrl(user.avatarUrl);
    // Sem foto o que se abriria é o logo padrão, então o olho não aparece (#406).
    const hasAvatar = !!user.avatarUrl;
    const targetState = this.resolveVoiceTarget(user)?.voiceState;
    const targetPermissionMuted = !!targetState?.permissionMuted;
    const roleIds = new Set(serverStore.getUserRoleIds(user.id));
    // The same moderation the phone's member card offers, by the same rules.
    const admin = memberAdminActions(serverStore, {
      user, isSelf, voiceState: targetState,
      voiceStates: participantManager.getSessionsOfUser(user.id)
        .flatMap(participant => participant.voiceState ? [participant.voiceState] : []),
    });

    // Jogo em andamento (#675) e o pedido para ver a partida (#763).
    const targetActivity = user.activity ?? null;
    const activityArt = targetActivity ? activityIconSrc(targetActivity.iconBase64) : null;
    const canAskToWatch = canAskToWatchGame({
      isSelf,
      activity: targetActivity,
      features: serverStore.serverDetails?.protocol?.features,
      myVoiceChannelId: voiceStore.currentVoiceChannelId,
      targetVoiceStates: participantManager.getSessionsOfUser(user.id)
        .flatMap(participant => participant.voiceState ? [participant.voiceState] : []),
    });
    const canCallAttention = canCallAttentionOf({
      isSelf,
      isBot: !!user.isBot,
      features: serverStore.serverDetails?.protocol?.features,
      myVoiceChannelId: voiceStore.currentVoiceChannelId,
      targetVoiceChannelIds: participantManager.getSessionsOfUser(user.id)
        .flatMap(participant => participant.voiceState ? [participant.voiceState.channelId] : []),
    });

    const callSession = voiceStore.voiceSessionKey;
    const status = serverStore.serverDetails?.members.find(member => member.id === user.id)?.status;
    const inviteBlock = voiceInviteBlock({
      isSelf,
      isBot: !!user.isBot,
      features: serverStore.serverDetails?.protocol?.features,
      myVoiceChannelId: callSession !== null && callSession === sessionManager.getActiveKey() ? voiceStore.currentVoiceChannelId : null,
      afkChannelId: serverStore.serverDetails && afkChannelIdOf(serverStore.serverDetails),
      isOnline: status !== undefined && status !== 'DISCONNECTED',
      targetVoiceChannelIds: participantManager.getSessionsOfUser(user.id)
        .flatMap(participant => participant.voiceState ? [participant.voiceState.channelId] : []),
    });

    // The subtitle names the member's highest role; the menu is about the person, not only audio.
    const topRole = serverStore.roles
      .filter((role) => !role.isDefault && roleIds.has(role.id))
      .sort((a, b) => b.position - a.position)[0];

    this.menuEl = document.createElement('div');
    this.menuEl.className = 'user-context-menu';
    const avatarImg = html`<img class="context-menu-avatar" src="${avatarSrc}" alt="" data-fallback="avatar">`;
    this.menuEl.innerHTML = `
      <div class="context-menu-header">
        ${hasAvatar ? `
          <button type="button" id="ctx-view-avatar" class="context-menu-avatar-button" title="${t('userMenu.viewAvatar')}" aria-label="${t('userMenu.viewAvatar')}">
            ${avatarImg}
            <span class="context-menu-avatar-overlay">
              <span class="material-symbols-outlined md-18" aria-hidden="true">visibility</span>
            </span>
          </button>
        ` : avatarImg}
        <div class="context-menu-user-info">
          ${phone ? this.renderCardIdentity(user, isSelf) : html`
          <span class="context-menu-nickname">${user.nickname}</span>
          ${topRole ? html`<span class="context-menu-subtext">${topRole.name}</span>` : ''}`}
        </div>
      </div>
      ${phone ? trustedHtml(renderRoleTags(serverStore.badgeRoles()(user.id), CARD_ROLE_TAGS)) : ''}

      <div class="context-menu-divider"></div>

      ${targetActivity ? `
      <div class="context-menu-activity">
        <span class="context-menu-activity-label">${t('userMenu.playingNow')}</span>
        <div class="context-menu-activity-game">
          ${activityArt
            ? `<img class="context-menu-activity-art" src="${activityArt}" alt="">`
            : `<span class="material-symbols-outlined md-36 context-menu-activity-icon" aria-hidden="true">sports_esports</span>`}
          <div class="context-menu-activity-details">
            <span class="context-menu-activity-text">${escapeHtml(targetActivity.name)}</span>
            <span class="context-menu-activity-elapsed" title="${t('userMenu.playingElapsed')}">
              <span class="material-symbols-outlined md-16" aria-hidden="true">sports_esports</span>
              <span data-activity-elapsed>${formatElapsed(targetActivity.startedAt)}</span>
            </span>
          </div>
        </div>
        ${canAskToWatch ? `<button type="button" class="btn btn-secondary" data-action="ask-to-watch-game">
          <span class="material-symbols-outlined md-18" aria-hidden="true">screen_share</span>
          ${escapeHtml(t('userMenu.askToWatchGame'))}
        </button>` : ''}
      </div>
      ` : ''}

      ${this.renderFriendSection(user, isSelf)}

      ${canCallAttention || inviteBlock !== 'hidden' || user.isBot ? html`<div class="context-menu-actions">
        ${canCallAttention ? renderMenuRow({ action: 'call-attention', icon: 'notifications_active', label: t('userMenu.callAttention') }) : ''}
        ${inviteBlock !== 'hidden' ? renderMenuRow({
          action: 'invite-to-voice', icon: 'add_call', label: t('userMenu.inviteToVoice'),
          disabled: inviteBlock !== null, note: inviteBlock ? t(`userMenu.inviteBlocked.${inviteBlock}`) : undefined,
        }) : ''}
        ${user.isBot ? renderMenuRow({ action: 'bot-settings', icon: 'settings', label: t('botSettings.title') }) : ''}
      </div>` : ''}

      ${isSelf ? html`
      <div class="context-menu-actions">
        ${renderMenuRow({ action: 'self-mute', icon: 'mic_off', label: '' })}
        ${renderMenuRow({ action: 'self-deafen', icon: 'headset_off', label: '' })}
      </div>
      ` : `
      <div class="context-menu-volume-section">
        <div class="context-menu-volume-header">
          <div class="context-menu-volume-title">
            <span id="ctx-volume-icon" class="material-symbols-outlined md-18" style="color: var(--accent-primary);" aria-hidden="true">
              ${this.getVolumeIcon(currentVol)}
            </span>
            <span>${t('userMenu.voiceVolume')}</span>
          </div>
          <span id="ctx-volume-badge" class="context-menu-volume-badge">${currentVol}%</span>
        </div>

        <div class="context-menu-slider-container">
          <input
            id="ctx-volume-slider"
            class="user-volume-slider"
            type="range"
            min="0"
            max="200"
            value="${currentVol}"
            step="1"
            style="--slider-fill: ${(currentVol / 200) * 100}%;"
          >
        </div>
        <div class="context-menu-volume-ticks" aria-hidden="true">
          ${Array.from({ length: 200 / VOLUME_SNAP_STEP + 1 }, () => '<span></span>').join('')}
        </div>

        <div class="context-menu-quick-btns">
          ${VOLUME_PRESETS.map((volume) => this.renderVolumePreset(volume, currentVol)).join('')}
        </div>
      </div>
      `}

      ${admin.any ? `
      <div class="context-menu-divider"></div>
      <div class="context-menu-section-label">${t('userMenu.adminActions')}</div>
      <div class="context-menu-actions">
        ${this.renderSoftMuteRow('mute', admin.softMute)}
        ${this.renderSoftMuteRow('deafen', admin.softDeafen)}
        ${admin.serverMute ? renderMenuRow({ action: 'server-mute', icon: 'mic_off', label: t('userMenu.loadingRestrictions'), loading: true }) : ''}
        ${admin.serverDeafen ? renderMenuRow({ action: 'server-deafen', icon: 'headset_off', label: t('userMenu.loadingRestrictions'), loading: true }) : ''}
        ${admin.moveTargets.length ? html`
          <div class="ctx-submenu-wrap">
            ${renderMenuRow({ icon: 'move_down', label: t('userMenu.moveToChannel'), submenu: true })}
            <div class="ctx-submenu" role="menu">
              ${phone ? renderSubmenuBack() : ''}
              ${admin.moveTargets.map((channel) => html`
                <button type="button" class="ctx-submenu-item" data-action="move-user" data-channel-id="${channel.id}">
                  <span class="material-symbols-outlined md-16" aria-hidden="true">volume_up</span>
                  <span>${channel.name}</span>
                </button>
              `)}
            </div>
          </div>
        ` : ''}
        ${admin.roles.length ? html`
          <div class="ctx-submenu-wrap">
            ${renderMenuRow({ icon: 'admin_panel_settings', label: t('userMenu.manageRoles'), submenu: true })}
            <div class="ctx-submenu" role="menu">
              ${phone ? renderSubmenuBack() : ''}
              ${admin.roles.map((role) => html`
                <button type="button" class="ctx-submenu-item" data-action="toggle-role" data-role-id="${role.id}">
                  ${trustedHtml(renderRoleOption(role, roleIds.has(role.id)))}
                </button>
              `)}
            </div>
          </div>
        ` : ''}
        ${admin.adminRole ? renderMenuRow({
          action: 'toggle-admin',
          roleId: admin.adminRole.id,
          icon: admin.isAdmin ? 'remove_moderator' : 'shield_person',
          label: admin.isAdmin ? t('userMenu.removeAdmin') : t('userMenu.promoteToAdmin'),
        }) : ''}
        ${admin.kickVoice ? renderMenuRow({ action: 'kick-voice', icon: 'logout', label: t('userMenu.kickFromVoice'), danger: true }) : ''}
        ${admin.kickMember ? renderMenuRow({ action: 'kick-member', icon: 'person_remove', label: t('userMenu.kickMember'), danger: true }) : ''}
        ${admin.ban ? renderMenuRow({ action: 'ban-identity', icon: 'gavel', label: t('identity.banAction'), danger: true }) : ''}
      </div>
      ` : ''}
    `;

    if (phone) {
      // Closes on the click, not on the press: otherwise the tap would go on to what is behind the sheet.
      this.scrimEl = document.createElement('div');
      this.scrimEl.className = 'user-context-scrim';
      this.scrimEl.addEventListener('click', () => this.close());
      document.body.appendChild(this.scrimEl);
    }
    document.body.appendChild(this.menuEl);

    if (targetActivity) this.startElapsedTicker(targetActivity.startedAt);

    this.updateSliderTrackFill(currentVol);
    this.updateActiveQuickButton(currentVol);

    const rect = this.menuEl.getBoundingClientRect();
    const margin = UserContextMenu.VIEWPORT_MARGIN_PX;
    let posX = x;
    let posY = y;

    if (posX + rect.width > window.innerWidth - margin) posX = window.innerWidth - rect.width - margin;
    if (posY + rect.height > window.innerHeight - margin) posY = window.innerHeight - rect.height - margin;
    if (posX < margin) posX = margin;
    if (posY < margin) posY = margin;

    this.menuEl.style.left = `${posX}px`;
    this.menuEl.style.top = `${posY}px`;
    const owner = topModal();
    if (owner) this.unbindGlobalListeners.push(ownSurface(this.menuEl, owner));
    animateEnter(this.menuEl);

    this.attachEvents(user, targetPermissionMuted);
    this.focusables(this.menuEl)[0]?.focus({ preventScroll: true });
  }

  /** Who this is, as the app's member card tells it: name, tags and presence. */
  private renderCardIdentity(user: UserSummary, isSelf: boolean): SafeHtml {
    const presence = memberPresence(user);
    const custom = presence.kind === 'custom' ? presence.customStatus : null;
    return html`
      <div class="context-menu-name-row">
        <span class="context-menu-nickname">${user.nickname}</span>
        ${isSelf ? html`<span class="member-badge-you">${t('common.you')}</span>` : ''}
        ${user.id === serverStore.ownerId ? html`<span class="member-badge-you">${t('roles.ownerBadge')}</span>` : ''}
        ${user.isBot ? html`<span class="member-badge-bot">BOT</span>` : ''}
      </div>
      <span class="context-menu-presence">
        <span class="status-indicator ${presence.kind}"${custom ? html` style="${customStatusDotStyle(custom)}"` : ''} aria-hidden="true"></span>
        ${custom?.emoji ? `${custom.emoji} ` : ''}${presence.text}
      </span>`;
  }

  /** What Tab and the arrows move through: the menu's controls, or an open submenu's. */
  private focusables(scope: HTMLElement): HTMLElement[] {
    return [...scope.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]')]
      .filter((element) => element.getClientRects().length > 0);
  }

  /**
   * Keyboard movement in the menu: Tab and Shift+Tab go round inside it, the
   * up and down arrows step between its controls (the volume slider keeps
   * them), the right arrow opens a submenu and the left one closes it.
   */
  private moveFocus(event: KeyboardEvent): void {
    const menu = this.menuEl;
    const active = document.activeElement;
    if (!menu || !(active instanceof HTMLElement)) return;
    const openWrap = [...this.submenus.keys()].find((wrap) => wrap.classList.contains('open'));
    const openSubmenu = openWrap ? this.submenus.get(openWrap) : undefined;
    const scope = openSubmenu?.contains(active) ? openSubmenu : menu.contains(active) ? menu : null;
    if (!scope) return;
    const items = this.focusables(scope);
    const index = items.indexOf(active);
    if (event.key === 'Tab') {
      event.preventDefault();
      const next = items[(index + (event.shiftKey ? -1 : 1) + items.length) % items.length];
      next?.focus({ preventScroll: true });
      return;
    }
    if (scope === openSubmenu && event.key === 'ArrowLeft') {
      event.preventDefault();
      this.openOnlySubmenu(null);
      openWrap?.querySelector<HTMLElement>('.ctx-submenu-trigger')?.focus({ preventScroll: true });
      return;
    }
    if (event.key === 'ArrowRight' && active.classList.contains('ctx-submenu-trigger')) {
      const wrap = active.closest<HTMLElement>('.ctx-submenu-wrap');
      const submenu = wrap ? this.submenus.get(wrap) : undefined;
      if (!wrap || !submenu) return;
      event.preventDefault();
      this.openOnlySubmenu(wrap);
      this.focusables(submenu)[0]?.focus({ preventScroll: true });
      return;
    }
    if (active instanceof HTMLInputElement && active.type === 'range') return;
    const next = nextIndex(event.key, index, items.length);
    if (next === null) return;
    event.preventDefault();
    items[next].focus({ preventScroll: true });
  }

  /**
   * Submenus open in <body>, as in the app's other context menus: inside the
   * menu they would be clipped by its scrolling and carried by its entrance
   * motion. They open beside the menu, on the side with room, and are nudged
   * up when a long list would run past the bottom (#258).
   */
  private placeSubmenu(wrap: HTMLElement, submenu: HTMLElement): void {
    if (!this.menuEl) return;
    const margin = UserContextMenu.VIEWPORT_MARGIN_PX;
    const gap = UserContextMenu.SUBMENU_GAP_PX;
    // The menu's layout box, not its rect: an entrance transform would shrink it and
    // put the submenu over the menu once the motion ends.
    const menu = { left: this.menuEl.offsetLeft, right: this.menuEl.offsetLeft + this.menuEl.offsetWidth };
    const row = wrap.getBoundingClientRect();
    // As a sheet it has the menu's own place, in CSS.
    if (this.scrimEl) return;
    submenu.style.maxHeight = `${Math.max(0, Math.min(UserContextMenu.SUBMENU_MAX_HEIGHT_PX, window.innerHeight - margin * 2))}px`;
    // offset* ignore the entrance transform, which would shrink the measured box.
    const width = submenu.offsetWidth;
    const height = submenu.offsetHeight;
    const spaceRight = window.innerWidth - margin - menu.right - gap;
    const spaceLeft = menu.left - margin - gap;
    const left = width <= spaceRight || spaceRight >= spaceLeft ? menu.right + gap : menu.left - gap - width;
    submenu.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - margin - width))}px`;
    submenu.style.top = `${Math.max(margin, Math.min(row.top, window.innerHeight - margin - height))}px`;
  }

  private setSubmenuOpen(wrap: HTMLElement, open: boolean): void {
    if (wrap.classList.contains('open') === open) return;
    const submenu = this.submenus.get(wrap);
    wrap.classList.toggle('open', open);
    wrap.querySelector('.ctx-submenu-trigger')?.setAttribute('aria-expanded', String(open));
    if (!submenu) return;
    if (open && submenu.parentElement !== document.body) document.body.appendChild(submenu);
    setSurfaceVisible(submenu, open, 'popover');
    if (open) this.placeSubmenu(wrap, submenu);
  }

  /** Only one submenu is open at a time, so "Move" never hangs open next to "Roles". */
  private openOnlySubmenu(wrap: HTMLElement | null): void {
    window.clearTimeout(this.submenuCloseTimer);
    for (const other of this.submenus.keys()) {
      if (other !== wrap) this.setSubmenuOpen(other, false);
    }
    if (wrap) this.setSubmenuOpen(wrap, true);
  }

  private closeSubmenuSoon(wrap: HTMLElement): void {
    window.clearTimeout(this.submenuCloseTimer);
    this.submenuCloseTimer = window.setTimeout(() => this.setSubmenuOpen(wrap, false), UserContextMenu.SUBMENU_CLOSE_DELAY_MS);
  }

  private getVolumeIcon(volume: number): string {
    if (volume === 0) return 'volume_off';
    if (volume <= 50) return 'volume_down';
    return 'volume_up';
  }

  private updateSliderTrackFill(volume: number): void {
    const slider = this.menuEl?.querySelector('#ctx-volume-slider') as HTMLInputElement | null;
    if (slider) {
      const percentage = Math.max(0, Math.min(100, (volume / 200) * 100));
      slider.style.setProperty('--slider-fill', `${percentage}%`);
      // Vermelho quando acima de 100% para indicar amplificação
      slider.style.setProperty('--slider-color', volume > 100 ? 'var(--danger)' : 'var(--accent-primary)');
    }
  }

  private renderVolumePreset(volume: number, currentVol: number): string {
    const label = volume === 0 ? t('userMenu.volumeMuted') : `${volume}%`;
    const title = volume === 0 ? t('userMenu.muteUserTitle') : volume === 100 ? t('userMenu.restoreVolume') : `${volume}%`;
    return `<button type="button" id="ctx-vol-${volume}" class="btn-ctx-quick${volume === currentVol ? ' active' : ''}" data-volume="${volume}" title="${title}">${label}</button>`;
  }

  private updateActiveQuickButton(volume: number): void {
    this.menuEl?.querySelectorAll<HTMLElement>('.btn-ctx-quick').forEach((button) => {
      button.classList.toggle('active', button.dataset.volume === String(volume));
    });
  }

  private applyVolume(user: UserSummary, volume: number, timing: SaveTiming = 'now'): void {
    const clamped = Math.max(0, Math.min(200, Math.round(volume)));
    const badge = this.menuEl?.querySelector('#ctx-volume-badge');
    const icon = this.menuEl?.querySelector('#ctx-volume-icon');
    const slider = this.menuEl?.querySelector('#ctx-volume-slider') as HTMLInputElement | null;

    if (badge) badge.textContent = `${clamped}%`;
    if (icon) icon.textContent = this.getVolumeIcon(clamped);
    if (slider && parseInt(slider.value, 10) !== clamped) {
      slider.value = clamped.toString();
    }

    this.updateSliderTrackFill(clamped);
    this.updateActiveQuickButton(clamped);

    const sessionId = this.resolveVolumeTarget(user);
    settingsStore.setUserVolume(sessionId, clamped, timing);
    webRtcManager.setPeerVolume(sessionId, clamped);
  }

  /**
   * Same command and feedback as the Members tab. Resolves whether the role
   * changed; a refusal is reported even if the menu was closed meanwhile.
   */
  private async changeRole(userId: string, roleId: string, assign: boolean): Promise<boolean> {
    const client = getActiveNetworkClient();
    const store = getActiveServerStore();
    try {
      const change = await changeMemberRole((...message) => client.sendRequest(...message), store, userId, roleId, assign);
      if (getActiveNetworkClient() === client) showSuccessToast(memberRoleChangedMessage(assign, change));
      return true;
    } catch (err: unknown) {
      if (getActiveNetworkClient() === client) {
        showErrorToast(err instanceof Error && err.message.trim() ? err.message : t('userMenu.actionFailed'));
      }
      return false;
    }
  }

  /**
   * Same confirmation and rules as the Members tab. The question is dropped if
   * the server on screen changes, so the answer never reaches another server.
   */
  private kickMember(user: UserSummary): void {
    const client = getActiveNetworkClient();
    const store = getActiveServerStore();
    const controller = new AbortController();
    const unbind = appEvents.on('session.changed', () => controller.abort());
    void kickMember((...message) => client.sendRequest(...message), store, user.id, controller.signal)
      .catch((err: unknown) => {
        if (getActiveNetworkClient() === client) reportError(errorMessage(err, t('userMenu.actionFailed')));
      })
      .finally(unbind);
  }

  private async runAdminAction(action: () => Promise<unknown>): Promise<void> {
    const menu = this.menuEl;
    try {
      await action();
      if (this.menuEl === menu) this.close();
    } catch (err: unknown) {
      if (this.menuEl === menu) reportError(errorMessage(err, t('userMenu.actionFailed')));
    }
  }

  private async attachModerationEvents(user: UserSummary, targetPermissionMuted = false): Promise<void> {
    const menu = this.menuEl;
    const mute = menu?.querySelector<HTMLButtonElement>('[data-action="server-mute"]');
    const deafen = menu?.querySelector<HTMLButtonElement>('[data-action="server-deafen"]');
    if (!menu || (!mute && !deafen)) return;
    const client = getActiveNetworkClient();
    const targetUserId = this.isSelf(user) && serverStore.currentUser ? serverStore.currentUser.id : user.id;
    try {
      const response = await client.sendRequest<unknown>(MessageType.ADMIN_GET_VOICE_RESTRICTIONS, {
        targetUserId,
      } satisfies AdminVoiceRestrictionsGetPayload);
      if (this.menuEl !== menu) return;
      const parsed = voiceRestrictionsUpdatedSchema.safeParse(response);
      if (!parsed.success || parsed.data.userId !== targetUserId) throw new Error(t('userMenu.actionFailed'));
      let restrictions = parsed.data;
      let busy = false;
      // Applying a server mute or deafen stops the person from speaking or hearing: it reads as a danger action.
      const setDanger = (button: HTMLButtonElement, applying: boolean) => {
        button.classList.toggle('danger', applying);
      };
      const updateLabels = () => {
        if (this.menuEl !== menu) return;
        if (mute) {
          setMenuRow(mute, restrictions.serverMuted ? 'mic' : 'mic_off',
            t(restrictions.serverMuted ? 'userMenu.serverUnmute' : 'userMenu.serverMute'));
          setDanger(mute, !restrictions.serverMuted);
          const blockedUnmute = targetPermissionMuted && restrictions.serverMuted;
          mute.disabled = busy || blockedUnmute;
          mute.setAttribute('aria-busy', String(busy));
          mute.title = blockedUnmute ? t('permissions.permissionMuted') : '';
        }
        if (deafen) {
          setMenuRow(deafen, restrictions.serverDeafened ? 'headphones' : 'headset_off',
            t(restrictions.serverDeafened ? 'userMenu.serverUndeafen' : 'userMenu.serverDeafen'));
          setDanger(deafen, !restrictions.serverDeafened);
          deafen.disabled = busy;
          deafen.setAttribute('aria-busy', String(busy));
        }
      };
      const act = (action: () => Promise<unknown>) => {
        if (busy || this.menuEl !== menu) return;
        busy = true;
        updateLabels();
        void this.runAdminAction(action).finally(() => {
          busy = false;
          updateLabels();
        });
      };
      mute?.addEventListener('click', () => act(() => client.sendRequest(MessageType.ADMIN_MUTE_USER, {
        targetUserId, muted: !restrictions.serverMuted,
      } satisfies AdminMuteUserPayload)));
      deafen?.addEventListener('click', () => act(() => client.sendRequest(MessageType.ADMIN_DEAFEN_USER, {
        targetUserId, deafened: !restrictions.serverDeafened,
      } satisfies AdminDeafenUserPayload)));
      this.unbindGlobalListeners.push(appEvents.on('i18n.language_changed', updateLabels));
      this.unbindGlobalListeners.push(appEvents.on('server.voice_restrictions_updated', () => {
        if (serverStore.currentUser?.id !== targetUserId) return;
        restrictions = { userId: targetUserId, ...serverStore.voiceRestrictions };
        updateLabels();
      }));
      updateLabels();
    } catch (err: unknown) {
      if (this.menuEl !== menu) return;
      this.close();
      reportError(errorMessage(err, t('userMenu.actionFailed')));
    }
  }

  /** "Mutar microfone" or "Ensurdecer": the person's own mute or deafen, which they can undo (voice-soft-mute). */
  private renderSoftMuteRow(action: SoftMuteAction, option: SoftMuteOption): SafeHtml | string {
    if (option === 'hidden') return '';
    const deafen = action === 'deafen';
    const label = option === 'already'
      ? t(deafen ? 'userMenu.softDeafenAlready' : 'userMenu.softMuteAlready')
      : t(deafen ? 'userMenu.softDeafen' : 'userMenu.softMute');
    return renderMenuRow({
      action: deafen ? 'soft-deafen' : 'soft-mute',
      icon: deafen ? 'hearing_disabled' : 'voice_over_off',
      label,
      title: option === 'already' ? label : t(deafen ? 'userMenu.softDeafenHint' : 'userMenu.softMuteHint'),
      disabled: option === 'already',
    });
  }

  private isSelf(user: UserSummary): boolean {
    return user.id === serverStore.currentUser?.id ||
      !!user.clientId && (
        user.clientId === connectionStore.clientId ||
        user.clientId === serverStore.currentUser?.clientId
      );
  }

  /** Public key of a person who can be befriended from this menu (#743). */
  private friendTarget(user: UserSummary, isSelf: boolean): string | null {
    if (isSelf || user.isBot || !user.publicKey || !dmStore.available) return null;
    try {
      const key = normalizePublicKeyHex(user.publicKey);
      return key === dmStore.snapshot.me?.publicKey ? null : key;
    } catch {
      return null;
    }
  }

  private renderFriendSection(user: UserSummary, isSelf: boolean): string {
    const key = this.friendTarget(user, isSelf);
    if (!key) return '';
    const peer = dmStore.peer(key);
    const button = (friendAction: string, icon: string, label: string, danger = false) =>
      renderMenuRow({ friendAction, icon, label, danger });
    const buttons: SafeHtml[] = [];
    if (peer?.blocked) {
      buttons.push(button('unblock', 'lock_open', t('home.unblockUser')));
    } else {
      switch (peer?.relation) {
        case 'friend':
          buttons.push(button('message', 'chat', t('dm.sendMessage')));
          break;
        case 'incoming':
          buttons.push(button('accept', 'person_add', t('home.acceptRequest')), button('decline', 'person_remove', t('home.declineRequest')));
          break;
        case 'outgoing':
          buttons.push(button('cancel', 'close', t('home.cancelRequest')));
          break;
        default:
          buttons.push(button('add', 'person_add', t('dm.addFriend')));
      }
      buttons.push(button('block', 'block', t('home.blockUser'), true));
    }
    return html`<div class="context-menu-actions">${buttons}</div><div class="context-menu-divider"></div>`.toString();
  }

  private attachFriendEvents(user: UserSummary): void {
    const key = this.friendTarget(user, this.isSelf(user));
    if (!key || !this.menuEl) return;
    const avatar = user.avatarUrl ? getAvatarUrl(user.avatarUrl) : null;
    this.menuEl.querySelectorAll<HTMLButtonElement>('[data-friend-action]').forEach((button) => {
      button.addEventListener('click', () => {
        const action = button.dataset.friendAction;
        this.close();
        // Keeps the server nickname/avatar so Home can show this person later.
        dmStore.observe(key, user.nickname, avatar);
        switch (action) {
          case 'add': void sendFriendRequest(key, user.nickname); break;
          case 'message': openDirectMessage(key); break;
          case 'accept': void reportDmFailure(dmStore.acceptFriend(key), key, user.nickname); break;
          case 'decline': void reportDmFailure(dmStore.declineFriend(key), key, user.nickname); break;
          case 'cancel': void reportDmFailure(dmStore.cancelFriendRequest(key), key, user.nickname); break;
          case 'unblock': void reportDmFailure(dmStore.unblock(key), key, user.nickname); break;
          case 'block': void confirmBlock({ publicKey: key, nickname: user.nickname }); break;
        }
      });
    });
  }

  private updateSelfControls(): void {
    const mute = this.menuEl?.querySelector<HTMLButtonElement>('[data-action="self-mute"]');
    const deafen = this.menuEl?.querySelector<HTMLButtonElement>('[data-action="self-deafen"]');
    if (mute) {
      const label = t(voiceStore.isMuted ? 'stage.unmuteMic' : 'stage.muteMic');
      setMenuRow(mute, voiceStore.isMuted ? 'mic' : 'mic_off', label);
      mute.setAttribute('aria-pressed', String(voiceStore.isMuted));
      mute.title = getVoiceControlModeration().muteReason ?? label;
      mute.disabled = voiceStore.permissionMuted;
    }
    if (deafen) {
      const label = t(voiceStore.isDeafened ? 'main.undeafen' : 'main.deafen');
      setMenuRow(deafen, voiceStore.isDeafened ? 'headphones' : 'headset_off', label);
      deafen.setAttribute('aria-pressed', String(voiceStore.isDeafened));
      deafen.title = getVoiceControlModeration().deafenReason ?? label;
    }
  }

  /**
   * The connection a kick or move should target: the exact session
   * the menu was opened from, else any session of that person in voice (#309).
   */
  private resolveVoiceTarget(user: UserSummary): ParticipantViewModel | undefined {
    const exact = participantManager.get(user.sessionId || '');
    if (exact?.voiceState) return exact;
    // A local profile must never fall back to another device of the same person.
    if (this.isSelf(user)) {
      if (user.sessionId && !serverStore.isMySession(user.sessionId)) return exact;
      return participantManager.get(serverStore.currentUser?.sessionId || '');
    }
    return participantManager.getByUserId(user.id) ?? exact;
  }

  /**
   * The connection the volume slider applies to (#363). Volume is per device,
   * so it targets the exact session the menu was opened from; the voice-target
   * fallback covers menus opened from the member list, where the summary
   * describes the person rather than one of their connections.
   */
  private resolveVolumeTarget(user: UserSummary): string {
    return user.sessionId || this.resolveVoiceTarget(user)?.user.sessionId || '';
  }

  private attachEvents(user: UserSummary, targetPermissionMuted = false): void {
    if (!this.menuEl) return;
    this.attachFriendEvents(user);
    this.menuEl.querySelector('[data-action="ban-identity"]')?.addEventListener('click', () => {
      this.close();
      openIdentityBanDialog(user.id);
    });
    this.menuEl.querySelector('[data-action="kick-member"]')?.addEventListener('click', () => {
      this.close();
      this.kickMember(user);
    });

    this.menuEl.querySelector('[data-action="ask-to-watch-game"]')?.addEventListener('click', () => {
      this.close();
      void gameShareRequests.ask({ id: user.id, nickname: user.nickname });
    });

    this.menuEl.querySelector('[data-action="call-attention"]')?.addEventListener('click', () => {
      this.close();
      void voiceAttention.call({ id: user.id, nickname: user.nickname });
    });

    this.menuEl.querySelector('[data-action="invite-to-voice"]')?.addEventListener('click', () => {
      this.close();
      void voiceInvite.call({ id: user.id, nickname: user.nickname });
    });

    for (const action of ['mute', 'deafen'] as const) {
      this.menuEl.querySelector(`[data-action="soft-${action}"]`)?.addEventListener('click', () => {
        const client = getActiveNetworkClient();
        this.close();
        void voiceSoftMute.apply(client, { id: user.id, nickname: user.nickname }, action);
      });
    }

    if (user.isBot) {
      const settingsAction = botSettingsMenuItem(user.id, getActiveNetworkClient(), getActiveServerStore());
      this.menuEl.querySelector('[data-action="bot-settings"]')?.addEventListener('click', () => {
        this.close();
        settingsAction.onClick();
      });
    }

    for (const event of ['network.disconnected', 'voice.channel_changed', 'session.changed'] as const) {
      this.unbindGlobalListeners.push(appEvents.on(event, () => this.close()));
    }
    if (this.isSelf(user)) {
      this.menuEl.querySelector('[data-action="self-mute"]')?.addEventListener('click', toggleMicrophoneMute);
      this.menuEl.querySelector('[data-action="self-deafen"]')?.addEventListener('click', toggleAudioDeafen);
      this.updateSelfControls();
      for (const event of ['voice.state_updated', 'server.voice_restrictions_updated', 'i18n.language_changed'] as const) {
        this.unbindGlobalListeners.push(appEvents.on(event, () => this.updateSelfControls()));
      }
    }

    const slider = this.menuEl.querySelector('#ctx-volume-slider') as HTMLInputElement | null;
    // Every step is heard at once; the volume is saved where the slider stops.
    slider?.addEventListener('input', () => this.applyVolume(user, parseInt(slider.value, 10), 'soon'));
    // Only a released drag snaps: arrow keys must still reach 74% or 76%.
    let dragged = false;
    slider?.addEventListener('pointerdown', () => { dragged = true; });
    slider?.addEventListener('change', () => {
      const volume = parseInt(slider.value, 10);
      const snapped = Math.round(volume / VOLUME_SNAP_STEP) * VOLUME_SNAP_STEP;
      if (dragged && snapped !== volume && Math.abs(snapped - volume) <= VOLUME_SNAP_RANGE) this.applyVolume(user, snapped, 'soon');
      dragged = false;
      settingsStore.save();
    });
    slider?.addEventListener('wheel', (event) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      const volume = parseInt(slider.value, 10);
      const next = event.deltaY < 0
        ? Math.floor(volume / VOLUME_WHEEL_STEP) * VOLUME_WHEEL_STEP + VOLUME_WHEEL_STEP
        : Math.ceil(volume / VOLUME_WHEEL_STEP) * VOLUME_WHEEL_STEP - VOLUME_WHEEL_STEP;
      this.applyVolume(user, next, 'soon');
    }, { passive: false });
    const avatarButton = this.menuEl.querySelector<HTMLButtonElement>('#ctx-view-avatar');
    avatarButton?.addEventListener('click', () => {
      // O menu some ao abrir a foto: deixá-lo por cima do lightbox só atrapalha.
      this.close();
      if (user.avatarUrl) openAvatarViewer(user.avatarUrl, user.nickname);
    });

    this.menuEl.querySelectorAll<HTMLButtonElement>('.btn-ctx-quick[data-volume]').forEach((button) => {
      button.addEventListener('click', () => this.applyVolume(user, Number(button.dataset.volume)));
    });
    // A click toggles a submenu for keyboard and touch; a mouse opens it by hovering and
    // leaving closes it after a short delay, so the pointer can reach it (#258). Touch has
    // no hover: its tap fires enter and, on lifting, leave, which would close what it opened.
    this.menuEl.querySelectorAll<HTMLElement>('.ctx-submenu-wrap').forEach((wrap) => {
      const trigger = wrap.querySelector<HTMLButtonElement>('.ctx-submenu-trigger');
      const submenu = wrap.querySelector<HTMLElement>('.ctx-submenu');
      if (!submenu) return;
      submenu.hidden = true;
      submenu.style.display = 'flex';
      this.submenus.set(wrap, submenu);
      this.unbindGlobalListeners.push(ownSurface(submenu, wrap));
      submenu.querySelector('.ctx-submenu-back')?.addEventListener('click', () => {
        this.openOnlySubmenu(null);
        trigger?.focus({ preventScroll: true });
      });
      let pressedWith = '';
      trigger?.addEventListener('pointerdown', (e) => { pressedWith = e.pointerType; });
      trigger?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        // The mouse already opened it on its way in: its click keeps it open instead of closing it.
        const hovered = e.detail !== 0 && pressedWith === 'mouse';
        pressedWith = '';
        const opening = hovered || !wrap.classList.contains('open');
        this.openOnlySubmenu(opening ? wrap : null);
        // From the keyboard (no pointer, detail 0) the opened list takes the focus.
        if (opening && e.detail === 0) this.focusables(submenu)[0]?.focus({ preventScroll: true });
      });
      const hovering = (e: PointerEvent) => e.pointerType === 'mouse';
      wrap.addEventListener('pointerenter', (e) => { if (hovering(e)) this.openOnlySubmenu(wrap); });
      wrap.addEventListener('pointerleave', (e) => { if (hovering(e)) this.closeSubmenuSoon(wrap); });
      submenu.addEventListener('pointerenter', (e) => { if (hovering(e)) window.clearTimeout(this.submenuCloseTimer); });
      submenu.addEventListener('pointerleave', (e) => { if (hovering(e)) this.closeSubmenuSoon(wrap); });
    });
    // An open submenu is placed against the viewport, so it would drift off its row.
    this.menuEl.addEventListener('scroll', () => this.openOnlySubmenu(null), { passive: true });
    this.unbindGlobalListeners.push(() => window.clearTimeout(this.submenuCloseTimer));

    void this.attachModerationEvents(user, targetPermissionMuted);

    this.menuEl.querySelector('[data-action="kick-voice"]')?.addEventListener('click', () => {
      const state = this.resolveVoiceTarget(user)?.voiceState;
      if (!state) return this.close();
      void this.runAdminAction(() => networkClient.sendRequest(MessageType.ADMIN_KICK_VOICE, {
        targetSessionId: state.sessionId,
      }));
    });

    this.menuEl.querySelectorAll('[data-action="move-user"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const channelId = btn.getAttribute('data-channel-id');
        if (!channelId) return;
        if (warnIfMoveBlocked(user.id, user.nickname, channelId)) {
          this.close();
          return;
        }
        const state = this.resolveVoiceTarget(user)?.voiceState;
        if (!state) return this.close();
        void this.runAdminAction(() => networkClient.sendRequest(MessageType.ADMIN_MOVE_USER, {
          targetSessionId: state.sessionId,
          channelId,
        }));
      });
    });

    this.menuEl.querySelectorAll<HTMLButtonElement>('[data-action="toggle-role"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const roleId = btn.dataset.roleId;
        if (!roleId || btn.disabled) return;
        const assign = !serverStore.getUserRoleIds(user.id).includes(roleId);
        const check = btn.querySelector('.role-option-check');
        check?.classList.toggle('checked', assign);
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        void this.changeRole(user.id, roleId, assign).then((changed) => {
          if (!changed) check?.classList.toggle('checked', !assign);
          btn.disabled = false;
          btn.removeAttribute('aria-busy');
        });
      });
    });

    const adminBtn = this.menuEl.querySelector<HTMLButtonElement>('[data-action="toggle-admin"]');
    adminBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const roleId = adminBtn.dataset.roleId;
      if (!roleId || adminBtn.disabled) return;
      const menu = this.menuEl;
      adminBtn.disabled = true;
      adminBtn.setAttribute('aria-busy', 'true');
      void this.changeRole(user.id, roleId, !serverStore.getUserRoleIds(user.id).includes(roleId)).then((changed) => {
        if (this.menuEl !== menu) return;
        if (changed) { this.close(); return; }
        adminBtn.disabled = false;
        adminBtn.removeAttribute('aria-busy');
      });
    });

    const handleOutsideClick = (e: MouseEvent | PointerEvent) => {
      if (!this.menuEl || !(e.target instanceof Node) || ownsSurface(this.menuEl, e.target)) return;
      // The anchor's own click toggles the menu; closing here would reopen it right after.
      if (e.type === 'pointerdown' && (this.anchor?.contains(e.target) || e.target === this.scrimEl)) return;
      this.close();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        const openWrap = [...this.submenus.keys()].find((wrap) => wrap.classList.contains('open'));
        if (openWrap && this.submenus.get(openWrap)?.contains(document.activeElement)) {
          this.openOnlySubmenu(null);
          openWrap.querySelector<HTMLElement>('.ctx-submenu-trigger')?.focus({ preventScroll: true });
          return;
        }
        this.close();
        return;
      }
      this.moveFocus(e);
    };
    const handleWindowResize = () => this.close();

    const listenerTimer = window.setTimeout(() => {
      document.addEventListener('pointerdown', handleOutsideClick, true);
      document.addEventListener('contextmenu', handleOutsideClick, true);
      window.addEventListener('keydown', handleKeyDown, true);
      window.addEventListener('resize', handleWindowResize);
    }, 10);

    this.unbindGlobalListeners.push(() => {
      window.clearTimeout(listenerTimer);
      document.removeEventListener('pointerdown', handleOutsideClick, true);
      document.removeEventListener('contextmenu', handleOutsideClick, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleWindowResize);
    });
  }

  /**
   * The counter is the only part of the menu that changes while it is open, so
   * it ticks on its own instead of re-rendering everything each second.
   */
  private startElapsedTicker(startedAt: number): void {
    const field = this.menuEl?.querySelector<HTMLElement>('[data-activity-elapsed]');
    if (!field) return;
    const timer = window.setInterval(() => {
      field.textContent = formatElapsed(startedAt);
    }, 1000);
    this.unbindGlobalListeners.push(() => window.clearInterval(timer));
  }

  /** A left click opens the menu from `anchor`, or closes it when it is already open from there. */
  public toggle(x: number, y: number, user: UserSummary, anchor: Element): void {
    if (this.menuEl !== null && this.anchor === anchor) this.close();
    else this.open(x, y, user, anchor);
  }

  public close(): void {
    const menu = this.menuEl;
    const anchor = this.anchor;
    this.anchor = null;
    const active = document.activeElement;
    // Focus that was in the menu goes back to the row it came from, not to the page's start.
    const focusWasInside = !!menu && active instanceof Node && (ownsSurface(menu, active) || active === document.body);
    this.unbindGlobalListeners.forEach((u) => u());
    this.unbindGlobalListeners = [];
    window.clearTimeout(this.submenuCloseTimer);
    for (const submenu of this.submenus.values()) {
      if (submenu.parentElement !== document.body) continue;
      if (submenu.hidden) submenu.remove();
      else removeWithMotion(submenu);
    }
    this.submenus.clear();
    if (this.scrimEl) removeWithMotion(this.scrimEl);
    this.scrimEl = null;
    if (this.menuEl) {
      removeWithMotion(this.menuEl);
      this.menuEl = null;
    }
    // A dialog the menu opened keeps the focus; the row behind it does not take it back.
    const modal = topModal();
    if (focusWasInside && anchor instanceof HTMLElement && anchor.isConnected && (!modal || modal.contains(anchor))) anchor.focus({ preventScroll: true });
  }
}

/**
 * Time since the match began, clamped at zero: `startedAt` comes from the other
 * person's clock, and a skewed one must not render a negative counter.
 */
export const userContextMenu = new UserContextMenu();

interface MenuRow {
  icon: string;
  label: string;
  action?: string;
  friendAction?: string;
  roleId?: string;
  danger?: boolean;
  /** Disabled until the current state arrives from the server. */
  loading?: boolean;
  disabled?: boolean;
  title?: string;
  /** A line under the label, such as why the row is disabled. */
  note?: string;
  submenu?: boolean;
}

/** Every action is a row like the app's other context menus: icon, label, and red only when destructive. */
function renderMenuRow(row: MenuRow): SafeHtml {
  const classes = ['server-dropdown-item', row.danger ? 'danger' : '', row.submenu ? 'ctx-submenu-trigger' : '']
    .filter(Boolean).join(' ');
  return html`<button type="button" class="${classes}"${row.action ? html` data-action="${row.action}"` : ''}${
    row.friendAction ? html` data-friend-action="${row.friendAction}"` : ''}${
    row.roleId ? html` data-role-id="${row.roleId}"` : ''}${
    row.title ? html` title="${row.title}"` : ''}${
    row.loading ? trustedHtml(' disabled aria-busy="true"') : row.disabled ? trustedHtml(' disabled') : ''}${
    row.submenu ? trustedHtml(' aria-haspopup="menu" aria-expanded="false"') : ''}>
    <span class="material-symbols-outlined md-18" aria-hidden="true" data-row-icon>${row.icon}</span>
    ${row.note
      ? html`<span class="context-menu-row-text"><span class="context-menu-row-label" data-row-label>${row.label}</span><span class="context-menu-row-note">${row.note}</span></span>`
      : html`<span class="context-menu-row-label" data-row-label>${row.label}</span>`}
    ${row.submenu ? trustedHtml('<span class="material-symbols-outlined md-18 context-menu-trailing" aria-hidden="true">chevron_right</span>') : ''}
  </button>`;
}

function setMenuRow(button: HTMLButtonElement, icon: string, label: string): void {
  const iconEl = button.querySelector('[data-row-icon]');
  const labelEl = button.querySelector('[data-row-label]');
  if (iconEl) iconEl.textContent = icon;
  if (labelEl) labelEl.textContent = label;
}
