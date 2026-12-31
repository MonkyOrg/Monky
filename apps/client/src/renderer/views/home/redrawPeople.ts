import { preserveViewState } from '../../utils/preserveViewState';
import { contextMenu } from '../ContextMenu';

/**
 * Rebuilds a list of people without losing focus or scroll. Friends change place
 * at any moment, so a row's menu may be open: it closes with the row it was opened
 * from, and the focus it had goes to the same row of the new list.
 */
export function redrawPeople(container: HTMLElement, markup: string, itemKey: string, scroller: string | null): void {
  const opener = [...container.querySelectorAll<HTMLElement>('[aria-expanded="true"]')]
    .find(element => contextMenu.isOpenFor(element)) ?? null;
  const menuFocused = !!opener && !!document.activeElement?.closest('.floating-context-menu');
  preserveViewState(container, () => {
    container.innerHTML = markup;
    if (opener) contextMenu.close();
  }, { scroller, itemKeys: [itemKey], origin: menuFocused ? opener : null });
}
