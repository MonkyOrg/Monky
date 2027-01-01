import { appEvents } from '../../core/EventBus';
import { t, type TranslationKey } from '../../i18n';
import { settingsStore } from '../../stores/settingsStore';
import { html, trustedHtml, type SafeHtml } from '../../utils/html';
import { cancelVisibilityMotion, setSurfaceVisible } from '../../utils/surfaceVisibility';
import {
  animateEnter, cancelSurfaceMotion, hideWithMotion, ownSurface, positionAnchoredSurface,
} from '../../utils/surfaceMotion';
import { FLOAT_CORNERS, FOCUS_LAYOUTS, focusLayoutBlock, hasMainTile, type FloatCorner, type FocusLayout } from '../../utils/focusLayout';
import type { StageFocusLayout } from './StageFocusLayout';

const LAYOUT_NAMES: Readonly<Record<FocusLayout, TranslationKey>> = {
  auto: 'stage.layoutAuto', side: 'stage.layoutSide', bottom: 'stage.layoutBottom',
  floating: 'stage.layoutFloating', columns: 'stage.layoutColumns', rows: 'stage.layoutRows',
};

const CORNERS: Readonly<Record<FloatCorner, readonly [string, TranslationKey]>> = {
  'top-left': ['north_west', 'stage.layoutTopLeft'],
  'top-right': ['north_east', 'stage.layoutTopRight'],
  'bottom-left': ['south_west', 'stage.layoutBottomLeft'],
  'bottom-right': ['south_east', 'stage.layoutBottomRight'],
};

/** Each layout drawn as the boxes it makes, on a 48×28 stage; the last one floats. */
const THUMBNAILS: Readonly<Record<FocusLayout, ReadonlyArray<readonly [number, number, number, number]>>> = {
  auto: [[0, 0, 23, 13], [25, 0, 23, 13], [0, 15, 23, 13], [25, 15, 23, 13]],
  side: [[0, 0, 34, 28], [36, 0, 12, 13], [36, 15, 12, 13]],
  bottom: [[0, 0, 48, 18], [0, 20, 23, 8], [25, 20, 23, 8]],
  floating: [[0, 0, 48, 28], [31, 16, 14, 9]],
  columns: [[0, 0, 23, 28], [25, 0, 23, 28]],
  rows: [[0, 0, 48, 13], [0, 15, 48, 13]],
};

/** The menu's parts, top to bottom. The main tile and the corner show only in the layouts that have them. */
const PARTS = ['options', 'main', 'corner', 'hint'] as const;
type Part = typeof PARTS[number];

export interface FocusedTileName { readonly key: string; readonly label: string }

function thumbnail(layout: FocusLayout): SafeHtml {
  const boxes = THUMBNAILS[layout].map(([x, y, width, height], index) => html`<rect x="${x}" y="${y}" width="${width}"
    height="${height}" rx="2" class="${index === 0 && hasMainTile(layout) ? 'is-main' : layout === 'floating' ? 'is-floating' : ''}"></rect>`);
  return html`<svg class="stage-layout-thumbnail" viewBox="0 0 48 28" aria-hidden="true">${boxes}</svg>`;
}

/** The header's button and its options: the layout, which tile stands out, and the floating one's corner. */
export function renderStageLayoutPicker(): SafeHtml {
  return html`<div class="stage-layout-picker">
    <button id="stage-btn-layout" type="button" class="btn btn-icon stage-layout-button" aria-haspopup="dialog"
      aria-expanded="false" aria-controls="stage-layout-menu" aria-label="${t('stage.layout')}" title="${t('stage.layout')}">
      <span class="material-symbols-outlined" aria-hidden="true">space_dashboard</span>
    </button>
    <div id="stage-layout-menu" class="stage-layout-menu" role="dialog" aria-label="${t('stage.layout')}" popover="manual" hidden>
      ${PARTS.map(part => html`<div class="stage-layout-section" data-part="${part}" hidden></div>`)}
    </div>
  </div>`;
}

/** Opens the layout options, keeping them current while the focused tiles change behind them. */
export class StageLayoutPicker {
  private readonly events = new AbortController();
  private readonly button: HTMLButtonElement;
  private readonly menu: HTMLElement;
  private readonly resize: ResizeObserver;
  private disown: (() => void) | null = null;
  private readonly painted = new Map<HTMLElement, string>();

