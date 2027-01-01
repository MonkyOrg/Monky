import type { SettingsPageId } from '@monky/client-core';
import { currentPresenceStatus, sessionManager } from '../core/SessionManager';
import { gamePresence } from '../core/GamePresenceController';
import { serverStore } from '../stores/serverStore';
import { applyProfileEverywhere, recordProfileChange } from '../core/profileSync';
import { connectionStore } from '../stores/connectionStore';
import { getLanguage, SUPPORTED_LANGUAGES, t } from '../i18n';
import { getAvatarUrl } from '../utils/avatar';
import { settingsStore } from '../stores/settingsStore';
import { customStatusDotStyle } from '../utils/presenceTag';
import { html, trustedHtml, type SafeHtml } from '../utils/html';
import { openModal, type ModalShell } from '../utils/modalShell';
import { reportError } from '../utils/feedback';
import { AccountTab } from './settings/tabs/AccountTab';
import { VoiceVideoTab } from './settings/tabs/VoiceVideoTab';
import { SoundboardTab } from './settings/tabs/SoundboardTab';
import { StickersTab } from './settings/tabs/StickersTab';
import { KeybindsTab } from './settings/tabs/KeybindsTab';
import { NotificationsTab } from './settings/tabs/NotificationsTab';
import { AccessibilityTab } from './settings/tabs/AccessibilityTab';
import { QualityTab } from './settings/tabs/QualityTab';
import { LocalToolsTab } from './settings/tabs/LocalToolsTab';
import { AutomationTab } from './settings/tabs/AutomationTab';
import { LogsTab } from './settings/tabs/LogsTab';
import { AboutTab } from './settings/tabs/AboutTab';
import { DiscordTab } from './settings/tabs/DiscordTab';
import { SettingsSectionNavigation } from './settings/SettingsSectionNavigation';
import { renderSettingsTabButtons, renderSettingsTabLabel, selectSettingsTab, type SettingsTabEntry } from './settings/settingsLayout';
import {
  firstPageOf, isSettingsPage, renderCompactSettingsIndex, selectSettingsPage, setSettingsPageValue,
  settingsPageLabel, settingsPageTarget, type SettingsPageTab,
} from './settings/compactSettingsIndex';
import { showLogoutDialog } from './LogoutDialog';
import { isDesktopOnly, isShown, lockedPanel, type DesktopFeature } from '../utils/desktopOnly';
import type { PlatformCapabilities } from '../platform/api';

type SettingsTabId = SettingsPageTab;

/** A tab of the app's settings, declared once: its entry in the sidebar, its panel and its life. */
interface SettingsTab extends SettingsTabEntry {
  id: SettingsTabId;
  render(): string;
  /** Binds the rendered panel; a promise settles once content that loads on its own is in place. */
  attach(root: HTMLElement): void | Promise<void>;
  cleanup?(): void;
  /** The tab came on screen, or left it. */
  show?(root: HTMLElement): void;
  hide?(): void;
  /** What it needs of the platform (#858); without it, its panel is shown read-only, naming `feature`. */
  requires?: { capability: keyof PlatformCapabilities; feature: DesktopFeature };
  /** What still works where `requires` is missing: shown and bound below the read-only panel. */
  available?: { render(): string; attach(root: HTMLElement): void; cleanup(): void };
}

export class SettingsModal {
  private shell: ModalShell | null = null;
  private modalEl: HTMLElement | null = null;
  private activeTab: SettingsTabId = 'account';
  /** On a phone screen, the page of the index shown now: a tab, or a part of one. */
  private page: SettingsPageId = 'profile';
  private sectionNavigation: SettingsSectionNavigation | null = null;

  private accountTab = new AccountTab();
  private voiceVideoTab = new VoiceVideoTab();
  private soundboardTab = new SoundboardTab();
  private stickersTab = new StickersTab();
  private keybindsTab = new KeybindsTab();
  private notificationsTab = new NotificationsTab();
  private accessibilityTab = new AccessibilityTab();
  private qualityTab = new QualityTab();
  private localToolsTab = new LocalToolsTab();
  private automationTab = new AutomationTab();
  private logsTab = new LogsTab();
  private discordTab = new DiscordTab();
  private aboutTab = new AboutTab();

