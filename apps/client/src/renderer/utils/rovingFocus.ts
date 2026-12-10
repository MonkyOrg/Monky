import { smoothScrollIntoView } from './scroll';

/**
 * Keyboard movement within a list of options, menu items, tabs or cards
 * (R-VOICEUI-13): one rule for the arrows, Home, End and type-to-select, so
 * every list moves the same way instead of each copying the last one.
 */

/** Which arrows move through a list: those of a column, of a row, or both. */
export type RovingOrientation = 'vertical' | 'horizontal' | 'both';

export interface RovingOptions {
  orientation?: RovingOrientation;
  /** Past either end the arrows come round to the other one; with false they stop there. */
  wrap?: boolean;
}

const FORWARD: Record<RovingOrientation, readonly string[]> = {
  vertical: ['ArrowDown'], horizontal: ['ArrowRight'], both: ['ArrowDown', 'ArrowRight'],
};
const BACKWARD: Record<RovingOrientation, readonly string[]> = {
  vertical: ['ArrowUp'], horizontal: ['ArrowLeft'], both: ['ArrowUp', 'ArrowLeft'],
};

/**
 * The index a key moves to among `length` items, or null when the key does
 * not move through this list. Home and End go to the ends, and each arrow of
 * the orientation steps one item. From outside the list (`index` -1) the
 * forward arrow enters at the first item and the backward one at the last.
 */
export function nextIndex(key: string, index: number, length: number, options: RovingOptions = {}): number | null {
  const { orientation = 'vertical', wrap = true } = options;
  if (length <= 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  const forward = FORWARD[orientation].includes(key);
  if (!forward && !BACKWARD[orientation].includes(key)) return null;
  if (index < 0 || index >= length) return forward ? 0 : length - 1;
  const next = index + (forward ? 1 : -1);
  return wrap ? (next + length) % length : Math.max(0, Math.min(length - 1, next));
}

/** Letters typed this close together spell one word, as in a native select. */
export const TYPEAHEAD_PAUSE_MS = 600;

/**
 * Type-to-select for a list: each letter extends the word typed less than
 * TYPEAHEAD_PAUSE_MS before, or starts a new one, and finds the first item
 * whose text begins with it. Space presses the focused item, and keys held
 * with Ctrl, Alt or Meta are shortcuts: none of them is typing.
 */
export function createTypeahead(now: () => number = () => performance.now()) {
  let word = '';
  let typedAt = Number.NEGATIVE_INFINITY;
  return <T extends { textContent: string | null }>(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>,
    items: readonly T[]): T | undefined => {
    if (event.key.length !== 1 || event.key === ' ' || event.ctrlKey || event.metaKey || event.altKey) return undefined;
    const at = now();
    word = at - typedAt < TYPEAHEAD_PAUSE_MS ? word + event.key : event.key;
    typedAt = at;
    const typed = word.toLocaleLowerCase();
    return items.find(item => item.textContent?.trim().toLocaleLowerCase().startsWith(typed));
  };
}

/** Moves focus to the item a key reached and brings it into view without jumping. */
export function focusItem(item: HTMLElement): void {
  item.focus({ preventScroll: true });
  smoothScrollIntoView(item, { block: 'nearest' });
}

/** True for the keys that open the menu of the focused item: the context menu key and Shift+F10. */
export function isMenuKey(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>): boolean {
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  return event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
}

export interface RovingListOptions extends RovingOptions {
  signal: AbortSignal;
  /** Enter or Space on an item: what its click does. */
  onActivate?: (item: HTMLElement) => void;
  /** The context menu key or Shift+F10 on an item: what its right click opens. */
  onMenu?: (item: HTMLElement) => void;
}

/**
 * A list whose rows are not buttons (channels, members, people in a room) is
 * one Tab stop: the arrows, Home and End move between its rows, Enter or Space
 * does what a click does and the menu key opens what a right click opens. The
 * rows are rendered with tabindex="-1"; call the returned `sync` after each
 * render so exactly one of them, the last one focused, takes Tab.
 */
export function bindRovingList(list: HTMLElement, selector: string, options: RovingListOptions): () => void {
  const { signal, onActivate, onMenu } = options;
  const visibleItems = () => [...list.querySelectorAll<HTMLElement>(selector)].filter(item => item.getClientRects().length > 0);
  // Windows sends its own contextmenu after the menu key; the menu is already open by then.
  let menuOpenedByKey: HTMLElement | null = null;
  const current = (item: HTMLElement) => {
    for (const other of list.querySelectorAll<HTMLElement>(selector)) other.tabIndex = other === item ? 0 : -1;
  };
  list.addEventListener('keydown', event => {
    const item = event.target instanceof HTMLElement && event.target.matches(selector) ? event.target : null;
    if (!item || event.defaultPrevented) return;
    if (isMenuKey(event)) {
      if (!onMenu) return;
      event.preventDefault();
      menuOpenedByKey = item;
      onMenu(item);
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && onActivate && !event.repeat) {
      event.preventDefault();
      onActivate(item);
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const items = visibleItems();
    const next = nextIndex(event.key, items.indexOf(item), items.length, { orientation: options.orientation, wrap: options.wrap ?? false });
    if (next === null) return;
    event.preventDefault();
    current(items[next]);
    focusItem(items[next]);
  }, { signal });
  list.addEventListener('contextmenu', event => {
    const opened = menuOpenedByKey;
    menuOpenedByKey = null;
    if (opened && event.target === opened) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, { signal, capture: true });
  list.addEventListener('pointerdown', () => { menuOpenedByKey = null; }, { signal, capture: true });
  list.addEventListener('focusin', event => {
    if (event.target instanceof HTMLElement && event.target.matches(selector)) current(event.target);
  }, { signal });
  return () => {
    const items = [...list.querySelectorAll<HTMLElement>(selector)];
    const visible = items.filter(item => item.getClientRects().length > 0);
    const keep = visible.find(item => item.tabIndex === 0 || item === document.activeElement)
      ?? visible.find(item => item.getAttribute('aria-current') === 'page')
      ?? visible[0];
    for (const item of items) {
      const tabIndex = item === keep ? 0 : -1;
      if (item.tabIndex !== tabIndex) item.tabIndex = tabIndex;
    }
  };
}

/** Where a menu opened from the keyboard appears: under the start of its row, as a right click there would. */
export function menuPointFor(item: HTMLElement): { x: number; y: number } {
  const rect = item.getBoundingClientRect();
  return { x: rect.left + Math.min(24, rect.width / 2), y: rect.bottom };
}
