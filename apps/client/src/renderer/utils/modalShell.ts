import { appEvents } from '../core/EventBus';
import { isForegroundEvent } from '../core/sessionRouting';
import type { SafeHtml } from './html';
import { enterModal, exitModal, handlesModalKey } from './modalSurface';
import { hasOwnedSurface, motionDuration, ownSurface, ownsSurfaceOrLeaving, reducedMotion, removeOwnedSurfaces, topModal } from './surfaceMotion';

/** Why a modal closed, so `canClose` can tell a person's dismissal from a programmatic one. */
export type ModalCloseReason = 'escape' | 'backdrop' | 'button' | 'api' | 'session' | 'owner';

export interface ModalShellOptions {
  /** The card: a single root element, normally `.modal-card`. Its id-based hooks stay as written. */
  card: string | SafeHtml;
  /** Classes added to the backdrop next to `modal-backdrop`. */
  backdropClass?: string;
  /** Accessible name for a card without a visible title (`aria-label`). */
  label?: string;
  /**
   * Where focus starts: an element or a selector inside the card. By default the
   * first control below the header, then the card itself; `false` leaves it to the caller.
   */
  initialFocus?: HTMLElement | string | false;
  /** Who gets the focus back on close; by default whoever had it when the modal opened. */
  returnFocus?: Element | null;
  /** Escape closes unless this is false. */
  closeOnEscape?: boolean;
  /** A press that starts on the backdrop closes unless this is false. */
  closeOnBackdrop?: boolean;
  /** Keeps the modal open while it returns false (an operation in flight). The owner's end always closes. */
  canClose?: (reason: ModalCloseReason) => boolean;
  /** Other keys of this dialog (Enter, shortcuts); runs only while it owns the keyboard. */
  onKeydown?: (event: KeyboardEvent) => void;
  /** Closes at once, with its popups, when the visible server changes or its connection drops. */
  closeWithSession?: boolean;
  /** The owner's lifetime: when it aborts, the modal closes at once. */
  signal?: AbortSignal;
  /** Runs once, as soon as the modal starts to close. */
  onClose?: (reason: ModalCloseReason) => void;
  /**
   * A short confirmation (`Dialog.ts`) that stays over the modal below it. Any
   * other dialog opened from inside a modal becomes a step of that modal.
   */
  stack?: boolean;
}

export interface ModalShell {
  /** The backdrop, which is also the element `modalSurface` stacks. */
  readonly element: HTMLElement;
  readonly card: HTMLElement;
  /** Aborted when the modal closes: bind every listener of its content to it. */
  readonly signal: AbortSignal;
  readonly closed: boolean;
  /** Returns false when `canClose` kept it open. Closing a closed modal again only hurries its exit. */
  close(reason?: ModalCloseReason, immediate?: boolean): boolean;
}

const CONTROLS = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex], [contenteditable="true"]';
/** Where a modal shows its steps: the content side of a settings modal, or else the whole card. */
const STEP_HOST = '[data-modal-step-host], .settings-main-container';
let titles = 0;
/** Each open modal's lifetime, so its steps end with it. */
const lifetimes = new WeakMap<HTMLElement, AbortSignal>();
/** The steps open on each modal, oldest first: only the last one answers the keyboard and the backdrop. */
const openSteps = new WeakMap<HTMLElement, Array<{ element: HTMLElement; dismiss: () => void }>>();

/** What Tab can reach inside `root`, in document order. */
export function tabbableControls(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(CONTROLS)].filter(control => control.tabIndex >= 0
    && !control.matches(':disabled') && !control.closest('[inert], [hidden]') && control.getClientRects().length > 0);
}

function focusCard(card: HTMLElement): void {
  if (!card.hasAttribute('tabindex')) card.tabIndex = -1;
  card.focus({ preventScroll: true });
}

