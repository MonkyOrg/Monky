import { inviteCard, inviteComposeCard, serverInviteFromLink } from '@monky/client-core';
import { createServerInviteAppLink, type ServerInvite } from '@monky/shared';
import { clientLog } from '../core/ClientLogService';
import { t } from '../i18n';
import { openExternalUrl } from '../utils/feedback';
import { escapeHtml } from '../utils/html';
import { openServerInvite } from './openServerInvite';

export function renderServerInviteCard(invite: ServerInvite, link: string, sent: boolean): string {
  const card = inviteCard(invite, sent);
  return `
    <div class="chat-invite-card" role="group" aria-label="${escapeHtml(`${card.heading}: ${card.name}`)}">
      <span class="chat-invite-card-heading">${escapeHtml(card.heading)}</span>
      <div class="chat-invite-card-body">
        <span class="chat-invite-card-icon" aria-hidden="true">${escapeHtml(card.initial)}</span>
        <span class="chat-invite-card-info">
          <span class="chat-invite-card-name" title="${escapeHtml(card.name)}">${escapeHtml(card.name)}</span>
          <span class="chat-invite-card-address" title="${escapeHtml(card.address)}">${escapeHtml(card.address)}</span>
        </span>
        <button type="button" class="btn btn-primary chat-invite-card-join" data-server-invite-link="${escapeHtml(link)}"
          aria-label="${escapeHtml(card.actionLabel)}">${escapeHtml(card.action)}</button>
      </div>
    </div>
  `;
}

/** Compact version for the composer, before the message is sent. */
export function renderComposeServerInvite(invite: ServerInvite): string {
  const card = inviteComposeCard(invite);
  return `
    <div class="compose-link-preview-text">
      <div class="compose-link-preview-site">${escapeHtml(card.heading)}</div>
      <div class="compose-link-preview-title">${escapeHtml(card.name)}</div>
      <div class="compose-link-preview-desc">${escapeHtml(card.address)}</div>
    </div>
  `;
}

/** Opens an invitation link (the join review, or the channel it points at); returns false for any other link. */
export function openServerInviteLink(url: string | null | undefined): boolean {
  const invite = serverInviteFromLink(url);
  if (!invite) return false;
  openServerInvite(invite).catch(() => clientLog.warn('CONNECTION', 'Could not open the invitation from chat'));
  return true;
}

/**
 * Opens the Markdown links of the messages under `root` in the browser, with
 * one listener for the whole feed or result list. An invitation opens the
 * join review directly instead, without the round trip through the browser.
 */
export function bindMessageLinks(root: HTMLElement): () => void {
  const onClick = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a.md-link') : null;
    if (!link || !root.contains(link)) return;
    event.preventDefault();
    const url = link.getAttribute('data-external-link');
    if (url && !openServerInviteLink(url)) void openExternalUrl(url, t('chat.linkOpenFailed'));
  };
  root.addEventListener('click', onClick);
  return () => root.removeEventListener('click', onClick);
}

/**
 * Adds one card per distinct invitation linked in each message row of `root`.
 * Safe to call again on the same row: its previous cards are replaced.
 */
export function mountServerInviteCards(root: HTMLElement, isSent: (row: HTMLElement) => boolean): void {
  const rows = root.matches('.chat-message-row') ? [root] : [...root.querySelectorAll<HTMLElement>('.chat-message-row')];
  for (const row of rows) {
    row.querySelectorAll('.chat-invite-cards').forEach(container => container.remove());
    const text = row.querySelector<HTMLElement>('.chat-message-body > .chat-message-text');
    if (!text) continue;
    const seen = new Set<string>();
    const cards: string[] = [];
    text.querySelectorAll<HTMLElement>('.md-link[data-external-link]').forEach(link => {
      // A quoted invitation already has its card on the original message.
      if (link.closest('.chat-quote-preview')) return;
      const url = link.getAttribute('data-external-link');
      const invite = serverInviteFromLink(url);
      if (!url || !invite) return;
      // The same invitation may arrive through the PT, EN or older page.
      const key = createServerInviteAppLink(invite);
      if (seen.has(key)) return;
      seen.add(key);
      cards.push(renderServerInviteCard(invite, url, isSent(row)));
    });
    if (!cards.length) continue;
    const container = document.createElement('div');
    container.className = 'chat-invite-cards';
    container.innerHTML = cards.join('');
    container.querySelectorAll<HTMLButtonElement>('[data-server-invite-link]').forEach(button => {
      button.addEventListener('click', () => { openServerInviteLink(button.dataset.serverInviteLink); });
    });
    text.after(container);
  }
}
