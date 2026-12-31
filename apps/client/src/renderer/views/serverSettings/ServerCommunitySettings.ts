import { MessageType, Permission } from '@monky/shared';
import type { CommunityFeed } from '../../core/CommunityFeed';
import type { ServerSettingsContext } from './ServerSettingsContext';
import { t } from '../../i18n';
import { escapeHtml, html } from '../../utils/html';
import { resolveAvatarUrl } from '../../utils/avatar';
import { openPictureViewer } from '../avatarViewer';
import { ContextMenu } from '../ContextMenu';
import { pickAndCropImage } from '../ImageCropModal';
import { pictureMenuItems } from './pictureMenu';
import '../../styles/community.css';

export class ServerCommunitySettings {
  private readonly bannerMenu = new ContextMenu();

  constructor(private readonly feed: CommunityFeed) {}

  renderEventsHtml(): string {
    const snapshot = this.feed.snapshot;
    return `<fieldset class="server-settings-fieldset" data-server-permission="${Permission.MANAGE_SERVER}">
      <section data-settings-section="server-events" data-settings-label="${escapeHtml(t('community.events'))}"
        style="display: flex; align-items: center; justify-content: space-between; gap: 12px; background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px; margin-bottom: 16px;">
        <div style="min-width: 0;">
          <label for="community-events-enabled" style="display: block; font-size: var(--font-option-title); font-weight: 600; color: var(--text-primary); margin-bottom: 2px;">${t('community.enabled')}</label>
          <p style="font-size: var(--font-option-hint); color: var(--text-muted); margin: 0;">${t('community.enabledHint')}</p>
        </div>
        <label class="toggle-switch"><input id="community-events-enabled" type="checkbox" role="switch"
          ${snapshot?.settings.eventsEnabled ? 'checked' : ''} ${!snapshot || !this.feed.server.hasPermission(Permission.MANAGE_SERVER) ? 'disabled' : ''}>
          <span class="toggle-slider"></span></label>
      </section>
    </fieldset>`;
  }

  /** The cover on top of the server's card. The picture itself does nothing on click: its actions are in the pencil's menu. */
  renderCoverHtml(): string {
    return html`<div class="server-cover is-empty" data-settings-section="server-banner" data-settings-label="${t('community.banner')}">
        <img id="community-server-banner" alt="${t('community.banner')}" hidden>
        <div class="server-cover-empty">
          <span class="material-symbols-outlined md-24" aria-hidden="true">panorama</span>
          <span>${t('community.bannerEmpty')}</span>
        </div>
        <button id="community-banner-menu" class="server-cover-edit" type="button" aria-haspopup="menu" aria-expanded="false"
          title="${t('community.bannerEdit')}" aria-label="${t('community.bannerEdit')}">
          <span class="material-symbols-outlined md-18" aria-hidden="true">edit</span></button>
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
    const bannerButton = root.querySelector<HTMLButtonElement>('#community-banner-menu');
    bannerButton?.addEventListener('click', () => {
      if (this.bannerMenu.isOpenFor(bannerButton)) this.bannerMenu.close();
      else this.openBannerMenu(bannerButton, context, () => { if (!abort.signal.aborted) sync(); });
    }, { signal: abort.signal });
    const sync = () => this.refreshState(root, context);
    const unsubscribe = this.feed.subscribe(sync);
    sync();
    return () => { abort.abort(); unsubscribe(); this.bannerMenu.close(); };
  }

  private openBannerMenu(button: HTMLButtonElement, context: ServerSettingsContext, applied: () => void): void {
    const url = this.bannerUrl();
    const apply = (pick: boolean) => {
      void context.operations.run('community-banner', t('community.banner'), Permission.MANAGE_SERVER, async () => {
        const image = pick ? await pickAndCropImage(button, 'banner') : null;
        if (pick && image === null) return;
        context.assertAllowed(Permission.MANAGE_SERVER);
        await context.request([MessageType.COMMUNITY_UPDATE_SETTINGS, { bannerBase64: image }], Permission.MANAGE_SERVER);
      }).then(applied);
    };
    const { left, bottom } = button.getBoundingClientRect();
    this.bannerMenu.open(left, bottom + 6, pictureMenuItems({
      labels: {
        view: t('community.bannerView'), change: t(url ? 'community.bannerChange' : 'community.bannerChoose'),
        remove: t('community.bannerRemove'), empty: t('community.bannerEmpty'),
      },
      hasPicture: !!url,
      canManage: context.store.hasPermission(Permission.MANAGE_SERVER),
      busy: context.operations.isPending('community-banner'),
      view: () => { if (url) openPictureViewer(url, t('community.banner')); },
      change: () => apply(true),
      remove: () => apply(false),
    }), button);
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
      image.closest('.server-cover')?.classList.toggle('is-empty', !url);
    }
  }
}
