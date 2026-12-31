import { t } from '../../i18n';
import { html } from '../../utils/html';
import { cancelCompactPageTransition, cancelSurfaceMotion, transitionCompactPage } from '../../utils/surfaceMotion';
import { revealWithin } from '../../utils/scroll';
import { COMPACT_VIEWPORT_QUERY, PHONE_LANDSCAPE_QUERY } from '../../utils/viewport';

export interface CompactSettingsOptions {
  initialDetail?: boolean;
  onPageVisibilityChanged?: (visible: boolean) => void;
}

/** What opens a page from the index: its row there, or the sidebar's button where there is no such list. */
const PAGE_BUTTONS = '.settings-tab-btn, .settings-index-row[data-settings-page]';

let nextIndexId = 0;

/**
 * Mobile settings are a category index and a detail page, not a row of desktop tabs.
 * A phone on its side has the width for both, so it shows them side by side again.
 */
export class CompactSettingsNavigation {
  private readonly compact = window.matchMedia(COMPACT_VIEWPORT_QUERY);
  private readonly landscape = window.matchMedia(PHONE_LANDSCAPE_QUERY);
  private readonly lifetime = new AbortController();
  private readonly header = document.createElement('div');
  private readonly back = document.createElement('button');
  private readonly card: HTMLElement;
  private readonly main: HTMLElement;
  /** The app's settings have their own grouped index; other settings turn the sidebar itself into one. */
  private readonly index: HTMLElement | null;
  private readonly tabs: Array<{ button: HTMLButtonElement; tabIndex: string | null }>;
  private readonly labelledBy: string | null;
  public detail: boolean;

  constructor(
    root: HTMLElement,
    private readonly sidebar: HTMLElement,
    private readonly options: CompactSettingsOptions,
    private readonly onReveal: (opened: boolean) => void,
  ) {
    this.card = sidebar.closest<HTMLElement>('.settings-modal-card')!;
    this.main = this.card.querySelector<HTMLElement>('.settings-main-container')!;
    this.labelledBy = this.card.getAttribute('aria-labelledby');
    this.detail = options.initialDetail ?? false;
    this.index = sidebar.querySelector<HTMLElement>('.settings-index');
    this.tabs = [...sidebar.querySelectorAll<HTMLButtonElement>(this.index ? '.settings-index-row' : '.settings-tab-btn')]
      .map(button => ({ button, tabIndex: button.getAttribute('tabindex') }));
    this.header.className = 'compact-settings-index-header';
    const id = `compact-settings-index-${++nextIndexId}`;
    const label = this.card.getAttribute('aria-label')
      || sidebar.querySelector('.settings-sidebar-title, .bot-settings-sidebar-title')?.textContent || t('connection.settingsTitle');
    this.header.innerHTML = String(html`<button type="button" class="btn btn-icon" data-modal-close aria-label="${t('common.back')}">
        <span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>
      </button><h2 id="${id}">${label}</h2>`);
    this.back.type = 'button';
    this.back.className = 'btn btn-icon compact-settings-back';
    this.back.setAttribute('aria-label', t('common.back'));
    this.back.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>';
    this.card.prepend(this.header);
    this.main.querySelector('.settings-content-header')?.prepend(this.back);
    const { signal } = this.lifetime;
    this.back.addEventListener('click', () => this.goBack(), { signal });
    root.addEventListener('click', event => {
      const tab = event.target instanceof Element ? event.target.closest(PAGE_BUTTONS) : null;
      if (!tab || !sidebar.contains(tab) || tab.getAttribute('aria-disabled') === 'true') return;
      // Side by side, the choice still counts: turning the phone upright opens that page.
      if (this.paged) this.showDetail(true, tab.classList.contains('active'));
      else if (this.compact.matches) this.detail = true;
    }, { capture: true, signal });
    root.addEventListener('keydown', event => {
      if (!this.paged || this.detail || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      const index = this.tabs.findIndex(({ button }) => button === event.target);
      if (index < 0) return;
      event.preventDefault();
      event.stopPropagation();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? this.tabs.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + this.tabs.length) % this.tabs.length;
      const target = this.tabs[next]?.button;
      if (target) {
        target.focus({ preventScroll: true });
        revealWithin(this.sidebar, target);
      }
    }, { capture: true, signal });
    const layoutChanged = (): void => {
      cancelCompactPageTransition(this.card);
      this.apply();
      options.onPageVisibilityChanged?.(this.visible);
    };
    this.compact.addEventListener('change', layoutChanged, { signal });
    this.landscape.addEventListener('change', layoutChanged, { signal });
    this.apply();
  }