/** Keeps Tab inside the card: only the step that would leave it wraps around. */
function trapTab(card: HTMLElement, event: KeyboardEvent): void {
  const controls = tabbableControls(card);
  const active = document.activeElement;
  if (!controls.length) {
    event.preventDefault();
    focusCard(card);
    return;
  }
  const direction = event.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  if (active instanceof Node && card.contains(active)
    && controls.some(control => control !== active && (active.compareDocumentPosition(control) & direction))) return;
  event.preventDefault();
  controls[event.shiftKey ? controls.length - 1 : 0].focus({ preventScroll: true });
}

/** Every modal is announced as a dialog, by its title when it has one; title icons are decoration. */
function describeDialog(card: HTMLElement, label: string | undefined): void {
  if (!card.hasAttribute('role')) card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.querySelectorAll('.modal-title .material-symbols-outlined:not([aria-hidden])')
    .forEach(icon => icon.setAttribute('aria-hidden', 'true'));
  if (card.hasAttribute('aria-label') || card.hasAttribute('aria-labelledby')) return;
  const title = card.querySelector<HTMLElement>('.modal-title, h1, h2');
  if (title?.textContent?.trim()) {
    title.id ||= `modal-title-${++titles}`;
    card.setAttribute('aria-labelledby', title.id);
  } else if (label) card.setAttribute('aria-label', label);
}

function initialFocusOf(card: HTMLElement, option: ModalShellOptions['initialFocus']): HTMLElement | null {
  if (option instanceof HTMLElement) return option;
  if (typeof option === 'string') return card.querySelector<HTMLElement>(option);
  return null;
}

/** Focus starts on the requested control; one that is disabled or hidden yields to the first control. */
function focusInitially(card: HTMLElement, option: ModalShellOptions['initialFocus']): void {
  const preferred = initialFocusOf(card, option);
  preferred?.focus({ preventScroll: true });
  if (preferred && document.activeElement === preferred) return;
  const controls = tabbableControls(card);
  const first = controls.find(control => !control.closest('.modal-header, .settings-content-header')) ?? controls[0];
  first?.focus({ preventScroll: true });
  if (!first || document.activeElement !== first) focusCard(card);
}

/**
 * The one lifecycle every modal shares (#490): the backdrop on the modal stack,
 * Escape and Tab from a single capture listener that yields to whatever modal or
 * popup is above it, a press on the backdrop, `[data-modal-close]` buttons, the
 * dialog role and name, the first focus and its return (only through
 * `exitModal`), and every listener bound to `signal`.
 *
 * The content keeps its own markup and behaviour; a view that re-renders writes
 * inside `card`, never replacing it, so a child dialog keeps covering it.
 */
export function openModal(options: ModalShellOptions): ModalShell {
  const host = options.stack ? null : stepHost();
  if (host) return openStep(host, options);
  const element = document.createElement('div');
  element.className = `modal-backdrop${options.backdropClass ? ` ${options.backdropClass}` : ''}`;
  element.innerHTML = String(options.card);
  const card = element.firstElementChild;
  if (!(card instanceof HTMLElement) || element.childElementCount !== 1) throw new Error('A modal needs exactly one card');
  describeDialog(card, options.label);
  const controller = new AbortController();
  const signal = controller.signal;
  let closed = false;
  const close = (reason: ModalCloseReason = 'api', immediate = false): boolean => {
    if (closed) {
      if (immediate) exitModal(element, true);
      return true;
    }
    if (reason !== 'owner' && options.canClose && !options.canClose(reason)) return false;
    closed = true;
    controller.abort();
    exitModal(element, immediate);
    options.onClose?.(reason);
    return true;
  };
  document.addEventListener('keydown', (event) => {
    if (!handlesModalKey(element, event)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      // A search being typed is cleared first; the next Escape closes.
      const field = event.target;
      if (field instanceof HTMLInputElement && field.hasAttribute('data-clear-on-escape') && field.value && card.contains(field)) {
        field.value = '';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      if (options.closeOnEscape !== false) close('escape');
    } else if (event.key === 'Tab') trapTab(card, event);
    else options.onKeydown?.(event);
  }, { capture: true, signal });
  element.addEventListener('mousedown', (event) => {
    if (event.target !== element) return;
    // Like Escape, a press outside ends the newest step first.
    const step = openSteps.get(element)?.at(-1);
    if (step) step.dismiss();
    else if (options.closeOnBackdrop !== false) close('backdrop');
  }, { signal });
  card.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-modal-close]') : null;
    if (button && card.contains(button) && !button.matches(':disabled')) close('button');
  }, { signal });
  if (options.closeWithSession) {
    // Another server's content goes away at once, popups included: an exit animation would leave it over the new one.
    const unbind = [
      appEvents.on('session.changed', () => close('session', true)),
      appEvents.on('network.disconnected', () => { if (isForegroundEvent()) close('session', true); }),
    ];
    signal.addEventListener('abort', () => unbind.forEach(off => off()), { once: true });
  }
  document.body.append(element);
  lifetimes.set(element, signal);
  enterModal(element, options.returnFocus === undefined ? document.activeElement : options.returnFocus);
  if (options.signal?.aborted) close('owner', true);
  else options.signal?.addEventListener('abort', () => close('owner', true), { once: true, signal });
  if (!closed && options.initialFocus !== false) focusInitially(card, options.initialFocus);
  return {
    element, card, signal, close,
    get closed() { return closed; },
  };
}