  private readonly allTabs: readonly SettingsTab[] = [
    {
      id: 'account', icon: 'person', label: 'settings.tabAccount',
      render: () => this.accountTab.renderHtml(),
      attach: (root) => this.accountTab.attachEvents(root, {
        onSaveNickname: async (name: string) => {
          applyProfileEverywhere({ nickname: name });
          // The new name also reaches this identity's other devices and friends' DMs.
          void recordProfileChange({ nickname: true });
        },
        onAvatarChanged: async (base64: string) => {
          applyProfileEverywhere({ avatar: base64 });
          void recordProfileChange({ avatar: true });
        },
        onReloadModal: () => {
          void this.reload();
        },
        showError: (msg: string) => { reportError(msg); },
        onPresenceChanged: (status) => {
          sessionManager.setPresenceStatus(status);
        },
        onGameActivityChanged: () => {
          void gamePresence.refresh();
        },
        onDevicesCounted: count => setSettingsPageValue(root, 'devices', count === null ? '' : String(count)),
      }),
      cleanup: () => this.accountTab.cleanup(),
    },
    {
      id: 'voice_video', icon: 'mic', label: 'settings.tabVoiceVideo',
      render: () => this.voiceVideoTab.renderHtml(),
      attach: (root) => this.voiceVideoTab.attachEvents(root),
      cleanup: () => this.voiceVideoTab.cleanup(),
      show: (root) => {
        this.voiceVideoTab.startVadMeter(root);
        this.voiceVideoTab.activateCameraPreview();
      },
      hide: () => this.voiceVideoTab.deactivate(),
    },
    {
      id: 'soundboard', icon: 'music_note', label: 'settings.tabSoundboard', requires: { capability: 'mediaFolders', feature: 'mediaLibrary' },
      render: () => this.soundboardTab.renderHtml(),
      attach: (root) => this.soundboardTab.attachEvents(root),
      cleanup: () => this.soundboardTab.cleanup(),
    },
    {
      id: 'stickers', icon: 'mood', label: 'settings.tabStickers', requires: { capability: 'mediaFolders', feature: 'mediaLibrary' },
      render: () => this.stickersTab.renderHtml(),
      attach: (root) => this.stickersTab.attachEvents(root),
    },
    {
      id: 'keybinds', icon: 'keyboard', label: 'settings.tabKeybinds', requires: { capability: 'globalShortcuts', feature: 'globalShortcuts' },
      render: () => this.keybindsTab.renderHtml(),
      attach: (root) => this.keybindsTab.attachEvents(root),
    },
    {
      id: 'notifications', icon: 'notifications', label: 'settings.tabNotifications',
      render: () => this.notificationsTab.renderHtml(),
      attach: (root) => this.notificationsTab.attachEvents(root),
      cleanup: () => this.notificationsTab.cleanup(),
    },
    {
      id: 'accessibility', icon: 'accessibility_new', label: 'settings.tabAccessibility',
      render: () => this.accessibilityTab.renderHtml(),
      attach: (root) => this.accessibilityTab.attachEvents(root),
      cleanup: () => this.accessibilityTab.cleanup(),
    },
    {
      id: 'quality', icon: 'speed', label: 'settings.tabQuality',
      render: () => this.qualityTab.renderHtml(),
      attach: (root) => this.qualityTab.attachEvents(root),
      cleanup: () => this.qualityTab.cleanup(),
      show: () => this.qualityTab.activate(),
      hide: () => this.qualityTab.deactivate(),
    },
    {
      id: 'local_tools', icon: 'build', label: 'settings.tabLocalTools', requires: { capability: 'localExecution', feature: 'localTools' },
      render: () => this.localToolsTab.renderHtml(),
      attach: (root) => this.localToolsTab.attachEvents(root),
      cleanup: () => this.localToolsTab.cleanup(),
      available: {
        render: () => LocalToolsTab.botStorageHtml(),
        attach: (root) => this.localToolsTab.attachBotStorage(root),
        cleanup: () => this.localToolsTab.cleanup(),
      },
    },
    {
      id: 'automation', icon: 'smart_toy', label: 'automation.title', requires: { capability: 'automation', feature: 'automation' },
      render: () => this.automationTab.renderHtml(),
      attach: root => this.automationTab.attachEvents(root),
      cleanup: () => this.automationTab.cleanup(),
    },
    {
      id: 'discord', icon: 'sports_esports', label: 'settings.tabDiscord', requires: { capability: 'discordWeb', feature: 'discordWeb' },
      render: () => this.discordTab.renderHtml(),
      attach: (root) => this.discordTab.attachEvents(root),
      cleanup: () => this.discordTab.cleanup(),
    },
    {
      id: 'logs', icon: 'description', label: 'settings.tabLogs',
      render: () => this.logsTab.renderHtml(),
      attach: (root) => this.logsTab.attachEvents(root),
      cleanup: () => this.logsTab.cleanup(),
    },
    {
      id: 'about', icon: 'info', label: 'settings.tabAbout', separated: true,
      render: () => this.aboutTab.renderHtml(),
      attach: (root) => this.aboutTab.attachEvents(root),
      cleanup: () => this.aboutTab.cleanup(),
    },
  ];

  /**
   * Every tab the desktop has, in its place (#858): one this platform cannot use
   * stays selectable and shows its content read-only, offering the desktop app.
   */
  private get tabs(): readonly SettingsTab[] {
    return this.allTabs.filter(entry => !entry.requires || isShown(entry.requires.capability))
      .map(entry => entry.requires && isDesktopOnly(entry.requires.capability) ? this.locked(entry, entry.requires) : entry);
  }