  constructor(
    private readonly root: HTMLElement,
    private readonly layout: StageFocusLayout,
    private readonly tiles: () => readonly FocusedTileName[],
  ) {
    const button = root.querySelector<HTMLButtonElement>('.stage-layout-button');
    const menu = root.querySelector<HTMLElement>('.stage-layout-menu');
    if (!button || !menu) throw new Error('The stage layout picker is missing its parts.');
    this.button = button;
    this.menu = menu;
    const options = { signal: this.events.signal };
    button.addEventListener('click', () => {
      if (this.isOpen) this.close();
      else this.open();
    }, options);
    menu.addEventListener('click', event => this.pick(event), options);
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
      if (this.isOpen && event.relatedTarget instanceof Node && !root.contains(event.relatedTarget)) this.close();
    }, options);
    window.addEventListener('resize', () => this.position(), options);
    options.signal.addEventListener('abort', appEvents.on('settings.updated', () => this.refresh()), { once: true });
    this.resize = new ResizeObserver(() => this.position());
    this.resize.observe(menu);
  }

  private get isOpen(): boolean {
    return this.button.getAttribute('aria-expanded') === 'true';
  }

  /** Follows what is in focus; does nothing while closed. */
  refresh(): void {
    if (this.isOpen) this.paint(true);
  }

  private paint(animated: boolean): void {
    const focused = this.menu.contains(document.activeElement) && document.activeElement instanceof HTMLElement
      ? document.activeElement.dataset.choice : undefined;
    const contents = this.render();
    for (const name of PARTS) {
      const part = this.part(name);
      const content = contents[name];
      // A part on its way out keeps what it showed.
      const markup = content?.toString();
      if (markup !== undefined && this.painted.get(part) !== markup) {
        this.painted.set(part, markup);
        part.innerHTML = markup;
      }
      if (animated) setSurfaceVisible(part, content !== null);
      else {
        cancelVisibilityMotion(part);
        part.hidden = content === null;
      }
    }
    if (focused === undefined) return;
    const again = this.menu.querySelector<HTMLButtonElement>(
      `:scope > :not([hidden], [data-ui-closing]) [data-choice="${CSS.escape(focused)}"]:not(:disabled)`);
    (again ?? this.button).focus({ preventScroll: true });
  }

  private part(name: Part): HTMLElement {
    const part = this.menu.querySelector<HTMLElement>(`:scope > [data-part="${name}"]`);
    if (!part) throw new Error(`The stage layout menu is missing its ${name} part.`);
    return part;
  }

  destroy(): void {
    this.events.abort();
    this.resize.disconnect();
    this.disown?.();
    this.disown = null;
    for (const name of PARTS) cancelVisibilityMotion(this.part(name));
    cancelSurfaceMotion(this.menu);
    if (this.menu.matches(':popover-open')) this.menu.hidePopover();
  }

  private pick(event: MouseEvent): void {
    const choice = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-choice]')?.dataset.choice : undefined;
    if (choice === undefined) return;
    const [kind, value] = [choice.slice(0, choice.indexOf('/')), choice.slice(choice.indexOf('/') + 1)];
    const layout = FOCUS_LAYOUTS.find(option => option === value);
    const corner = FLOAT_CORNERS.find(option => option === value);
    if (kind === 'layout' && layout) this.layout.choose(layout);
    else if (kind === 'corner' && corner) this.layout.chooseCorner(corner);
    else if (kind === 'main') this.layout.promote(value);
    this.refresh();
  }

  private render(): Readonly<Record<Part, SafeHtml | null>> {
    const tiles = this.tiles();
    const keys = tiles.map(tile => tile.key);
    const active = this.layout.active;
    const alone = focusLayoutBlock('auto', keys) !== null;
    return {
      options: html`
        <div class="stage-layout-title" id="stage-layout-title">${t('stage.layout')}</div>
        ${alone ? html`<div class="stage-layout-note">${t('stage.layoutNeedsTwo')}</div>` : null}
        <div class="stage-layout-options" role="group" aria-labelledby="stage-layout-title">
          ${FOCUS_LAYOUTS.map(layout => {
            const block = focusLayoutBlock(layout, keys);
            const chosen = (alone ? settingsStore.stageFocusLayout : active) === layout;
            return html`<button type="button" class="stage-layout-option" data-choice="layout/${layout}" aria-pressed="${chosen}"
              ${block ? trustedHtml('disabled') : null}>${thumbnail(layout)}<span>${t(LAYOUT_NAMES[layout])}</span></button>`;
          })}
        </div>
        ${focusLayoutBlock('floating', keys) === 'miniapp' ? html`<div class="stage-layout-note">${t('stage.layoutNoMiniapp')}</div>` : null}`,
      main: hasMainTile(active) ? html`
        <div class="stage-layout-title" id="stage-layout-main">${t('stage.layoutMain')}</div>
        <div class="stage-layout-tiles" role="group" aria-labelledby="stage-layout-main">
          ${tiles.map((tile, index) => html`<button type="button" class="stage-layout-tile" data-choice="main/${tile.key}"
            aria-pressed="${index === 0}">${tile.label}</button>`)}
        </div>` : null,
      corner: active === 'floating' ? html`
        <div class="stage-layout-title" id="stage-layout-corner">${t('stage.layoutCorner')}</div>
        <div class="stage-layout-corners" role="group" aria-labelledby="stage-layout-corner">
          ${FLOAT_CORNERS.map(corner => {
            const [icon, name] = CORNERS[corner];
            return html`<button type="button" class="stage-layout-corner" data-choice="corner/${corner}" title="${t(name)}"
              aria-label="${t(name)}" aria-pressed="${settingsStore.stageFocusFloatCorner === corner}">
              <span class="material-symbols-outlined md-18" aria-hidden="true">${icon}</span></button>`;
          })}
        </div>
        <div class="stage-layout-note">${t('stage.layoutFloatHint')}</div>` : null,
      hint: alone ? null : html`<div class="stage-layout-note">${t('stage.layoutDragHint')}</div>`,
    };
  }

  private open(): void {
    if (!this.root.isConnected) return;
    cancelSurfaceMotion(this.menu);
    this.button.setAttribute('aria-expanded', 'true');
    this.paint(false);
    this.menu.hidden = false;
    this.menu.showPopover();
    this.disown = ownSurface(this.menu, this.button);
    this.position();
    animateEnter(this.menu);
    this.part('options').querySelector<HTMLElement>('[aria-pressed="true"]:not(:disabled)')?.focus({ preventScroll: true });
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

  private position(): void {
    if (this.menu.matches(':popover-open')) {
      positionAnchoredSurface(this.menu, this.button, { matchWidth: false, maxHeight: 560, alignEnd: true });
    }
  }
}
