import { settingsStore } from '../../stores/settingsStore';
import { t } from '../../i18n';
import { html, trustedHtml, type SafeHtml } from '../../utils/html';
import { renderSwitch } from '../../utils/formControls';
import { animateEnter, cancelSurfaceMotion, hideWithMotion, ownSurface } from '../../utils/surfaceMotion';

const GAP = 6;
const MARGIN = 8;

/** One row of a card's options: an icon and a label, with the attributes the stage drives it by. */
export function stageMenuItem(
  icon: string, label: string, attributes: SafeHtml, options: { stayOpen?: boolean; className?: string } = {},
): SafeHtml {
  return html`<button type="button" class="stage-card-menu-item${options.className ? ` ${options.className}` : ''}" ${attributes}${
    options.stayOpen ? null : html` data-menu-close`}>
    <span class="material-symbols-outlined md-18" aria-hidden="true">${icon}</span>
    <span class="stage-card-menu-label">${label}</span>
  </button>`;
}

/** Shows or hides the telemetry overlays of every video on the stage, as the Quality setting does. */
export function renderTelemetryMenuItem(id: string): SafeHtml {
  return html`<div class="stage-card-menu-item stage-card-menu-switch">
    <span class="material-symbols-outlined md-18" aria-hidden="true">monitoring</span>
    <span class="stage-card-menu-label" id="${id}">${t('stage.telemetryShow')}</span>
    ${renderSwitch({ labelledBy: id, checked: settingsStore.screenShareTelemetryEnabled, size: 'small', className: 'stage-telemetry-toggle' })}
  </div>`;
}

/**
 * The gear beside a video's fullscreen button and the options it opens, like a
 * video player's settings: what is used less often stays out of the picture.
 * The rows keep the classes and data attributes the stage already drives, so
 * each one works as it did as a standalone button. `id` must stay the same
 * across renders of the card: its markup decides whether the card is kept.
 */
export function renderStageCardMenu(id: string, items: readonly SafeHtml[]): SafeHtml {
  if (items.length === 0) return trustedHtml('');
  return html`<div class="stage-card-menu-wrapper">
    <button type="button" class="stage-card-menu-button" aria-haspopup="true" aria-expanded="false" aria-controls="${id}"
      title="${t('stage.cardOptions')}" aria-label="${t('stage.cardOptions')}">
      <span class="material-symbols-outlined md-18" aria-hidden="true">settings</span>
    </button>
    <div id="${id}" class="stage-card-menu" popover="manual" role="group" aria-label="${t('stage.cardOptions')}" tabindex="-1" hidden>
      ${items}
    </div>
  </div>`;
}

/**
 * Opens and closes one card's options. The menu sits in the top layer, so the
 * card's edges and fullscreen never cut it, and it is owned by its button, so
 * the stage keeps its controls visible while it is open.
 */
export class StageCardMenu {
  private readonly events = new AbortController();
  private readonly button: HTMLButtonElement;
  private readonly menu: HTMLElement;
  private readonly resize: ResizeObserver;
  private disown: (() => void) | null = null;

  constructor(private readonly root: HTMLElement) {
    const button = root.querySelector<HTMLButtonElement>('.stage-card-menu-button');
    const menu = root.querySelector<HTMLElement>('.stage-card-menu');
    if (!button || !menu) throw new Error('A stage card menu is missing its parts.');
    this.button = button;
    this.menu = menu;
    const options = { signal: this.events.signal };
    button.addEventListener('click', () => {
      if (this.isOpen) this.close();
      else this.open(true);
    }, options);
    menu.addEventListener('click', event => {
      const item = event.target instanceof Element ? event.target.closest('[data-menu-close]') : null;
      // Captured, since the items stop their clicks; closing waits for the item's own handler to run.
      if (item) queueMicrotask(() => this.close());
    }, { ...options, capture: true });
    // The whole telemetry row flips its switch, not only the switch itself.
    menu.addEventListener('click', event => {
      if (!(event.target instanceof Element) || event.target.closest('.toggle-switch')) return;
      event.target.closest('.stage-card-menu-switch')?.querySelector<HTMLInputElement>('.stage-telemetry-toggle')?.click();
    }, options);
    menu.addEventListener('change', event => {
      if (!(event.target instanceof HTMLInputElement) || !event.target.classList.contains('stage-telemetry-toggle')) return;
      settingsStore.screenShareTelemetryEnabled = event.target.checked;
      settingsStore.save();
    }, options);
    root.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !this.isOpen) return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
      this.button.focus();
    }, options);
    document.addEventListener('pointerdown', event => {
      if (this.isOpen && event.target instanceof Node && !root.contains(event.target)) this.close();
    }, { ...options, capture: true });
    root.addEventListener('focusout', event => {
      if (this.isOpen && (!(event.relatedTarget instanceof Node) || !root.contains(event.relatedTarget))) this.close();
    }, options);
    window.addEventListener('resize', () => this.position(), options);
    document.addEventListener('scroll', () => this.position(), { ...options, capture: true });
    // The quality list opens inside the menu: it grows upward from the gear, never off screen.
    this.resize = new ResizeObserver(() => this.position());
    this.resize.observe(menu);
  }

  private get isOpen(): boolean {
    return this.button.getAttribute('aria-expanded') === 'true';
  }

  private open(focusFirst: boolean): void {
    if (!this.root.isConnected || this.events.signal.aborted) return;
    cancelSurfaceMotion(this.menu);
    this.menu.hidden = false;
    this.menu.showPopover();
    this.button.setAttribute('aria-expanded', 'true');
    this.disown = ownSurface(this.menu, this.button);
    this.position();
    animateEnter(this.menu);
    if (focusFirst) this.menu.querySelector<HTMLElement>('button:not([hidden]):not(:disabled), input')?.focus({ preventScroll: true });
  }

  private close(): void {
    if (!this.isOpen) return;
    this.button.setAttribute('aria-expanded', 'false');
    this.disown?.();
    this.disown = null;
    hideWithMotion(this.menu, 'popover', () => {
      if (this.menu.matches(':popover-open')) this.menu.hidePopover();
    });
  }

  /** Above the gear, its right edge on the gear's; below it when there is no room above. */
  private position(): void {
    if (!this.menu.matches(':popover-open')) return;
    const anchor = this.button.getBoundingClientRect();
    const box = this.menu.getBoundingClientRect();
    const above = anchor.top - GAP - box.height;
    const top = above >= MARGIN ? above : Math.min(anchor.bottom + GAP, innerHeight - box.height - MARGIN);
    this.menu.style.left = `${Math.max(MARGIN, Math.min(anchor.right - box.width, innerWidth - box.width - MARGIN))}px`;
    this.menu.style.top = `${Math.max(MARGIN, top)}px`;
    this.menu.style.transformOrigin = above >= MARGIN ? 'right bottom' : 'right top';
  }

  public destroy(): void {
    this.events.abort();
    this.resize.disconnect();
    this.disown?.();
    this.disown = null;
    cancelSurfaceMotion(this.menu);
    if (this.menu.matches(':popover-open')) this.menu.hidePopover();
    this.menu.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }
}
