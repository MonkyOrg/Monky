import { t } from '../i18n';
import { html, trustedHtml, type SafeHtml } from './html';

type SwitchName =
  /** The switch's own name, when no visible text names it. */
  | { label: string; labelledBy?: never }
  /** The id of the visible text that names it, such as the title of its row. */
  | { labelledBy: string; label?: never };

export type SwitchOptions = SwitchName & {
  id?: string;
  checked: boolean;
  disabled?: boolean;
  /** Ids of the text that explains what the switch does. */
  describedBy?: string;
  /** Classes of the input, for code that finds the switch by class. */
  className?: string;
  /** Other attributes of the input, such as `data-*` hooks. */
  attributes?: SafeHtml;
  size?: 'small';
  /** For a switch that only appears once its value is known. */
  wrapperId?: string;
  hidden?: boolean;
};

/**
 * The app's one on/off control (#490): a hidden checkbox drawn by
 * `.toggle-switch`, always announced as a switch and always named. A native
 * checkbox never shows up on its own.
 */
export function renderSwitch(options: SwitchOptions): SafeHtml {
  const name = options.label !== undefined
    ? html`aria-label="${options.label}"`
    : html`aria-labelledby="${options.labelledBy}"`;
  return html`<label class="toggle-switch${options.size === 'small' ? ' toggle-switch-sm' : ''}"${
    options.wrapperId ? html` id="${options.wrapperId}"` : null}${options.hidden ? html` hidden` : null}><input type="checkbox" role="switch"${
    options.id ? html` id="${options.id}"` : null}${options.className ? html` class="${options.className}"` : null} ${name}${
    options.describedBy ? html` aria-describedby="${options.describedBy}"` : null}${options.checked ? html` checked` : null}${
    options.disabled ? html` disabled` : null}${options.attributes ? html` ${options.attributes}` : null}><span class="toggle-slider" aria-hidden="true"></span></label>`;
}

export interface ChoiceCard<T extends string> {
  value: T;
  title: string;
  description?: string;
  icon?: string;
}

export interface ChoiceCardsOptions<T extends string> {
  id: string;
  /** What the group chooses, announced with it. */
  label: string;
  /** The attribute that carries each card's value: code and tests find the cards by it. */
  attribute: `data-${string}`;
  choices: readonly ChoiceCard<T>[];
  selected: T;
  disabled?: boolean;
}

/**
 * A choice among a few options shown as cards (#490), never radio buttons:
 * each card is a button with `aria-pressed`, drawn by `.input-mode-card`.
 * `selectChoiceCard` moves the selection.
 */
export function renderChoiceCards<T extends string>(options: ChoiceCardsOptions<T>): SafeHtml {
  const attribute = trustedHtml(options.attribute);
  return html`<div class="input-mode-cards" id="${options.id}" role="group" aria-label="${options.label}">${options.choices.map(choice => html`
    <button type="button" class="input-mode-card" ${attribute}="${choice.value}" aria-pressed="${choice.value === options.selected}"${
      options.disabled ? html` disabled` : null}>
      <span class="input-mode-card-title">${choice.icon ? html`<span class="material-symbols-outlined md-18" aria-hidden="true">${choice.icon}</span>` : null}${choice.title}</span>
      ${choice.description ? html`<span class="input-mode-card-description">${choice.description}</span>` : null}
    </button>`)}
  </div>`;
}

/** Marks the card with `value` as the chosen one in its group. */
export function selectChoiceCard(group: ParentNode, attribute: `data-${string}`, value: string): void {
  group.querySelectorAll<HTMLElement>(`[${attribute}]`).forEach((card) => {
    card.setAttribute('aria-pressed', String(card.getAttribute(attribute) === value));
  });
}

export interface ColorSwatchOptions {
  color: string;
  /** The color's name, announced and shown on hover. */
  label: string;
  selected?: boolean;
  size?: 'medium' | 'large';
}

/**
 * One color of a set to choose from. The set goes in an element with
 * `role="radiogroup"`, made to work by `bindColorSwatches`.
 */
