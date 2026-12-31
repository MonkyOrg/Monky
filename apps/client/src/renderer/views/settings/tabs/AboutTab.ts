import { BUG_REPORT_URL, type PreviousVersion, type PreviousVersionsResult } from '@monky/shared';
import { settingsStore } from '../../../stores/settingsStore';
import { updateService } from '../../../core/UpdateService';
import { changelogModal } from '../../ChangelogModal';
import { getLanguage, t, type TranslationKey } from '../../../i18n';
import { escapeHtml } from '../../../utils/html';
import { renderSwitch } from '../../../utils/formControls';
import { setSurfaceVisible } from '../../../utils/surfaceVisibility';
import { SELECT_REACHED_END } from '../../../core/SelectEnhancer';
import { bindVersionCopyButton, renderVersionCopyButton, setVersionCopyButton } from '../../VersionCopyButton';
import { showErrorToast } from '../../CopyToast';
import { openExternalUrl, reportError } from '../../../utils/feedback';
import { isDesktopOnly, lockedAttributes, lockedBadge } from '../../../utils/desktopOnly';
import licenseText from '../../../../../../../LICENSE?raw';
import '../updates.css';

const SOURCE_URL = 'https://github.com/MonkyOrg/Monky';
const IDEAS_URL = 'https://github.com/MonkyOrg/Monky/discussions/categories/ideas';
const NEW_IDEA_URL = 'https://github.com/MonkyOrg/Monky/discussions/new?category=ideas';
const DONATE_URL = 'https://buymeacoffee.com/monkyorg';

/** Why a previous version is listed disabled. */
const UNAVAILABLE_REASONS = {
  installer: 'settings.previousVersionNoInstaller',
  protocol: 'settings.previousVersionTooOld',
  'hosted-data': 'settings.previousVersionHostedData',
} as const satisfies Record<NonNullable<PreviousVersion['unavailable']>, TranslationKey>;

export class AboutTab {
  private unbindVersionCopy: (() => void) | null = null;
  private unbindSourceLink: (() => void) | null = null;
  private unbindUpdateCheck: (() => void) | null = null;
  private unbindPreviousVersion: (() => void) | null = null;

