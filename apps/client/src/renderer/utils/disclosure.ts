import { html, type SafeHtml } from './html';
import { setSurfaceVisible } from './surfaceVisibility';

export interface DisclosureCardOptions {
  id: string;
  /** Id of the panel the card opens, rendered `hidden` right after it. */
  controls: string;
  icon: string;
  title: string;
  description: string;
}

/** A card that opens the panel below it, for what most people can skip. */
export function renderDisclosureCard(options: DisclosureCardOptions): SafeHtml {
  return html`<button type="button" class="disclosure-card" id="${options.id}" aria-expanded="false" aria-controls="${options.controls}">
    <span class="material-symbols-outlined md-18" aria-hidden="true">${options.icon}</span>
    <span class="channel-privacy-info">
      <span class="channel-privacy-title">${options.title}</span>
      <span class="channel-privacy-desc">${options.description}</span>
    </span>
    <span class="material-symbols-outlined md-20 disclosure-card-chevron" aria-hidden="true">expand_more</span>
  </button>`;
}

export function isDisclosureOpen(card: HTMLElement): boolean {
  return card.getAttribute('aria-expanded') === 'true';
}

export function setDisclosureOpen(card: HTMLElement, panel: HTMLElement, open: boolean): void {
  if (isDisclosureOpen(card) === open) return;
  card.setAttribute('aria-expanded', String(open));
  setSurfaceVisible(panel, open);
}