  /** One page at a time: the index, then the chosen category. */
  public get paged(): boolean {
    return this.compact.matches && !this.landscape.matches;
  }

  public get visible(): boolean {
    return !this.paged || this.detail;
  }

  private apply(): void {
    cancelSurfaceMotion(this.main);
    this.sidebar.hidden = this.paged && this.detail;
    this.sidebar.inert = this.sidebar.hidden;
    this.main.hidden = !this.visible;
    this.main.inert = !this.visible;
    this.header.hidden = !this.paged || this.detail;
    this.back.hidden = !this.paged;
    this.card.toggleAttribute('data-settings-paged', this.paged);
    if (this.index) this.index.hidden = !this.paged;
    this.card.dataset.settingsScreen = this.detail ? 'detail' : 'index';
    const label = this.header.querySelector('h2')!.id;
    if (this.paged && !this.detail) this.card.setAttribute('aria-labelledby', label);
    else if (this.labelledBy) this.card.setAttribute('aria-labelledby', this.labelledBy);
    this.tabs.forEach(({ button, tabIndex }) => {
      if (this.paged) button.tabIndex = 0;
      else if (tabIndex === null) button.removeAttribute('tabindex');
      else button.setAttribute('tabindex', tabIndex);
    });
    const focused = document.activeElement;
    if (this.paged && focused instanceof HTMLElement && this.card.contains(focused)
      && (focused.closest('[inert]') || !focused.checkVisibility())) {
      (this.detail ? this.back : this.tabs.find(({ button }) => button.classList.contains('active'))?.button)
        ?.focus({ preventScroll: true });
    }
  }

  public showDetail(focus = false, notify = true): void {
    const changed = !this.detail;
    this.detail = true;
    if (changed && notify) this.options.onPageVisibilityChanged?.(this.visible);
    const reveal = () => {
      this.apply();
      this.onReveal(changed);
      if (focus && this.paged) this.back.focus({ preventScroll: true });
    };
    if (changed && this.paged) transitionCompactPage(this.card, reveal, 1);
    else reveal();
  }

  public goBack(): boolean {
    if (!this.paged || !this.detail || !this.tabs.length) return false;
    this.detail = false;
    this.options.onPageVisibilityChanged?.(false);
    transitionCompactPage(this.card, () => {
      this.apply();
      (this.tabs.find(({ button }) => button.classList.contains('active')) ?? this.tabs[0]).button.focus({ preventScroll: true });
    }, -1);
    return true;
  }

  public destroy(): void {
    cancelCompactPageTransition(this.card);
    this.lifetime.abort();
    cancelSurfaceMotion(this.main);
    cancelSurfaceMotion(this.sidebar);
    this.sidebar.hidden = this.sidebar.inert = this.main.hidden = this.main.inert = false;
    if (this.labelledBy) this.card.setAttribute('aria-labelledby', this.labelledBy);
    delete this.card.dataset.settingsScreen;
    this.card.removeAttribute('data-settings-paged');
    if (this.index) this.index.hidden = true;
    this.header.remove();
    this.back.remove();
    this.tabs.forEach(({ button, tabIndex }) => {
      if (tabIndex === null) button.removeAttribute('tabindex');
      else button.setAttribute('tabindex', tabIndex);
    });
  }
}