  public renderHtml(): string {
    // What a browser tab cannot do is shown locked (#858): updates, auto start, tray, hosting.
    // The changelog works everywhere: the web build carries its release notes.
    const autoStartLocked = isDesktopOnly('autoStart');
    return `
      <!-- Updates -->
      <div class="form-group" style="margin-bottom: 16px;">
        <label data-settings-section="updates" data-settings-label="${escapeHtml(t('settings.updatesSection'))}" style="display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">system_update</span>
          ${t('settings.updatesSection')}
        </label>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px;">
          <div style="flex: 1;">
            <div style="font-size: 12px; color: var(--text-secondary);">
              ${t('settings.currentVersion')} ${renderVersionCopyButton('settings-app-version')}
            </div>
            <div id="settings-update-status" style="font-size: var(--font-option-hint); color: var(--text-muted); margin-top: 2px;"></div>
          </div>
          <button id="btn-check-updates" class="btn btn-secondary" style="font-size: 12px; padding: 6px 12px;"${lockedAttributes('autoUpdate', 'appUpdates')}>
            <span class="material-symbols-outlined md-16" style="margin-right: 4px;" aria-hidden="true">refresh</span>
            ${t('settings.checkUpdates')}${lockedBadge('autoUpdate')}
          </button>
        </div>
        <div style="margin-top: 8px;">
          <button id="btn-view-changelog" class="btn btn-secondary" style="font-size: 12px; padding: 6px 12px;">
            <span class="material-symbols-outlined md-16" style="margin-right: 4px; color: var(--accent-primary);" aria-hidden="true">new_releases</span>
            ${t('settings.viewChangelog')}
          </button>
        </div>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--border-color);"${lockedAttributes('autoUpdate', 'appUpdates')}>
          <div>
            <label style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px; cursor: pointer; font-weight: 600;" for="checkbox-update-beta">
              <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">science</span>
              ${t('settings.betaChannel')}${lockedBadge('autoUpdate')}
            </label>
            <div style="font-size: var(--font-option-hint); color: var(--text-muted);">
              ${t('settings.betaChannelDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-update-beta', label: t('settings.betaChannel'), checked: settingsStore.updateBetaChannel })}
        </div>
        <div${lockedAttributes('autoUpdate', 'appUpdates')}>
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--border-color);">
            <div>
              <div class="form-group-label" style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px; font-weight: 600;">
                <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">history</span>
                ${t('settings.previousVersion')}${lockedBadge('autoUpdate')}
              </div>
              <div style="font-size: var(--font-option-hint); color: var(--text-muted);">
                ${t('settings.previousVersionDesc')}
              </div>
            </div>
            <button type="button" id="btn-previous-version" class="btn btn-secondary" style="font-size: 12px; padding: 6px 12px; flex-shrink: 0;" aria-expanded="false" aria-controls="previous-version-panel">
              <span class="material-symbols-outlined md-16" style="margin-right: 4px;" aria-hidden="true">settings_backup_restore</span>
              ${t('settings.previousVersionChoose')}
            </button>
          </div>
          <div id="previous-version-panel" class="previous-version-panel" hidden>
            <div class="form-group">
              <label for="select-previous-version">${t('settings.previousVersionLabel')}</label>
              <div id="previous-version-field" class="previous-version-field" aria-busy="true">
                <select id="select-previous-version" disabled>
                  <option value="">${escapeHtml(t('settings.previousVersionLoading'))}</option>
                </select>
                <span id="previous-version-loading" class="skeleton previous-version-skeleton" role="status" aria-label="${escapeHtml(t('settings.previousVersionLoading'))}"></span>
              </div>
              <p class="previous-version-hint">${t('settings.previousVersionHint')}</p>
            </div>
            <div class="previous-version-actions">
              <button type="button" id="btn-previous-version-cancel" class="btn btn-secondary">${t('common.cancel')}</button>
              <button type="button" id="btn-previous-version-install" class="btn btn-primary" disabled>
                <span class="material-symbols-outlined md-16" aria-hidden="true">download</span>${t('settings.previousVersionInstall')}
              </button>
            </div>
          </div>
        </div>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--border-color);"${lockedAttributes('autoStart', 'autoStart')}>
          <div>
            <label data-settings-section="auto-start" data-settings-label="${escapeHtml(t('settings.autoStart'))}" style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px; cursor: pointer; font-weight: 600;" for="checkbox-auto-start">
              <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">power_settings_new</span>
              ${t('settings.autoStart')}${lockedBadge('autoStart')}
            </label>
            <div style="font-size: var(--font-option-hint); color: var(--text-muted);">
              ${t('settings.autoStartDesc')}
            </div>
          </div>
          <span id="auto-start-loading" class="skeleton loading-skeleton-switch" role="status" aria-label="${escapeHtml(t('common.loading'))}" ${autoStartLocked ? 'hidden' : ''}></span>
          ${renderSwitch({ id: 'checkbox-auto-start', label: t('settings.autoStart'), checked: false, disabled: !autoStartLocked, wrapperId: 'auto-start-control', hidden: !autoStartLocked })}
        </div>
        <p id="auto-start-load-error" class="audio-device-status" role="status" hidden></p>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--border-color);"${lockedAttributes('tray', 'tray')}>
          <div>
            <label style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px; cursor: pointer; font-weight: 600;" for="checkbox-minimize-to-tray">
              <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">dock_to_bottom</span>
              ${t('settings.minimizeToTray')}${lockedBadge('tray')}
            </label>
            <div style="font-size: var(--font-option-hint); color: var(--text-muted);">
              ${t('settings.minimizeToTrayDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-minimize-to-tray', label: t('settings.minimizeToTray'), checked: settingsStore.minimizeToTrayOnClose })}
        </div>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--border-color);"${lockedAttributes('hostServer', 'hostServer')}>
          <div>
            <label style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px; cursor: pointer; font-weight: 600;" for="checkbox-ask-shutdown">
              <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">dns</span>
              ${t('settings.askShutdownOnLastLeave')}${lockedBadge('hostServer')}
            </label>
            <div style="font-size: var(--font-option-hint); color: var(--text-muted);">
              ${t('settings.askShutdownOnLastLeaveDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-ask-shutdown', label: t('settings.askShutdownOnLastLeave'), checked: settingsStore.askShutdownOnLastLeave })}
        </div>
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--border-color);"${lockedAttributes('hostServer', 'hostServer')}>
          <div>
            <label style="display: flex; align-items: center; gap: 6px; margin-bottom: 2px; cursor: pointer; font-weight: 600;" for="checkbox-warn-hosted-reach">
              <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">vpn_lock</span>
              ${t('settings.warnHostedServerReach')}${lockedBadge('hostServer')}
            </label>
            <div style="font-size: var(--font-option-hint); color: var(--text-muted);">
              ${t('settings.warnHostedServerReachDesc')}
            </div>
          </div>
          ${renderSwitch({ id: 'checkbox-warn-hosted-reach', label: t('settings.warnHostedServerReach'), checked: settingsStore.warnHostedServerReach })}
        </div>
      </div>

      <div data-settings-section="license" data-settings-label="${escapeHtml(t('settings.licenseSection'))}" class="form-group" style="border-top: 1px solid var(--border-color); padding-top: 14px;">
        <label>${t('settings.licenseSection')}</label>
        <p style="font-size: 12px; color: var(--text-secondary);">Copyright (c) 2026 Monky Contributors</p>
        <p style="font-size: 12px; color: var(--text-secondary);">${t('settings.licenseDescription')}</p>
        <details>
          <summary style="cursor: pointer; font-size: 12px; color: var(--text-secondary);">GNU GPL-3.0-or-later</summary>
          <pre tabindex="0" aria-label="${escapeHtml(t('settings.licenseSection'))}" style="max-height: 220px; overflow: auto; white-space: pre-wrap; font-size: 11px;">${escapeHtml(licenseText)}</pre>
        </details>
        <button id="btn-source-code" class="btn btn-secondary" style="font-size: 12px; margin-top: 8px;">${t('settings.sourceCode')}</button>
      </div>

      <!-- Community -->
      <div data-settings-section="community" data-settings-label="${escapeHtml(t('settings.communitySection'))}" class="form-group" style="border-top: 1px solid var(--border-color); padding-top: 14px;">
        <label style="display: flex; align-items: center; gap: 6px;">
          <span class="material-symbols-outlined md-16" style="color: var(--accent-primary);" aria-hidden="true">forum</span>
          ${t('settings.communitySection')}
        </label>
        <small style="display: block; margin-bottom: 8px; color: var(--text-muted); font-size: var(--font-option-hint);">
          ${t('settings.communityDesc')}
        </small>
        <div style="display: flex; gap: 8px; flex-wrap: wrap;">
          <button id="btn-support-project" class="btn btn-secondary" style="font-size: 12px; padding: 6px 12px; color: var(--warning); border-color: color-mix(in srgb, var(--warning) 40%, transparent); background: color-mix(in srgb, var(--warning) 8%, transparent);">
            <span class="material-symbols-outlined md-16" style="margin-right: 4px; color: var(--warning);" aria-hidden="true">coffee</span>
            ${t('settings.supportProject')}
          </button>
          <button id="btn-suggest-idea" class="btn btn-secondary" style="font-size: 12px; padding: 6px 12px;">
            <span class="material-symbols-outlined md-16" style="margin-right: 4px;" aria-hidden="true">lightbulb</span>
            ${t('settings.suggestIdea')}
          </button>
          <button id="btn-vote-ideas" class="btn btn-secondary" style="font-size: 12px; padding: 6px 12px;">
            <span class="material-symbols-outlined md-16" style="margin-right: 4px;" aria-hidden="true">how_to_vote</span>
            ${t('settings.voteIdeas')}
          </button>
          <button id="btn-report-bug" class="btn btn-secondary" style="font-size: 12px; padding: 6px 12px;">
            <span class="material-symbols-outlined md-16" style="margin-right: 4px;" aria-hidden="true">bug_report</span>
            ${t('settings.reportBug')}
          </button>
        </div>
      </div>
    `;
  }

