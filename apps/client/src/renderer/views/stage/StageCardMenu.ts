import { settingsStore } from '../../stores/settingsStore';
import { t } from '../../i18n';
import { html, trustedHtml, type SafeHtml } from '../../utils/html';
import { renderSwitch } from '../../utils/formControls';
import { animateEnter, cancelSurfaceMotion, hideWithMotion, ownSurface } from '../../utils/surfaceMotion';
import { setSurfaceVisible } from '../../utils/surfaceVisibility';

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

/** A row whose whole width flips the switch at its end. */
export function stageMenuSwitch(
  icon: string, label: string, options: { id: string; checked: boolean; className: string; title?: string },
): SafeHtml {
  return html`<div class="stage-card-menu-item stage-card-menu-switch"${options.title ? html` title="${options.title}"` : null}>
    <span class="material-symbols-outlined md-18" aria-hidden="true">${icon}</span>
    <span class="stage-card-menu-label" id="${options.id}">${label}</span>
    ${renderSwitch({ labelledBy: options.id, checked: options.checked, size: 'small', className: options.className })}
  </div>`;
}

/** Shows or hides the telemetry overlays of every video on the stage, as the Quality setting does. */
export function renderTelemetryMenuItem(id: string): SafeHtml {
  return stageMenuSwitch('monitoring', t('stage.telemetryShow'),
    { id, checked: settingsStore.screenShareTelemetryEnabled, className: 'stage-telemetry-toggle' });
}

/**
 * A row that unfolds a list of choices under it, with the current one beside its label, like a
 * video player's quality menu. `toggleClass` and `listClass` name the row and the list for whoever
 * fills or drives them; StageCardMenu opens and closes it.
 */
export function renderStageSubmenu(parts: {
  icon: string; label: string; value: string; toggleClass: string; listClass: string;
  listAttributes?: SafeHtml; choices?: SafeHtml | readonly SafeHtml[];
}): SafeHtml {
  return html`<div class="stage-card-submenu-wrapper">
    <button type="button" class="stage-card-menu-item stage-card-submenu-toggle ${parts.toggleClass}" aria-expanded="false" title="${parts.label}">
      <span class="material-symbols-outlined md-18" aria-hidden="true">${parts.icon}</span>
      <span class="stage-card-menu-label">${parts.label}</span>
      <span class="stage-card-menu-value">${parts.value}</span>
      <span class="material-symbols-outlined md-18 stage-card-menu-chevron" aria-hidden="true">expand_more</span>
    </button>
    <div class="stage-card-submenu ${parts.listClass}" hidden role="group" aria-label="${parts.label}"${parts.listAttributes ? html` ${parts.listAttributes}` : null}>
      ${parts.choices ?? null}
    </div>
  </div>`;
}

/** One choice of a submenu: a check on the current one, a title and an optional detail line. */
export function stageSubmenuChoice(attributes: SafeHtml, pressed: boolean, title: string, detail?: string): SafeHtml {
  return html`<button type="button" class="stage-card-submenu-option" ${attributes} aria-pressed="${pressed}">
    <span class="material-symbols-outlined md-18 stage-card-submenu-check" aria-hidden="true">check</span>
    <span class="stage-card-submenu-text">
      <span class="stage-card-submenu-title">${title}</span>
      ${detail ? html`<span class="stage-card-submenu-detail">${detail}</span>` : null}
    </span>
  </button>`;
}

/** Folds or unfolds the submenu `toggle` heads. */
export function setStageSubmenuOpen(toggle: HTMLElement, open: boolean): void {
  const list = toggle.parentElement?.querySelector<HTMLElement>('.stage-card-submenu');
  if (!list || (toggle.getAttribute('aria-expanded') === 'true') === open) return;
  toggle.setAttribute('aria-expanded', String(open));
  setSurfaceVisible(list, open, 'popover');
}

/** Folds the submenu a choice was made in and gives the focus back to its row. */
export function closeStageSubmenuOf(choice: HTMLElement): void {
  const toggle = choice.closest('.stage-card-submenu-wrapper')?.querySelector<HTMLElement>('.stage-card-submenu-toggle');
  if (!toggle) return;
  setStageSubmenuOpen(toggle, false);
  toggle.focus();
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
    // The whole row of a switch flips it, not only the switch itself.
    menu.addEventListener('click', event => {
      if (!(event.target instanceof Element) || event.target.closest('.toggle-switch')) return;
      const input = event.target.closest('.stage-card-menu-switch')?.querySelector<HTMLInputElement>('.toggle-switch input');
      if (input && !input.disabled) input.click();
    }, options);
    menu.addEventListener('click', event => {
      const toggle = event.target instanceof Element ? event.target.closest<HTMLElement>('.stage-card-submenu-toggle') : null;
      if (!toggle) return;
      event.stopPropagation();
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      setStageSubmenuOpen(toggle, open);
      if (open) toggle.parentElement?.querySelector<HTMLElement>('.stage-card-submenu [aria-pressed="true"]')?.focus();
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
      // Escape folds the open list it is in first, then closes the options.
      const toggle = event.target instanceof Element
        ? event.target.closest('.stage-card-submenu-wrapper')?.querySelector<HTMLElement>('.stage-card-submenu-toggle[aria-expanded="true"]')
        : null;
      if (toggle) {
        setStageSubmenuOpen(toggle, false);
        toggle.focus();
        return;
      }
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
    this.menu.querySelectorAll<HTMLElement>('.stage-card-submenu').forEach(cancelSurfaceMotion);
    if (this.menu.matches(':popover-open')) this.menu.hidePopover();
    this.menu.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }
}
