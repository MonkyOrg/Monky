import { t, type TranslationKey } from '../../i18n';
import { html, trustedHtml, type HtmlValue, type SafeHtml } from '../../utils/html';
import { desktopOnlyBadge } from '../../utils/desktopOnly';

/** One entry of a settings sidebar: the app's settings and a server's settings declare theirs once, as a table. */
export interface SettingsTabEntry {
  id: string;
  icon: string;
  label: TranslationKey;
  /** A divider goes above it in the sidebar. */
  separated?: boolean;
  /** Only the desktop app uses it (#858): still selectable, it shows its content read-only. */
  desktopOnly?: boolean;
}

/** The icon and the name of a tab, for its sidebar button and for the title above its panel. */
export function renderSettingsTabLabel(tab: SettingsTabEntry): SafeHtml {
  return html`<span class="material-symbols-outlined md-18" aria-hidden="true">${tab.icon}</span><span>${t(tab.label)}</span>`;
}

/** The sidebar's heading and its tab buttons; `active` is the tab shown first. */
export function renderSettingsTabButtons(tabs: readonly SettingsTabEntry[], active: string): SafeHtml {
  return html`<div class="settings-sidebar-title">${t('connection.settingsTitle')}</div>
    ${tabs.map(tab => html`${tab.separated ? html`<div class="settings-sidebar-divider" role="separator"></div>` : null}
      <button type="button" class="settings-tab-btn${tab.id === active ? ' active' : ''}" data-tab="${tab.id}"
        ${tab.id === active ? html`aria-current="page"` : null}${tab.desktopOnly ? html` data-tooltip="${t('desktopOnly.tooltip')}"` : null}>${
          renderSettingsTabLabel(tab)}${tab.desktopOnly ? trustedHtml(desktopOnlyBadge()) : null}</button>`)}`;
}

export interface SettingsSectionOptions {
  /** Its `data-settings-section`: the sidebar lists it under the tab and scrolls to it. */
  id: string;
  label: string;
  icon: string;
  description?: string;
  content: SafeHtml;
}

/** A titled group of a settings tab, drawn like every other tab's groups and listed in the sidebar. */
export function renderSettingsSection(section: SettingsSectionOptions): SafeHtml {
  return html`<section class="settings-group" data-settings-section="${section.id}" data-settings-label="${section.label}">
    <h3 class="settings-group-title" tabindex="-1"><span class="material-symbols-outlined md-16" aria-hidden="true">${section.icon}</span>${section.label}</h3>
    ${section.description ? html`<p class="settings-group-desc">${section.description}</p>` : null}
    ${section.content}
  </section>`;
}

export type SettingsCardOptions = (
  | { icon: string; media?: never }
  /** Drawn at the card's start in place of the icon: a member's avatar, a role's color. */
  | { media: SafeHtml; icon?: never }
) & {
  title: string;
  /** Id of the title, so the card's switch can be named by it. */
  titleId?: string;
  /** Short labels after the title, such as "You" or "Owner"; they wrap below a long title. */
  badges?: SafeHtml | null;
  description?: HtmlValue;
  /** What sits at its right: a switch or a few buttons. */
  control?: SafeHtml;
  /** An item of a list, whose title is a name kept as written, rather than a setting. */
  item?: boolean;
  attributes?: SafeHtml;
};

/** One setting or item of a settings tab: icon, title and description, with its control at the right. */
export function renderSettingsCard(card: SettingsCardOptions): SafeHtml {
  return html`<div class="settings-card${card.item ? ' settings-card-item' : ''}"${card.attributes ? html` ${card.attributes}` : null}>
    ${card.media ? html`<div class="settings-card-media">${card.media}</div>` : null}
    <div class="settings-card-info">
      <span class="settings-card-title"${card.titleId ? html` id="${card.titleId}"` : null}>${card.icon
        ? html`<span class="material-symbols-outlined md-16" aria-hidden="true">${card.icon}</span>` : null}<span>${card.title}</span>${
        card.badges ? html`<span class="settings-card-badges">${card.badges}</span>` : null}</span>
      ${card.description === undefined || card.description === null ? null : html`<div class="settings-card-desc">${card.description}</div>`}
    </div>
    ${card.control ? html`<div class="settings-card-control">${card.control}</div>` : null}
  </div>`;
}

/** Marks the tab shown now in the sidebar and returns its button. */
export function selectSettingsTab(root: ParentNode, id: string): HTMLButtonElement | null {
  let selected: HTMLButtonElement | null = null;
  for (const button of root.querySelectorAll<HTMLButtonElement>('.settings-tab-btn[data-tab]')) {
    const active = button.dataset.tab === id;
    button.classList.toggle('active', active);
    if (active) {
      button.setAttribute('aria-current', 'page');
      selected = button;
    } else button.removeAttribute('aria-current');
  }
  return selected;
}
