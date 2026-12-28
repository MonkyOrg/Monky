/**
 * What the app says to screen readers that the screen only shows: the name of
 * a row made of several parts, and announcements of things that happen away
 * from the focus (a message arriving, someone joining the call).
 */

/** The parts of a row's name read as one phrase; parts that do not apply (false, empty) are left out. */
export function spokenList(parts: ReadonlyArray<string | false | null | undefined>): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.trim() !== '').join(', ');
}

const regions = new Map<'polite' | 'assertive', HTMLElement>();
/** Long enough for a screen reader to see the region empty before the words arrive. */
const ANNOUNCE_DELAY_MS = 100;
const timers = new Map<'polite' | 'assertive', number>();

function region(politeness: 'polite' | 'assertive'): HTMLElement {
  let element = regions.get(politeness);
  if (!element || !element.isConnected) {
    element = document.createElement('div');
    element.className = 'sr-only';
    element.setAttribute('aria-live', politeness);
    element.setAttribute('aria-atomic', 'true');
    if (politeness === 'assertive') element.setAttribute('role', 'alert');
    else element.setAttribute('role', 'status');
    document.body.appendChild(element);
    regions.set(politeness, element);
  }
  return element;
}

/**
 * Puts the empty announcement regions in the page ahead of time: screen
 * readers only watch a live region that already existed before its text changed.
 */
export function prepareAnnouncements(): void {
  region('polite');
  region('assertive');
}

/**
 * Reads `message` aloud through a screen reader, without moving the focus.
 * Polite messages wait for what is being read to end; assertive ones interrupt it.
 */
export function announce(message: string, { assertive = false }: { assertive?: boolean } = {}): void {
  const text = message.trim();
  if (!text) return;
  const politeness = assertive ? 'assertive' : 'polite';
  const element = region(politeness);
  // The same words twice in a row are a change too: the region is emptied first.
  // A timer, not a frame: frames stop while the window is in the background.
  element.textContent = '';
  window.clearTimeout(timers.get(politeness));
  timers.set(politeness, window.setTimeout(() => { element.textContent = text; }, ANNOUNCE_DELAY_MS));
}
