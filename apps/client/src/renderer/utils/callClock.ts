import { formatElapsed } from '@monky/client-core';
import { sessionManager } from '../core/SessionManager';
import { html, type SafeHtml } from './html';
import { t } from '../i18n';

/** How long the call of a voice room has been going. It fills in from `updateCallClocks`: the time is not part of the markup. */
export function renderCallClock(sessionKey: string | null, channelId: string): SafeHtml {
  return html`<span class="call-clock" data-call-clock="${channelId}" data-call-session="${sessionKey ?? ''}" title="${t('main.callTime')}" hidden></span>`;
}

/** Sets the time on every clock under `root`; a room whose server does not tell when its call began shows none. */
export function updateCallClocks(root: ParentNode, now = Date.now()): void {
  for (const clock of root.querySelectorAll<HTMLElement>('[data-call-clock]')) {
    const { callClock = '', callSession = '' } = clock.dataset;
    const startedAt = sessionManager.get(callSession)?.participants.callStartedAt(callClock) ?? null;
    clock.hidden = startedAt === null;
    const text = startedAt === null ? '' : formatElapsed(startedAt, now);
    if (clock.textContent !== text) clock.textContent = text;
  }
}