import { MessageType, Permission } from '@monky/shared';
import type { CommunityFeed } from '../../core/CommunityFeed';
import type { ServerSettingsContext } from './ServerSettingsContext';
import { t } from '../../i18n';
import { escapeHtml, html } from '../../utils/html';
import { resolveAvatarUrl } from '../../utils/avatar';
import { openPictureViewer } from '../avatarViewer';
import { pickAndCropImage } from '../ImageCropModal';
import '../../styles/community.css';

export class ServerCommunitySettings {
  constructor(private readonly feed: CommunityFeed) {}

  renderEventsHtml(): string {
    const snapshot = this.feed.snapshot;
    return `<fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_SERVER}">
      <section data-settings-section="server-events" data-settings-label="${escapeHtml(t('community.events'))}"
        style="display: flex; align-items: center; justify-content: space-between; gap: 12px; background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px; margin-bottom: 16px;">
        <div style="min-width: 0;">
          <label for="community-events-enabled" style="display: block; font-size: 13px; font-weight: 600; color: var(--text-primary); margin-bottom: 2px;">${t('community.enabled')}</label>
          <p style="font-size: 11px; color: var(--text-muted); margin: 0;">${t('community.enabledHint')}</p>
        </div>
        <label class="toggle-switch"><input id="community-events-enabled" type="checkbox" role="switch"
          ${snapshot?.settings.eventsEnabled ? 'checked' : ''} ${!snapshot || !this.feed.server.hasPermission(Permission.MANAGE_SERVER) ? 'disabled' : ''}>
          <span class="toggle-slider"></span></label>
      </section>
    </fieldset>`;
  }

  /** The actions sit over the banner: always there without one, on hover or focus once it has something to show. */
  renderBannerHtml(): string {
    return html`<div class="form-group" data-settings-section="server-banner" data-settings-label="${t('community.banner')}" style="margin: 16px 0 0;">
        <label for="community-choose-banner">${t('community.banner')}</label>
        <div class="server-banner-frame">
          <img id="community-server-banner" class="community-cover" alt="${t('community.banner')}" hidden>
          <div class="server-banner-empty">
            <span class="material-symbols-outlined md-28" aria-hidden="true">panorama</span>
            <span>${t('community.bannerEmpty')}</span>
          </div>
          <div class="server-banner-actions">
            <button class="btn btn-secondary" type="button" data-community-setting="view" disabled>
              <span class="material-symbols-outlined md-18" aria-hidden="true">visibility</span>${t('community.bannerView')}</button>
            <button id="community-choose-banner" class="btn btn-secondary" type="button" data-community-setting="image" disabled>
              <span class="material-symbols-outlined md-18" aria-hidden="true">photo_camera</span><span data-banner-choose-label>${t('community.bannerChoose')}</span></button>
            <button class="btn btn-secondary" type="button" data-community-setting="remove" disabled>
              <span class="material-symbols-outlined md-18" aria-hidden="true">delete</span>${t('common.remove')}</button>
          </div>
        </div>
      </div>`.toString();
  }

  private bannerUrl(): string | null {
    const url = this.feed.snapshot?.settings.bannerUrl;
    return url ? resolveAvatarUrl(url, this.feed.client.getHttpBaseUrl()) : null;
  }

  attach(root: HTMLElement, context: ServerSettingsContext): () => void {
    const abort = new AbortController();
    const toggle = root.querySelector<HTMLInputElement>('#community-events-enabled');
    toggle?.addEventListener('change', () => {
      const enabled = toggle.checked;
      void context.operations.run('community-events', t('community.eventsAndLiveActions'), Permission.MANAGE_SERVER, async () => {
        await context.request([MessageType.COMMUNITY_UPDATE_SETTINGS, { eventsEnabled: enabled }], Permission.MANAGE_SERVER);
      }).then(() => { if (!abort.signal.aborted) sync(); });
    }, { signal: abort.signal });
    root.addEventListener('click', (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLElement>('[data-community-setting]');
      const action = button?.dataset.communitySetting;
      if (action === 'view' || event.target.id === 'community-server-banner') {
        const url = this.bannerUrl();
        if (url) openPictureViewer(url, t('community.banner'));
        return;
      }
      if (action !== 'image' && action !== 'remove') return;
      void context.operations.run('community-banner', t('community.banner'), Permission.MANAGE_SERVER, async () => {
        const image = action === 'image' && button ? await pickAndCropImage(button, 'banner') : null;
        if (action === 'image' && image === null) return;
        context.assertAllowed(Permission.MANAGE_SERVER);
        await context.request([MessageType.COMMUNITY_UPDATE_SETTINGS, { bannerBase64: image }], Permission.MANAGE_SERVER);
      }).then(() => { if (!abort.signal.aborted) sync(); });
    }, { signal: abort.signal });
    const sync = () => this.refreshState(root, context);
    const unsubscribe = this.feed.subscribe(sync);
    sync();
    return () => { abort.abort(); unsubscribe(); };
  }

  refreshState(root: HTMLElement, context: ServerSettingsContext): void {
    const toggle = root.querySelector<HTMLInputElement>('#community-events-enabled');
    if (toggle) {
      toggle.checked = this.feed.snapshot?.settings.eventsEnabled ?? false;
      toggle.disabled = context.operations.pendingCount > 0 || !this.feed.snapshot || !context.store.hasPermission(Permission.MANAGE_SERVER);
    }
    const url = this.bannerUrl();
    const image = root.querySelector<HTMLImageElement>('#community-server-banner');
    if (image) {
      image.hidden = !url;
      // The image fallback swaps the src of one that did not load, so the wanted address is kept apart.
      if ((image.dataset.bannerUrl ?? null) !== url) {
        delete image.dataset.fallbackApplied;
        if (url) {
          image.dataset.bannerUrl = url;
          image.src = url;
        } else {
          delete image.dataset.bannerUrl;
          image.removeAttribute('src');
        }
      }
      image.closest('.server-banner-frame')?.classList.toggle('is-empty', !url);
    }
    const chooseLabel = root.querySelector('[data-banner-choose-label]');
    if (chooseLabel) chooseLabel.textContent = t(url ? 'community.bannerChange' : 'community.bannerChoose');
    const canManage = context.store.hasPermission(Permission.MANAGE_SERVER);
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-community-setting]')) {
      const { communitySetting: action } = button.dataset;
      const looking = action === 'view';
      const missing = action !== 'image' && !url;
      button.disabled = missing || (!looking && (context.operations.pendingCount > 0 || !canManage));
      button.title = !looking && !canManage ? t('serverSettings.manageOnly') : missing ? t('community.bannerEmpty') : '';
    }
  }
}