export function renderColorSwatch({ color, label, selected = false, size }: ColorSwatchOptions): SafeHtml {
  return html`<button type="button" role="radio" class="color-swatch${size ? ` color-swatch--${size}` : ''}" data-swatch-color="${color}"
    style="--swatch-color: ${color}" aria-label="${label}" data-tooltip="${label}" aria-checked="${selected}" tabindex="${selected ? 0 : -1}">
    <span class="material-symbols-outlined md-18" aria-hidden="true">check</span>
  </button>`;
}

const swatchesOf = (group: ParentNode): HTMLButtonElement[] => [...group.querySelectorAll<HTMLButtonElement>('[data-swatch-color]')];

/** Marks `color` as the chosen one; false when it is not in the set, whose first color then takes the focus. */
export function selectColorSwatch(group: ParentNode, color: string): boolean {
  const swatches = swatchesOf(group);
  const chosen = swatches.find(swatch => swatch.dataset.swatchColor === color);
  for (const swatch of swatches) {
    swatch.setAttribute('aria-checked', String(swatch === chosen));
    swatch.tabIndex = swatch === (chosen ?? swatches[0]) ? 0 : -1;
  }
  return chosen !== undefined;
}

/** Picks a color by clicking it or by moving through the set with the arrow keys, like any radio group. */
export function bindColorSwatches(group: HTMLElement, onPick: (color: string) => void, signal: AbortSignal): void {
  const pick = (swatch: HTMLButtonElement): void => {
    const color = swatch.dataset.swatchColor;
    if (!color) return;
    selectColorSwatch(group, color);
    onPick(color);
  };
  group.addEventListener('click', (event) => {
    const swatch = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-swatch-color]') : null;
    if (swatch) pick(swatch);
  }, { signal });
  group.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    const swatches = swatchesOf(group);
    const current = swatches.findIndex(swatch => swatch === event.target);
    if (!step || current < 0) return;
    event.preventDefault();
    const next = swatches[(current + step + swatches.length) % swatches.length];
    next.focus();
    pick(next);
  }, { signal });
}

export interface SearchFieldOptions {
  id: string;
  /** Names the field and shows inside it while it is empty. */
  label: string;
  /** Id of the list the field filters. */
  controls?: string;
}

/**
 * The app's search box for a list: as wide as its row, with the magnifier
 * inside and a button that empties it once something is typed. Inside a modal,
 * Escape empties it before closing anything. `bindSearchFields` makes it work.
 */
export function renderSearchField(options: SearchFieldOptions): SafeHtml {
  return html`<div class="search-field">
    <span class="material-symbols-outlined md-18 search-field-icon" aria-hidden="true">search</span>
    <input type="text" id="${options.id}" class="search-field-input" autocomplete="off" spellcheck="false" data-clear-on-escape
      placeholder="${options.label}" aria-label="${options.label}"${options.controls ? html` aria-controls="${options.controls}"` : null}>
    <button type="button" class="search-field-clear" aria-label="${t('common.clear')}" data-tooltip="${t('common.clear')}" hidden>
      <span class="material-symbols-outlined md-16" aria-hidden="true">close</span>
    </button>
  </div>`;
}

/** Shows the clear button of a search field only while it holds text. */
export function syncSearchField(input: HTMLInputElement): void {
  const clear = input.closest('.search-field')?.querySelector<HTMLButtonElement>('.search-field-clear');
  if (clear) clear.hidden = !input.value;
}

/**
 * Keeps the search fields under `root` working, including fields drawn later:
 * the clear button follows the typed text, and pressing it empties the field
 * like typing would (an `input` event) and puts the focus back in it.
 */
export function bindSearchFields(root: HTMLElement, signal: AbortSignal): void {
  root.addEventListener('input', (event) => {
    if (event.target instanceof HTMLInputElement && event.target.classList.contains('search-field-input')) syncSearchField(event.target);
  }, { signal });
  root.addEventListener('click', (event) => {
    const clear = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.search-field-clear') : null;
    const input = clear?.closest('.search-field')?.querySelector<HTMLInputElement>('.search-field-input');
    if (!clear || !input || !root.contains(clear)) return;
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus({ preventScroll: true });
  }, { signal });
}