  /**
   * The tab as a read-only panel: its own content under the notice, never bound, so nothing it reads is asked of
   * the platform. Only what it marks as `available` here is shown below and bound.
   */
  private locked(entry: SettingsTab, requires: NonNullable<SettingsTab['requires']>): SettingsTab {
    const available = entry.available;
    return {
      id: entry.id, icon: entry.icon, label: entry.label, separated: entry.separated, desktopOnly: true,
      render: () => lockedPanel(requires.capability, requires.feature, entry.render()) + (available?.render() ?? ''),
      attach: (root) => available?.attach(root),
      cleanup: available ? () => available.cleanup() : undefined,
    };
  }

  public async open(
    tab?: 'voice_video' | 'local_tools' | 'about',
    section?: 'camera' | 'noise-suppression' | 'local-tools-storage' | 'local-tools-tools' | 'local-tools-permissions' | 'local-tools-tasks',
  ): Promise<void> {
    if (tab) this.page = firstPageOf(tab);
    await this.show(!!tab, section);
  }

  /** Opens again as it was, for changes that redraw everything: the language, a restored identity. */
  private async reload(): Promise<void> {
    await this.show(this.sectionNavigation?.compactDetail ?? false);
  }

  private async show(detail: boolean, section?: string): Promise<void> {
    this.close();
    if (!this.tabs.some(entry => entry.id === settingsPageTarget(this.page).tab)) this.page = 'profile';
    this.activeTab = settingsPageTarget(this.page).tab;
    const active = this.tab(this.activeTab);

    const shell = openModal({
      backdropClass: 'modal-backdrop--settings',
      card: html`
      <div class="modal-card settings-modal-card" aria-labelledby="settings-current-tab-title">
        <div class="settings-sidebar">
          ${this.renderCompactIndex()}
          ${renderSettingsTabButtons(this.tabs, this.activeTab)}
          <button type="button" id="settings-logout-btn" class="settings-logout-btn">
            <span class="material-symbols-outlined md-18" aria-hidden="true">logout</span>
            <span>${t('settings.logout')}</span>
          </button>
        </div>

        <div class="settings-main-container">
          <div class="settings-content-header">
            <div id="settings-current-tab-title" class="settings-tab-title">${renderSettingsTabLabel(active)}</div>
            <button type="button" id="modal-close" class="settings-back-btn" data-modal-close title="${t('common.back')} (ESC)" aria-label="${t('common.close')}">
              <span class="material-symbols-outlined md-18" aria-hidden="true">close</span>
              <span class="esc-hint" aria-hidden="true">ESC</span>
            </button>
          </div>

          <div class="settings-content-body">
            ${this.tabs.map(entry => html`<div class="settings-tab-panel" id="tab-panel-${entry.id}" data-desktop-only-notice-area ${entry.id === this.activeTab ? null : html`hidden`}>
              ${trustedHtml(entry.render())}
            </div>`)}
          </div>

          <div class="modal-footer" style="padding: 12px 24px; border-top: 1px solid var(--border-color); margin: 0; background: var(--bg-secondary);">
            <button type="button" id="btn-settings-close" class="btn btn-primary" data-modal-close>${t('common.done')}</button>
          </div>
        </div>
      </div>
    `,
      initialFocus: `.settings-tab-btn[data-tab="${this.activeTab}"]`,
      canClose: reason => reason !== 'escape' || !this.sectionNavigation?.goBack(),
      onClose: () => { if (this.shell === shell) this.teardown(); },
    });
    this.shell = shell;
    this.modalEl = shell.element;

    const localToolsReady = this.attachEvents(shell.element);
    this.sectionNavigation = new SettingsSectionNavigation(shell.element, {
      initialDetail: detail,
      onPageVisibilityChanged: visible => {
        const current = this.tab(this.activeTab);
        if (visible) current.show?.(shell.element);
        else current.hide?.();
        this.syncTitle(shell.element);
      },
    });
    selectSettingsPage(shell.element, this.page);
    this.syncTitle(shell.element);
    this.sectionNavigation.setTab(this.activeTab);
    if (section && this.activeTab !== 'local_tools') this.sectionNavigation.revealSection(section);
    if (this.sectionNavigation.pageVisible) {
      if (this.activeTab === 'voice_video') this.voiceVideoTab.activateCameraPreview();
      else active.show?.(shell.element);
    }
    const modal = shell.element;
    await Promise.all([
      this.voiceVideoTab.refreshDevices(modal).then(() => {
        if (this.modalEl === modal && this.activeTab === 'voice_video' && this.sectionNavigation?.pageVisible) this.voiceVideoTab.startVadMeter(modal);
      }),
      this.aboutTab.loadAppVersion(modal).then(version => {
        if (version) setSettingsPageValue(modal, 'about', `v${version}`);
      }),
      localToolsReady.then(() => {
        if (section && this.modalEl === modal && this.activeTab === 'local_tools') this.sectionNavigation?.revealSection(section);
      }),
    ]);
  }

