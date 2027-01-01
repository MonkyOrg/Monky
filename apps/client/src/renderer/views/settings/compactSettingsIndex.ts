import { SETTINGS_INDEX, type SettingsPage, type SettingsPageId } from '@monky/client-core';
import { t } from '../../i18n';
import { html, type SafeHtml } from '../../utils/html';

interface SettingsPageTarget<Tab extends string> {
  tab: Tab;
  /** The sections of that tab the page shows; without them, all of it. */
  sections?: readonly string[];
}

/** Where each page of the index lives among the tabs of the app's settings. */
const PAGE_TARGETS = {
  profile: { tab: 'account', sections: ['profile', 'visibility', 'game-activity', 'direct-messages'] },
  language: { tab: 'account', sections: ['language'] },
  servers: { tab: 'account', sections: ['connections'] },
  identity: { tab: 'account', sections: ['identity'] },
  devices: { tab: 'account', sections: ['identity-sessions'] },
  voice: { tab: 'voice_video' },
  notifications: { tab: 'notifications' },
  soundboard: { tab: 'soundboard' },
  stickers: { tab: 'stickers' },
  quality: { tab: 'quality' },
  accessibility: { tab: 'accessibility' },
  logs: { tab: 'logs' },
  about: { tab: 'about' },
  keybinds: { tab: 'keybinds' },
  localTools: { tab: 'local_tools' },
  automation: { tab: 'automation' },
  discord: { tab: 'discord' },
} as const satisfies Record<SettingsPageId, SettingsPageTarget<string>>;

export type SettingsPageTab = typeof PAGE_TARGETS[SettingsPageId]['tab'];

export function settingsPageTarget(page: SettingsPageId): SettingsPageTarget<SettingsPageTab> {
  return PAGE_TARGETS[page];
}

export function isSettingsPage(value: string | undefined): value is SettingsPageId {
  return value !== undefined && Object.hasOwn(PAGE_TARGETS, value);
}

/** The page a tab opens on when it is chosen by its own name: the profile, for the account. */
export function firstPageOf(tab: SettingsPageTab): SettingsPageId {
  return Object.keys(PAGE_TARGETS).filter(isSettingsPage).find(page => PAGE_TARGETS[page].tab === tab) ?? 'profile';
}

export function settingsPageLabel(page: SettingsPageId): string {
  if (page === 'profile') return t('settings.tabAccount');
  const entry = SETTINGS_INDEX.flatMap(group => group.pages).find(({ id }) => id === page);
  return entry ? t(entry.label) : '';
}

export interface CompactSettingsIndexOptions {
  profile: { name: string; avatarUrl: string; status: SafeHtml };
  /** The page shown when nothing else was chosen: focus starts, and returns, on its row. */
  active: SettingsPageId;
  available(page: SettingsPageId): boolean;
  /** Only the desktop app uses it (#858): it still opens, read-only. */
  desktopOnly(page: SettingsPageId): boolean;
  /** Why a page cannot be opened now; null when it can. */
  blocked(page: SettingsPageId): string | null;
}

function renderRow(page: SettingsPage, options: CompactSettingsIndexOptions): SafeHtml {
  const locked = options.desktopOnly(page.id);
  const blocked = options.blocked(page.id);
  return html`<button type="button" class="settings-index-row${page.id === options.active ? ' active' : ''}" data-settings-page="${page.id}"${
    locked ? html` data-locked` : null}${blocked === null ? null : html` data-locked aria-disabled="true"`}>
    <span class="settings-index-icon material-symbols-outlined" aria-hidden="true">${page.icon}</span>
    <span class="settings-index-text"><span class="settings-index-name">${t(page.label)}</span>${
      blocked === null ? null : html`<span class="settings-index-hint">${blocked}</span>`}</span>
    <span class="settings-index-value" data-index-value></span>${
      locked ? html`<span class="sr-only">${t('desktopOnly.tooltip')}</span>` : null}
    <span class="settings-index-chevron material-symbols-outlined" aria-hidden="true">${locked || blocked !== null ? 'lock' : 'chevron_right'}</span>
  </button>`;
}

/**
 * The settings on a phone screen: the profile, then every page grouped by subject, the same list the
 * mobile app draws. Wider screens keep the sidebar with one button per tab.
 */
export function renderCompactSettingsIndex(options: CompactSettingsIndexOptions): SafeHtml {
  const { profile } = options;
  return html`<nav class="settings-index" aria-label="${t('connection.settingsTitle')}" hidden>
    <div class="settings-index-group">
      <button type="button" class="settings-index-row settings-index-profile${options.active === 'profile' ? ' active' : ''}" data-settings-page="profile">
        <span class="settings-index-avatar"><img src="${profile.avatarUrl}" alt="" data-fallback="avatar">${profile.status}</span>
        <span class="settings-index-text"><span class="settings-index-name">${profile.name}</span>
          <span class="settings-index-hint">${t('settings.editProfile')}</span></span>
        <span class="settings-index-chevron material-symbols-outlined" aria-hidden="true">chevron_right</span>
      </button>
    </div>
    ${SETTINGS_INDEX.map((group, index) => {
      const pages = group.pages.filter(page => options.available(page.id));
      return pages.length ? html`<h3 class="settings-index-title" id="settings-index-group-${index}">${t(group.label)}</h3>
        <div class="settings-index-group" role="group" aria-labelledby="settings-index-group-${index}">${
          pages.map(page => renderRow(page, options))}</div>
        ${group.hint ? html`<p class="settings-index-note">${t(group.hint)}</p>` : null}` : null;
    })}
    <div class="settings-index-group settings-index-logout">
      <button type="button" class="settings-index-row" data-settings-logout>
        <span class="settings-index-icon material-symbols-outlined" aria-hidden="true">logout</span>
        <span class="settings-index-text"><span class="settings-index-name">${t('settings.logout')}</span></span>
      </button>
    </div>
  </nav>`;
}

/** What a page is set to now, at the right of its row. */
export function setSettingsPageValue(root: ParentNode, page: SettingsPageId, value: string): void {
  const target = root.querySelector(`.settings-index-row[data-settings-page="${page}"] [data-index-value]`);
  if (target) target.textContent = value;
}

/** Marks the row of the page shown and keeps, of its tab, only that page's sections on a phone screen. */
export function selectSettingsPage(root: ParentNode, page: SettingsPageId): void {
  for (const row of root.querySelectorAll<HTMLElement>('.settings-index-row[data-settings-page]')) {
    row.classList.toggle('active', row.dataset.settingsPage === page);
  }
  const { tab, sections } = settingsPageTarget(page);
  const panel = root.querySelector<HTMLElement>(`#tab-panel-${tab}`);
  if (!panel || !sections) return;
  panel.toggleAttribute('data-settings-subpage', page !== firstPageOf(tab));
  for (const section of panel.querySelectorAll<HTMLElement>('[data-settings-section]')) {
    const shown = sections.includes(section.dataset.settingsSection ?? '');
    // A section locked as a whole is hidden with the frame that carries its badge.
    (section.closest('.desktop-only-block') ?? section).toggleAttribute('data-off-page', !shown);
  }
}