/**
 * The modal a new dialog opens inside: the top one, when the person is working
 * in it. A media viewer above it, or focus elsewhere (a prompt the app raises
 * on its own), opens a modal of its own instead.
 */
function stepHost(): HTMLElement | null {
  const top = topModal();
  const focused = document.activeElement;
  // Focus in the modal or in one of its steps, which are drawn outside its DOM.
  // A menu that closed before its action ran leaves the focus on the page, or on the menu leaving.
  if (!top || (focused && focused !== document.body && !ownsSurfaceOrLeaving(top, focused))) return null;
  const viewer = [...document.querySelectorAll('.attachment-lightbox:not([data-ui-closing])')].at(-1);
  if (viewer && (top.compareDocumentPosition(viewer) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;
  return top;
}

/** Makes everything around `region`, up to the card, unreachable while a step covers the region. */
function setChromeInert(card: HTMLElement, region: HTMLElement): () => void {
  const changed: HTMLElement[] = [];
  for (let node: HTMLElement | null = region; node && node !== card; node = node.parentElement) {
    for (const sibling of node.parentElement?.children ?? []) {
      if (sibling === node || !(sibling instanceof HTMLElement) || sibling.inert) continue;
      sibling.inert = true;
      sibling.dataset.modalStepInert = '';
      changed.push(sibling);
    }
  }
  return () => changed.forEach(sibling => { sibling.inert = false; delete sibling.dataset.modalStepInert; });
}

/** Keeps elements laid out, so the card holds its size, but invisible and unreachable; returns their undo. */
function cover(elements: HTMLElement[]): () => void {
  const previous = elements.map(element => ({ element, inert: element.inert, visibility: element.style.visibility }));
  for (const element of elements) {
    element.inert = true;
    element.style.visibility = 'hidden';
    element.dataset.modalStepCovered = '';
  }
  return () => previous.forEach(({ element, inert, visibility }) => {
    element.inert = inert;
    element.style.visibility = visibility;
    delete element.dataset.modalStepCovered;
  });
}

function slide(elements: HTMLElement[], from: number): void {
  if (reducedMotion()) return;
  const options = { duration: motionDuration('step'), easing: 'cubic-bezier(0.2, 0, 0, 1)' };
  for (const element of elements) element.animate([{ opacity: 0, translate: `${from}px 0` }, { opacity: 1, translate: '0 0' }], options);
}

/**
 * A dialog opened from inside a modal (#490): it takes the place of the modal's
 * content, sliding in like a wizard step, and gives it back when it closes. The
 * modal never disappears and reappears behind a second one. The step is drawn
 * over the content area from outside the modal's DOM, so its clicks and changes
 * never reach the handlers of the screen it covers. The returned shell behaves
 * like any other: Escape, Tab, `[data-modal-close]`, `signal` and `close`.
 */
function openStep(top: HTMLElement, options: ModalShellOptions): ModalShell {
  const card = top.querySelector<HTMLElement>(':scope > .modal-card') ?? top;
  const region = card.querySelector<HTMLElement>(STEP_HOST) ?? card;
  const element = document.createElement('div');
  element.className = `modal-step${options.backdropClass ? ` ${options.backdropClass}` : ''}`;
  if (region !== card) element.classList.add('modal-step--panel');
  element.dataset.modalStep = '';
  element.innerHTML = String(options.card);
  const stepCard = element.firstElementChild;
  if (!(stepCard instanceof HTMLElement) || element.childElementCount !== 1) throw new Error('A modal needs exactly one card');
  describeDialog(stepCard, options.label);
  const returnFocus = options.returnFocus === undefined ? document.activeElement : options.returnFocus;
  const controller = new AbortController();
  const signal = controller.signal;
  const below = openSteps.get(top)?.at(-1)?.element;
  const undo = [
    cover([...region.children].filter((child): child is HTMLElement => child instanceof HTMLElement && !child.hasAttribute('data-modal-step-covered'))),
    below ? cover([below]) : () => {},
    setChromeInert(card, region),
    // The step counts as the modal's own popup: the modal leaves the keyboard to it, and it closes with the modal.
    ownSurface(element, region),
  ];
  // The step is the one dialog assistive technology meets; the modal around it waits, emptied, behind.
  const hostHidden = card.getAttribute('aria-hidden');
  card.setAttribute('aria-hidden', 'true');
  element.style.zIndex = getComputedStyle(top).zIndex;
  document.body.append(element);
  const minHeight = card.style.minHeight;
  const minWidth = card.style.minWidth;
  const place = (): void => {
    // A settings page folded away on a narrow window (its category index shows instead) leaves the whole card.
    const area = region !== card && region.getBoundingClientRect().width < 1 ? card : region;
    const box = getComputedStyle(area);
    const rect = area.getBoundingClientRect();
    // Over a whole card the step brings its own padding, as the dialog it replaces had.
    const inset = area === card
      ? { top: parseFloat(box.borderTopWidth), right: parseFloat(box.borderRightWidth),
        bottom: parseFloat(box.borderBottomWidth), left: parseFloat(box.borderLeftWidth) }
      : { top: 0, right: 0, bottom: 0, left: 0 };
    Object.assign(element.style, {
      top: `${rect.top + inset.top}px`, left: `${rect.left + inset.left}px`,
      width: `${rect.width - inset.left - inset.right}px`, height: `${rect.height - inset.top - inset.bottom}px`,
    });
  };
  // A card sized by its content grows to fit the step, up to its own limits; past them the step scrolls.
  const fit = (): void => {
    place();
    // The size the dialog asks for on its own, within its own limits, which it keeps inside the step;
    // laid out at the step's width its content can run taller still.
    const laidOut = stepCard.scrollHeight;
    element.classList.add('modal-step--measure');
    stepCard.style.removeProperty('max-height');
    const wanted = stepCard.getBoundingClientRect();
    const wantedScroll = stepCard.scrollHeight;
    const ownLimit = getComputedStyle(stepCard).maxHeight;
    element.classList.remove('modal-step--measure');
    if (ownLimit.endsWith('px')) stepCard.style.maxHeight = `min(100%, ${ownLimit})`;
    if (region !== card) return;
    const width = card.getBoundingClientRect().width;
    if (wanted.width > width - 1) card.style.minWidth = `${Math.min(wanted.width + width - element.getBoundingClientRect().width, innerWidth - 16)}px`;
    place();
    const box = getComputedStyle(card);
    const chrome = card.getBoundingClientRect().height - element.getBoundingClientRect().height;
    const limit = box.maxHeight.endsWith('px') ? parseFloat(box.maxHeight) : innerHeight - 48;
    // Content that spills past the dialog's own box still has to fit.
    const needed = Math.min(Math.max(wanted.height, wantedScroll, laidOut) + chrome, limit);
    if (needed > card.getBoundingClientRect().height) card.style.minHeight = `${needed}px`;
    place();
  };
  fit();
  // Callers often fill the dialog, or name its size with a class, right after opening it.
  let refit = false;
  const scheduleFit = (): void => {
    if (refit) return;
    refit = true;
    queueMicrotask(() => { refit = false; if (!signal.aborted) fit(); });
  };
  scheduleFit();
  const classes = new MutationObserver(scheduleFit);
  classes.observe(stepCard, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
  signal.addEventListener('abort', () => classes.disconnect(), { once: true });
  const resize = new ResizeObserver(place);
  resize.observe(region);
  addEventListener('resize', place, { signal });
  // A modal still entering moves under the step: it lands where the content does.
  void Promise.allSettled(top.getAnimations({ subtree: true }).map(animation => animation.finished))
    .then(() => { if (!signal.aborted) place(); });
  let closed = false;
  const close = (reason: ModalCloseReason = 'api', immediate = false): boolean => {
    if (closed) return true;
    if (reason !== 'owner' && options.canClose && !options.canClose(reason)) return false;
    closed = true;
    controller.abort();
    resize.disconnect();
    openSteps.set(top, (openSteps.get(top) ?? []).filter(step => step.element !== element));
    // Popups opened from the step (a select, a menu) leave with it, even mid-exit.
    if (immediate) removeOwnedSurfaces(element);
    element.remove();
    undo.forEach(release => release());
    card.style.minHeight = minHeight;
    card.style.minWidth = minWidth;
    if (!openSteps.get(top)?.length) {
      if (hostHidden === null) card.removeAttribute('aria-hidden');
      else card.setAttribute('aria-hidden', hostHidden);
    }
    if (!immediate) slide(below ? [below] : [...region.children].filter((child): child is HTMLElement => child instanceof HTMLElement), -24);
    options.onClose?.(reason);
    if (returnFocus instanceof HTMLElement && returnFocus.isConnected && !returnFocus.closest('[inert], [hidden]')) {
      returnFocus.focus({ preventScroll: true });
    }
    return true;
  };
  openSteps.set(top, [...openSteps.get(top) ?? [], {
    element, dismiss: () => { if (options.closeOnBackdrop !== false) close('backdrop'); },
  }]);
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || topModal() !== top || openSteps.get(top)?.at(-1)?.element !== element || hasOwnedSurface(element)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      const field = event.target;
      if (field instanceof HTMLInputElement && field.hasAttribute('data-clear-on-escape') && field.value && stepCard.contains(field)) {
        field.value = '';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      if (options.closeOnEscape !== false) close('escape');
    } else if (event.key === 'Tab') trapTab(stepCard, event);
    else options.onKeydown?.(event);
  }, { capture: true, signal });
  stepCard.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-modal-close]') : null;
    if (button && stepCard.contains(button) && !button.matches(':disabled')) close('button');
  }, { signal });
  if (options.closeWithSession) {
    const unbind = [
      appEvents.on('session.changed', () => close('session', true)),
      appEvents.on('network.disconnected', () => { if (isForegroundEvent()) close('session', true); }),
    ];
    signal.addEventListener('abort', () => unbind.forEach(off => off()), { once: true });
  }
  for (const owner of [lifetimes.get(top), options.signal]) {
    if (owner?.aborted) close('owner', true);
    else owner?.addEventListener('abort', () => close('owner', true), { once: true, signal });
  }
  if (!closed) {
    slide([element], 24);
    if (options.initialFocus !== false) focusInitially(stepCard, options.initialFocus);
  }
  return {
    element, card: stepCard, signal, close,
    get closed() { return closed; },
  };
}