  private tab(id: SettingsTabId): SettingsTab {
    return this.tabs.find(entry => entry.id === id) ?? this.tabs[0];
  }

  /** Binds every tab; resolves when the local tools finished loading. */
  private attachEvents(root: HTMLElement): Promise<void> {
    const signal = this.shell?.signal;
    root.querySelectorAll<HTMLButtonElement>('.settings-tab-btn[data-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        const target = this.tabs.find(entry => entry.id === button.dataset.tab);
        if (target && target.id !== this.activeTab) this.openPage(firstPageOf(target.id));
      }, { signal });
    });
    root.querySelectorAll('#settings-logout-btn, [data-settings-logout]').forEach(button => {
      button.addEventListener('click', () => { void showLogoutDialog(); }, { signal });
    });
    setSettingsPageValue(root, 'language', SUPPORTED_LANGUAGES.find(({ code }) => code === getLanguage())?.label ?? '');
    root.querySelectorAll<HTMLButtonElement>('.settings-index-row[data-settings-page]').forEach((row) => {
      row.addEventListener('click', () => {
        const page = row.dataset.settingsPage;
        if (isSettingsPage(page) && row.getAttribute('aria-disabled') !== 'true') this.openPage(page);
      }, { signal });
    });
    let ready: Promise<void> = Promise.resolve();
    for (const entry of this.tabs) {
      const attached = entry.attach(root);
      if (entry.id === 'local_tools' && attached) ready = attached;
    }
    return ready;
  }

  /** The grouped index of a phone screen; the sidebar's buttons take its place on wider ones. */
  private renderCompactIndex(): SafeHtml {
    const presence = currentPresenceStatus();
    const customStatus = presence === 'custom' ? settingsStore.customStatus : null;
    const entryOf = (page: SettingsPageId) => this.tabs.find(entry => entry.id === settingsPageTarget(page).tab);
    return renderCompactSettingsIndex({
      profile: {
        name: connectionStore.savedNickname || serverStore.currentUser?.nickname || '',
        avatarUrl: getAvatarUrl(connectionStore.savedAvatarBase64 || serverStore.currentUser?.avatarUrl),
        status: html`<span class="status-indicator ${presence}"${
          customStatus ? html` style="${customStatusDotStyle(customStatus)}"` : null} aria-hidden="true"></span>`,
      },
      active: this.page,
      available: page => entryOf(page) !== undefined,
      desktopOnly: page => entryOf(page)?.desktopOnly === true,
      blocked: page => page === 'devices' && (!connectionStore.hasIdentity || connectionStore.guest)
        ? t('settings.devicesNeedIdentity') : null,
    });
  }

  private openPage(page: SettingsPageId): void {
    const root = this.modalEl;
    if (!root) return;
    const { tab } = settingsPageTarget(page);
    const samePage = this.page === page;
    this.page = page;
    selectSettingsPage(root, page);
    if (tab !== this.activeTab) this.switchTab(root, tab);
    // Another page of the same tab: the navigation only announces a row that was already the chosen one.
    else if (!samePage && this.sectionNavigation?.pageVisible) this.tab(tab).show?.(root);
    this.syncTitle(root);
  }

  /** A phone page is named after its row in the index; beside the sidebar, the title is the tab's. */
  private syncTitle(root: HTMLElement): void {
    const title = root.querySelector('#settings-current-tab-title');
    if (!title) return;
    if (this.sectionNavigation?.paged) title.textContent = settingsPageLabel(this.page);
    else title.innerHTML = renderSettingsTabLabel(this.tab(this.activeTab)).toString();
  }

  private switchTab(root: HTMLElement, id: SettingsTabId): void {
    const previous = this.tab(this.activeTab);
    const next = this.tab(id);
    this.activeTab = id;
    selectSettingsTab(root, id);
    root.querySelectorAll<HTMLElement>('.settings-tab-panel').forEach((panel) => {
      panel.hidden = panel.id !== `tab-panel-${id}`;
    });
    this.sectionNavigation?.setTab(id);
    previous.hide?.();
    if (this.sectionNavigation?.pageVisible) next.show?.(root);
  }

  public close(): void {
    if (this.shell) this.shell.close('api');
    else this.teardown();
  }

  private teardown(): void {
    this.sectionNavigation?.destroy();
    this.sectionNavigation = null;
    for (const entry of this.tabs) entry.cleanup?.();
    this.shell = null;
    this.modalEl = null;
  }
}

export const settingsModal = new SettingsModal();
