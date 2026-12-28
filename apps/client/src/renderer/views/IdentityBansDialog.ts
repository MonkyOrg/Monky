import { listedBanKey, listedBanStatus, readIdentityBans, unbanRequest, type IdentityBanScope, type ListedIdentityBan } from '@monky/client-core';
import { getActiveNetworkClient } from '../core/NetworkClient';
import { BoundRequests, SessionBinding } from '../core/sessionBinding';
import { getActiveServerStore } from '../stores/serverStore';
import { getLanguage, t } from '../i18n';
import { html } from '../utils/html';
import { bindIdentityBanAccess, canManageIdentityBans } from '../utils/identityBan';
import { openModal } from '../utils/modalShell';
import { preserveViewState } from '../utils/preserveViewState';
import { renderChoiceCards, selectChoiceCard } from '../utils/formControls';
import { reportError } from '../utils/feedback';
import { showConfirm } from './Dialog';
import { renderSettingsCard } from './settings/settingsLayout';
import '../styles/identityBan.css';

const rowKey = listedBanKey;

export function openIdentityBansDialog(): void {
  const client = getActiveNetworkClient();
  const store = getActiveServerStore();
  if (!canManageIdentityBans(store)) { reportError(t('identity.banUnavailable')); return; }
  const binding = new SessionBinding(client, store, () => getActiveServerStore() === store);
  const requests = new BoundRequests(client);
  const supportsHistory = store.serverDetails?.protocol?.features.includes('identity-ban-history') === true;
  let scope: IdentityBanScope = 'active';
  let busy = false;
  let rows: ListedIdentityBan[] = [];
  let nextCursor: number | null = null;
  const shell = openModal({ closeWithSession: true, onClose: () => requests.cancel(),
    card: html`<div class="modal-card identity-bans-card">
      <div class="modal-header"><h2 class="modal-title">${t('identity.bansTitle')}</h2>
        <button type="button" class="modal-close-btn" data-modal-close aria-label="${t('common.close')}">&times;</button></div>
      <p class="settings-group-desc">${t('identity.banHistoryHint')}</p>
      ${renderChoiceCards({ id: 'identity-bans-scope', label: t('identity.bansTitle'), attribute: 'data-bans-scope',
        selected: 'active', choices: [
          { value: 'active', title: t('identity.bansActive'), description: t('identity.bansActiveDescription') },
          { value: 'all', title: t('identity.bansHistory'), description: t('identity.bansHistoryDescription') },
        ] })}
      <div class="settings-group-list" data-bans aria-busy="true"></div>
      <div class="modal-footer" data-bans-footer hidden>
        <button type="button" class="btn btn-secondary" data-retry hidden>${t('common.retry')}</button>
        <button type="button" class="btn btn-secondary" data-load-more hidden>${t('identity.bansLoadMore')}</button>
      </div></div>` });
  const current = bindIdentityBanAccess(shell, binding, store);
  const list = shell.card.querySelector<HTMLElement>('[data-bans]')!;
  const footer = shell.card.querySelector<HTMLElement>('[data-bans-footer]')!;
  const retryButton = shell.card.querySelector<HTMLButtonElement>('[data-retry]')!;
  const moreButton = shell.card.querySelector<HTMLButtonElement>('[data-load-more]')!;
  shell.card.querySelector('[data-bans-scope="all"]')!.setAttribute('aria-disabled', String(!supportsHistory));
  const time = (value: number) => new Date(value).toLocaleString(getLanguage());
  // A list that failed to load offers to try again; one that loaded never needs refreshing by hand.
  let failed = false;
  const updateControls = () => {
    retryButton.disabled = busy;
    retryButton.hidden = !failed;
    moreButton.disabled = busy;
    moreButton.hidden = failed || nextCursor === null;
    footer.hidden = retryButton.hidden && moreButton.hidden;
    shell.card.querySelectorAll<HTMLButtonElement>('[data-bans-scope]').forEach(button => { button.disabled = busy; });
    list.querySelectorAll<HTMLButtonElement>('[data-unban]').forEach(button => { button.disabled = busy; });
    list.setAttribute('aria-busy', String(busy));
  };
  const detail = (term: string, value: string) => html`<div><dt>${term}</dt><dd>${value}</dd></div>`;
  const render = () => preserveViewState(list, () => {
    list.innerHTML = rows.map(row => {
      const { ban, history } = row;
      const status = listedBanStatus(row);
      const endedAt = history?.endedAt ?? null;
      return renderSettingsCard({
        item: true, icon: 'person_off', title: ban.nickname,
        badges: html`<span class="identity-ban-status" data-ban-status="${status}">${t(`identity.banStatus.${status}`)}</span>`,
        description: html`<span>${ban.expiresAt === null ? t('identity.banPermanent') : t('identity.banUntil', { time: time(ban.expiresAt) })}</span>
          <dl class="identity-ban-details">
            ${detail(t('identity.banCreatedAt'), time(ban.createdAt))}
            ${detail(t('identity.banCreatedBy'), history?.createdBy?.nickname ?? t('identity.banUnknownModerator'))}
            ${endedAt === null ? null : html`${detail(t('identity.banEndedAt'), time(endedAt))}${
              detail(t('identity.banEndedBy'), history?.endedBy?.nickname ?? t('identity.banUnknownModerator'))}`}
            <div class="identity-ban-reason"><dt>${t('identity.banReason')}</dt><dd>${ban.reason}</dd></div>
          </dl>
          <span>${t(ban.showReason ? 'identity.banReasonVisible' : 'identity.banReasonHidden')}</span>`,
        control: status === 'active' ? html`<button type="button" class="btn btn-secondary" data-unban="${rowKey(row)}">${t('identity.unban')}</button>` : undefined,
        attributes: html`data-ban-key="${rowKey(row)}"`,
      });
    }).join('') || (failed ? '' : html`<p class="settings-group-empty identity-bans-empty">${t(scope === 'active' ? 'identity.noBans' : 'identity.noBanHistory')}</p>`.toString());
    updateControls();
  }, { itemKeys: ['data-ban-key'], fallback: () => shell.card.querySelector<HTMLElement>('[data-bans-scope][aria-pressed="true"]') });
  const load = async (more = false) => {
    if (busy || shell.closed || !current() || (more && nextCursor === null)) return;
    busy = true;
    updateControls();
    try {
      const page = await readIdentityBans((...message) => requests.send(id => client.sendRequest(...message, id)),
        { history: supportsHistory, scope, before: more ? nextCursor : null });
      if (shell.closed || !current()) return;
      failed = false;
      rows = more ? [...rows, ...page.rows] : page.rows;
      nextCursor = page.nextCursor;
      render();
    } catch (error) {
      if (shell.closed || !current()) return;
      // A page that failed to append leaves the rows already shown; a list that failed to load shows nothing stale.
      if (!more) {
        failed = true;
        rows = [];
        nextCursor = null;
        list.replaceChildren();
      }
      reportError(t('identity.banFailed'), { log: 'CONNECTION', error });
    } finally {
      busy = false;
      if (!shell.closed) updateControls();
    }
  };
  retryButton.addEventListener('click', () => { void load(); }, { signal: shell.signal });
  moreButton.addEventListener('click', () => { void load(true); }, { signal: shell.signal });
  shell.card.querySelector('#identity-bans-scope')!.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-bans-scope]') : null;
    if (!button || busy || !current()) return;
    const selected = button.dataset.bansScope === 'all' ? 'all' : 'active';
    if (selected === 'all' && !supportsHistory) { reportError(t('identity.banHistoryRequiresUpdate')); return; }
    if (selected === scope) return;
    scope = selected;
    nextCursor = null;
    rows = [];
    failed = false;
    list.replaceChildren();
    selectChoiceCard(shell.card, 'data-bans-scope', scope);
    void load();
  }, { signal: shell.signal });
  list.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-unban]') : null;
    if (!button || busy || !current()) return;
    const row = rows.find(entry => rowKey(entry) === button.dataset.unban);
    if (!row) { reportError(t('identity.banUnavailable')); return; }
    void (async () => {
      busy = true;
      updateControls();
      let confirmed = false;
      try {
        confirmed = await showConfirm({ title: t('identity.unban'),
          message: t('identity.unbanConfirmNamed', { name: row.ban.nickname }), signal: shell.signal, focusCancel: true });
        if (confirmed && !shell.closed && current()) {
          await requests.send(id => client.sendRequest(...unbanRequest(row), id));
        }
      } catch (error) {
        if (!shell.closed && current()) reportError(t('identity.banFailed'), { log: 'CONNECTION', error });
      } finally {
        busy = false;
        if (!shell.closed) updateControls();
      }
      if (confirmed && !shell.closed && current()) await load();
    })();
  }, { signal: shell.signal });
  void load();
}
