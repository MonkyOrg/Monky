import { topModal } from '../utils/surfaceMotion';
import { focusItem } from '../utils/rovingFocus';

/** Text rooms and forums of the tree: what Alt and the arrows step through. A voice room would join its call. */
const TEXT_ROWS = '#channel-categories-list .channel-item[data-channel-type="TEXT"], #channel-categories-list .channel-item[data-channel-type="FORUM"]';
const UNREAD = '.channel-unread-dot, .channel-mention-badge';
const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const visible = (element: Element): element is HTMLElement =>
  element instanceof HTMLElement && element.getClientRects().length > 0 && !element.closest('[hidden], [inert]');

/** Something already listening to the keyboard: a field, a menu or a dialog, even one closing on this key. */
function keyboardIsTaken(event: KeyboardEvent): boolean {
  const target = event.target;
  if (!(target instanceof Element) || target.closest('.modal-backdrop, [role="dialog"], .floating-context-menu, .user-context-menu')) return true;
  if (target !== document.body && !target.closest('.main-layout')) return true;
  if (topModal() || document.querySelector('.floating-context-menu, .user-context-menu')) return true;
  return target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'));
}

/** The next text room up or down, or the next one with something unread. */
function stepChannel(direction: 1 | -1, unreadOnly: boolean): boolean {
  const rows = [...document.querySelectorAll(TEXT_ROWS)].filter(visible);
  if (!rows.length) return false;
  const current = rows.findIndex(row => row.getAttribute('aria-current') === 'page');
  for (let offset = 1; offset <= rows.length; offset++) {
    const row = rows[(current + direction * offset + rows.length * offset) % rows.length];
    if (unreadOnly && !row.querySelector(UNREAD)) continue;
    row.click();
    return true;
  }
  return false;
}

/** Where focus lands in a region: its row that keeps Tab, the message field, or its first control. */
function regionTarget(region: HTMLElement): HTMLElement {
  const composer = region.querySelector<HTMLElement>('#chat-message-input');
  if (composer && visible(composer)) return composer;
  return [...region.querySelectorAll(FOCUSABLE)].find(visible) ?? region;
}

/** F6 and Shift+F6 go round the screen's regions: servers, channels, conversation, members. */
function stepRegion(direction: 1 | -1): boolean {
  const regions = [...document.querySelectorAll('[data-region]')].filter(visible);
  if (!regions.length) return false;
  const current = regions.findIndex(region => region.contains(document.activeElement));
  const next = regions[(current + direction + regions.length) % regions.length];
  const target = regionTarget(next);
  if (target === next && !next.hasAttribute('tabindex')) next.tabIndex = -1;
  focusItem(target);
  return true;
}

/**
 * Moving around the app without a mouse: Alt+↑/↓ change the text room,
 * Alt+Shift+↑/↓ jump to the next one with unread messages, F6 goes round the
 * regions and Esc, with nothing open, returns to the message field.
 */
export function bindKeyboardNavigation(): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;
    let handled = false;
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !topModal()) {
      handled = stepChannel(event.key === 'ArrowDown' ? 1 : -1, event.shiftKey);
    } else if (event.key === 'F6' && !event.altKey && !topModal()) {
      handled = stepRegion(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape' && !event.altKey && !event.shiftKey && !keyboardIsTaken(event)) {
      const composer = document.querySelector<HTMLElement>('#chat-message-input');
      if (composer && visible(composer) && !composer.contains(document.activeElement)) {
        composer.focus();
        handled = true;
      }
    }
    if (handled) event.preventDefault();
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
