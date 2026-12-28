import { Permission, type UserSummary } from '@monky/shared';
import { serverStore, type ServerStore } from '../../../stores/serverStore';
import { getAvatarUrl } from '../../../utils/avatar';
import { html, trustedHtml, type HtmlValue, type SafeHtml } from '../../../utils/html';
import { renderRoleTags } from '../../../utils/roleTags';
import { renderSearchField, syncSearchField } from '../../../utils/formControls';
import { canBanIdentity, canManageIdentityBans } from '../../../utils/identityBan';
import { t } from '../../../i18n';
import { openIdentityBansDialog } from '../../IdentityBansDialog';
import { renderSettingsCard, renderSettingsSection } from '../../settings/settingsLayout';
import type { ServerSettingsContext } from '../ServerSettingsContext';

const VISIBLE_ROLE_TAGS = 2;

/** Case- and accent-insensitive form used to match member names. */
export function normalizeMemberQuery(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase().trim();
}

/**
 * Shows only the member cards whose name matches the search. Run again after
 * the cards are redrawn, since a refresh rebuilds them unfiltered.
 */
export function filterServerMembers(root: ParentNode): void {
  const input = root.querySelector<HTMLInputElement>('#server-members-search');
  const query = normalizeMemberQuery(input?.value ?? '');
  const rows = [...root.querySelectorAll<HTMLElement>('#server-members-list [data-member-name]')];
  let shown = 0;
  for (const row of rows) {
    const matches = !query || normalizeMemberQuery(row.dataset.memberName ?? '').includes(query);
    row.hidden = !matches;
    if (matches) shown += 1;
  }
  if (input) syncSearchField(input);
  const empty = root.querySelector<HTMLElement>('[data-server-members-empty]');
  if (empty) empty.hidden = !query || shown > 0;
  const count = root.querySelector<HTMLElement>('[data-server-members-count]');
  if (count) {
    count.hidden = !query;
    count.textContent = query ? t('roles.membersShown', { shown, total: rows.length }) : '';
  }
}

/**
 * A person in a settings list: avatar, name and badges, a line about them and
 * the control at the right. Searches find the card by `data-member-name`.
 */
export function renderMemberCard(store: ServerStore, member: UserSummary, options: { description?: HtmlValue; control: SafeHtml }): SafeHtml {
  const offline = member.status === 'DISCONNECTED';
  const adminRole = store.getAdminRole();
  const badges = [
    member.id === store.currentUser?.id ? html`<span class="member-badge-you">${t('common.you')}</span>` : null,
    member.id === store.ownerId ? html`<span class="member-badge-you">${t('roles.ownerBadge')}</span>` : null,
    adminRole && store.getUserRoleIds(member.id).includes(adminRole.id) ? html`<span class="member-badge-you">${t('roles.adminBadge')}</span>` : null,
    offline ? html`<span class="member-badge-offline">${t('roles.offlineBadge')}</span>` : null,
  ].filter((badge): badge is SafeHtml => badge !== null);
  return renderSettingsCard({
    item: true,
    media: html`<img class="settings-card-avatar" src="${getAvatarUrl(member.avatarUrl)}" alt="" data-fallback="avatar"${offline ? html` data-offline` : null}>`,
    title: member.nickname,
    badges: badges.length ? html`${badges}` : null,
    description: options.description,
    control: options.control,
    attributes: html`data-member-id="${member.id}" data-member-name="${member.nickname}"`,
  });
}

/** The member cards alone: refreshing them keeps the search field and its focus. */
export function renderServerMemberCards(store: ServerStore = serverStore): string {
  const members = store.getHumanMembersInDisplayOrder().sort((a, b) => a.nickname.localeCompare(b.nickname));
  const actionsUnavailable = (userId: string) => !store.hasPermission(Permission.MANAGE_ROLES)
    && !store.hasPermission(Permission.KICK_MEMBERS) && !canBanIdentity(store, userId);
  return html`${members.map((member) => {
    const roles = store.getUserRoles(member.id).filter((role) => !role.isDefault && !store.isAdminRole(role));
    return renderMemberCard(store, member, {
      description: roles.length ? trustedHtml(renderRoleTags(roles, VISIBLE_ROLE_TAGS)) : t('roles.noExtraRoles'),
      control: html`<button type="button" class="btn btn-secondary member-actions-trigger" data-user-id="${member.id}"
        aria-label="${t('common.moreOptions')}" data-tooltip="${t('common.moreOptions')}" aria-haspopup="menu" aria-expanded="false"${
        actionsUnavailable(member.id) ? html` disabled` : null}>
        <span class="material-symbols-outlined md-18" aria-hidden="true">more_horiz</span>
      </button>`,
    });
  })}`.toString();
}

/** Why the bans cannot be opened here, or null when they can; the card stays listed either way. */
function bansBlockedReason(store: ServerStore): string | null {
  if (canManageIdentityBans(store)) return null;
  return store.hasPermission(Permission.MANAGE_SERVER) ? t('chat.featureUpdateRequired') : t('identity.bansNoPermission');
}

export class ServerMembersTab {
  public renderHtml(): string {
    const blocked = bansBlockedReason(serverStore);
    return html`${renderSettingsSection({
      id: 'identity-bans', label: t('identity.bansButton'), icon: 'gavel',
      content: renderSettingsCard({
        item: true, icon: 'person_off', title: t('identity.bansTitle'),
        description: html`<span id="identity-bans-reason" data-bans-reason>${blocked ?? t('identity.bansDescription')}</span>`,
        control: html`<button type="button" class="btn btn-secondary" id="btn-identity-bans" aria-describedby="identity-bans-reason"${
          blocked ? html` disabled` : null}>${t('identity.bansOpen')}</button>`,
      }),
    })}${renderSettingsSection({
      id: 'members', label: t('roles.membersList'), icon: 'group', description: t('roles.membersTableHint'),
      content: html`${renderSearchField({ id: 'server-members-search', label: t('roles.searchMembersPlaceholder'), controls: 'server-members-list' })}
        <p class="settings-group-desc" data-server-members-count role="status" aria-live="polite" hidden></p>
        <div class="settings-group-list" id="server-members-list">${trustedHtml(renderServerMemberCards())}</div>
        <p class="settings-group-empty" data-server-members-empty hidden>${t('roles.noMatchingMembers')}</p>`,
    })}`.toString();
  }

  public attachEvents(root: HTMLElement, context: ServerSettingsContext, signal: AbortSignal): void {
    root.querySelector('#btn-identity-bans')?.addEventListener('click', () => {
      if (context.isCurrent() && canManageIdentityBans(context.store)) openIdentityBansDialog();
    }, { signal });
  }

  public refreshAccess(root: HTMLElement, store: ServerStore): void {
    const blocked = bansBlockedReason(store);
    const button = root.querySelector<HTMLButtonElement>('#btn-identity-bans');
    if (button) button.disabled = blocked !== null;
    const reason = root.querySelector<HTMLElement>('[data-bans-reason]');
    if (reason) reason.textContent = blocked ?? t('identity.bansDescription');
  }
}