  public async loadAppVersion(container: HTMLElement): Promise<void> {
    const verEl = container.querySelector<HTMLButtonElement>('#settings-app-version');
    if (!verEl) return;
    try {
      if (!window.api?.getAppVersion) throw new Error('App version bridge unavailable');
      const version = await window.api.getAppVersion();
      if (!version.trim()) throw new Error('Empty app version');
      if (container.isConnected) setVersionCopyButton(verEl, `v${version}`);
    } catch (error) {
      console.warn('[AboutTab] Could not load app version', error);
      if (!container.isConnected) return;
      verEl.classList.remove('skeleton', 'loading-skeleton-value');
      verEl.setAttribute('aria-busy', 'false');
      verEl.disabled = true;
      verEl.textContent = t('versionCopy.unavailable');
      verEl.title = t('versionCopy.loadFailed');
      verEl.setAttribute('aria-label', verEl.title);
    }
  }

  public attachEvents(container: HTMLElement): void {
    this.cleanup();
    const versionButton = container.querySelector<HTMLButtonElement>('#settings-app-version');
    if (versionButton) this.unbindVersionCopy = bindVersionCopyButton(versionButton);
    const btnCheckUpdates = container.querySelector<HTMLButtonElement>('#btn-check-updates');
    const btnViewChangelog = container.querySelector<HTMLButtonElement>('#btn-view-changelog');
    const updateStatus = container.querySelector<HTMLElement>('#settings-update-status');
    const checkboxBeta = container.querySelector<HTMLInputElement>('#checkbox-update-beta');
    const checkboxAutoStart = container.querySelector<HTMLInputElement>('#checkbox-auto-start');
    const checkboxMinimizeToTray = container.querySelector<HTMLInputElement>('#checkbox-minimize-to-tray');
    const checkboxAskShutdown = container.querySelector<HTMLInputElement>('#checkbox-ask-shutdown');
    const checkboxWarnHostedReach = container.querySelector<HTMLInputElement>('#checkbox-warn-hosted-reach');
    const btnSupport = container.querySelector<HTMLButtonElement>('#btn-support-project');
    const btnSuggest = container.querySelector<HTMLButtonElement>('#btn-suggest-idea');
    const btnVote = container.querySelector<HTMLButtonElement>('#btn-vote-ideas');
    const btnReport = container.querySelector<HTMLButtonElement>('#btn-report-bug');
    const sourceButton = container.querySelector<HTMLButtonElement>('#btn-source-code');
    if (sourceButton) {
      const openSource = () => { void openExternalUrl(SOURCE_URL, t('settings.sourceCodeOpenFailed')); };
      sourceButton.addEventListener('click', openSource);
      this.unbindSourceLink = () => sourceButton.removeEventListener('click', openSource);
    }

    let checking = false;
    let attached = true;
    const checkUpdates = async (): Promise<void> => {
      if (checking) { await updateService.cancelCheck(); return; }
      checking = true;
      if (btnCheckUpdates) btnCheckUpdates.textContent = t('common.cancel');
      if (updateStatus) updateStatus.textContent = t('settings.checking');
      const res = await updateService.checkManually();
      checking = false;
      if (!attached || !container.isConnected) return;
      if (btnCheckUpdates) btnCheckUpdates.textContent = t('settings.checkUpdates');
      if (updateStatus) {
        if (res.status === 'error' || res.status === 'cancelled') {
          updateStatus.textContent = '';
        } else if (res.status === 'available' && res.version) {
          updateStatus.textContent = t('settings.updateAvailable', { version: res.version });
        } else {
          updateStatus.textContent = t('settings.upToDate');
        }
      }
    };
    btnCheckUpdates?.addEventListener('click', checkUpdates);
    this.unbindUpdateCheck = () => {
      attached = false;
      btnCheckUpdates?.removeEventListener('click', checkUpdates);
      if (checking) void updateService.cancelCheck();
    };

    btnViewChangelog?.addEventListener('click', () => {
      void changelogModal.open({ celebrate: false });
    });

    this.attachPreviousVersion(container);

    checkboxBeta?.addEventListener('change', async () => {
      const allowBeta = checkboxBeta.checked;
      settingsStore.updateBetaChannel = allowBeta;
      settingsStore.save();
      if (window.api?.setUpdateChannel) {
        const result = await window.api.setUpdateChannel(allowBeta);
        if (!result.ok) {
          checkboxBeta.checked = !allowBeta;
          settingsStore.updateBetaChannel = !allowBeta;
          settingsStore.save();
          showErrorToast(result.error || t('update.busy'));
        }
      }
    });

    if (checkboxAutoStart && !isDesktopOnly('autoStart')) {
      const loading = container.querySelector<HTMLElement>('#auto-start-loading');
      const control = container.querySelector<HTMLElement>('#auto-start-control');
      const failure = container.querySelector<HTMLElement>('#auto-start-load-error');
      const loadAutoStart = async (): Promise<void> => {
        try {
          if (!window.api?.getAutoStart) throw new Error('Auto-start preference bridge unavailable');
          const enabled = await window.api.getAutoStart();
          if (!container.isConnected) return;
          checkboxAutoStart.checked = enabled;
          checkboxAutoStart.disabled = false;
        } catch (error: unknown) {
          if (!container.isConnected) return;
          console.warn('[AboutTab] Could not load the auto-start preference', error);
          if (failure) { failure.textContent = t('settings.autoStartLoadFailed'); failure.hidden = false; }
        } finally {
          if (container.isConnected) {
            if (loading) loading.hidden = true;
            if (control) control.hidden = false;
          }
        }
      };
      void loadAutoStart();

      checkboxAutoStart.addEventListener('change', () => {
        window.api?.setAutoStart?.(checkboxAutoStart.checked);
      });
    }

    checkboxMinimizeToTray?.addEventListener('change', () => {
      const enabled = checkboxMinimizeToTray.checked;
      settingsStore.minimizeToTrayOnClose = enabled;
      settingsStore.save();
      if (window.api?.setMinimizeToTray) {
        window.api.setMinimizeToTray(enabled).catch(() => {});
      }
    });

    checkboxAskShutdown?.addEventListener('change', () => {
      settingsStore.askShutdownOnLastLeave = checkboxAskShutdown.checked;
      settingsStore.save();
    });

    checkboxWarnHostedReach?.addEventListener('change', () => {
      settingsStore.warnHostedServerReach = checkboxWarnHostedReach.checked;
      settingsStore.save();
    });

    const openLink = (url: string) => { void openExternalUrl(url, t('settings.linkOpenFailed', { url })); };

    btnSupport?.addEventListener('click', () => openLink(DONATE_URL));
    btnSuggest?.addEventListener('click', () => openLink(NEW_IDEA_URL));
    btnVote?.addEventListener('click', () => openLink(IDEAS_URL));
    btnReport?.addEventListener('click', () => openLink(BUG_REPORT_URL));
  }

  /**
   * "Install a previous version": the panel loads the first page of versions
   * older than this one when it first opens and the next ones as its list is
   * scrolled to the end, those this computer cannot install disabled with the
   * reason; the update service takes the chosen one.
   */
  private attachPreviousVersion(container: HTMLElement): void {
    const trigger = container.querySelector<HTMLButtonElement>('#btn-previous-version');
    const panel = container.querySelector<HTMLElement>('#previous-version-panel');
    const field = container.querySelector<HTMLElement>('#previous-version-field');
    const skeleton = container.querySelector<HTMLElement>('#previous-version-loading');
    const select = container.querySelector<HTMLSelectElement>('#select-previous-version');
    const install = container.querySelector<HTMLButtonElement>('#btn-previous-version-install');
    const cancel = container.querySelector<HTMLButtonElement>('#btn-previous-version-cancel');
    if (!trigger || !panel || !field || !skeleton || !select || !install || !cancel || isDesktopOnly('autoUpdate')) return;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let loaded = false;
    let loading = false;
    let newest: PreviousVersionsResult['newest'] = undefined;
    /** The page to read when the list reaches its end; null once there is none. */
    let nextPage: number | null = null;
    /** A failed page is tried again on a later scroll, not on every scroll event. */
    let retryAt = 0;
    const date = new Intl.DateTimeFormat(getLanguage(), { dateStyle: 'medium' });

    const chosen = (): HTMLOptionElement | null => select.selectedOptions[0] ?? null;
    const syncInstall = (): void => {
      const option = chosen();
      install.disabled = select.disabled || !option?.value || option.disabled;
    };
    const optionFor = ({ value, label, disabled }: { value: string; label: string; disabled?: boolean }): HTMLOptionElement => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.disabled = disabled === true;
      return option;
    };
    const versionOptions = (versions: readonly PreviousVersion[]): HTMLOptionElement[] =>
      versions.map(({ version, publishedAt, unavailable }) => optionFor({
        value: version,
        label: [
          publishedAt ? `v${version} · ${date.format(new Date(publishedAt))}` : `v${version}`,
          unavailable ? t(UNAVAILABLE_REASONS[unavailable]) : null,
        ].filter(Boolean).join(' — '),
        disabled: unavailable !== undefined,
      }));
    /** The first version that can be installed is the suggestion; the others stay visible to read why not. */
    const suggest = (): void => {
      if (chosen()?.value && !chosen()?.disabled) return;
      const suggested = [...select.options].find((option) => option.value && !option.disabled);
      if (suggested) suggested.selected = true;
    };
    const setBusy = (busy: boolean): void => {
      // The shimmer covers the field's own box while it loads, so nothing moves when the versions arrive.
      field.setAttribute('aria-busy', String(busy));
      skeleton.hidden = !busy;
      select.disabled = busy || ![...select.options].some((option) => option.value);
      syncInstall();
    };
    /** Pages from `from` on until one holds a previous version: a page of newer releases holds none. */
    const fetchVersions = async (from: number): Promise<{ result: PreviousVersionsResult; page: number }> => {
      for (let page = from; ; page++) {
        let result: PreviousVersionsResult;
        try {
          result = await updateService.listPreviousVersions(page);
        } catch (error) {
          result = { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
        if (page === 1 && result.ok) newest = result.newest;
        if (!result.ok || result.versions?.length || !result.hasMore || signal.aborted) return { result, page };
      }
    };
    const setOpen = (open: boolean): void => {
      trigger.setAttribute('aria-expanded', String(open));
      setSurfaceVisible(panel, open);
      if (open) void load();
    };
    const load = async (): Promise<void> => {
      if (loading || loaded) return;
      loading = true;
      select.replaceChildren(optionFor({ value: '', label: t('settings.previousVersionLoading') }));
      setBusy(true);
      const { result, page } = await fetchVersions(1);
      loading = false;
      if (signal.aborted) return;
      if (!result.ok || !result.versions) {
        reportError(t('settings.previousVersionsLoadFailed'), { log: 'UPDATE', error: result.error });
        setOpen(false);
        return;
      }
      loaded = true;
      nextPage = result.hasMore ? page + 1 : null;
      select.replaceChildren(...(result.versions.length ? versionOptions(result.versions)
        : [optionFor({ value: '', label: t('settings.previousVersionNone') })]));
      suggest();
      setBusy(false);
    };
    const loadMore = async (): Promise<void> => {
      const from = nextPage;
      if (from === null || Date.now() < retryAt) return;
      nextPage = null;
      const placeholder = optionFor({ value: '', label: t('settings.previousVersionLoadingMore'), disabled: true });
      placeholder.dataset.loading = '3';
      select.append(placeholder);
      const { result, page } = await fetchVersions(from);
      placeholder.remove();
      if (signal.aborted) return;
      if (!result.ok || !result.versions) {
        nextPage = page;
        retryAt = Date.now() + 5_000;
        reportError(t('settings.previousVersionsLoadFailed'), { log: 'UPDATE', error: result.error });
        return;
      }
      nextPage = result.hasMore ? page + 1 : null;
      select.append(...versionOptions(result.versions));
      suggest();
      syncInstall();
    };

    trigger.addEventListener('click', () => setOpen(panel.hidden || panel.hasAttribute('data-ui-closing')), { signal });
    select.addEventListener('change', syncInstall, { signal });
    select.addEventListener(SELECT_REACHED_END, () => { void loadMore(); }, { signal });
    cancel.addEventListener('click', () => {
      setOpen(false);
      trigger.focus({ preventScroll: true });
    }, { signal });
    install.addEventListener('click', () => {
      const option = chosen();
      if (!loaded || !option?.value || option.disabled) return;
      void updateService.installPreviousVersion(option.value, newest, select);
    }, { signal });
    this.unbindPreviousVersion = () => lifetime.abort();
  }

  public cleanup(): void {
    this.unbindUpdateCheck?.();
    this.unbindUpdateCheck = null;
    this.unbindPreviousVersion?.();
    this.unbindPreviousVersion = null;
    this.unbindSourceLink?.();
    this.unbindSourceLink = null;
    this.unbindVersionCopy?.();
    this.unbindVersionCopy = null;
  }
}
