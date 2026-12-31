import { Permission, type ServerDetails } from '@monky/shared';
import { appEvents } from '../../core/EventBus';
import { sessionManager } from '../../core/SessionManager';
import { isForegroundEvent } from '../../core/sessionRouting';
import { canOpenServerAudit, canOpenServerMonitor, canOpenServerSettings, showsRecentSounds } from '@monky/client-core';
import { serverStore } from '../../stores/serverStore';
import { html, type SafeHtml } from '../../utils/html';
import { getAvatarUrl } from '../../utils/avatar';
import { withButtonLoading } from '../../utils/buttonLoading';
import { nextIndex } from '../../utils/rovingFocus';
import { hideWithMotion, positionAnchoredSurface, showWithMotion } from '../../utils/surfaceMotion';
import { PHONE_PAGE_QUERY } from '../../utils/viewport';
import { inviteModal } from '../InviteModal';
import { recentSoundsModal } from '../RecentSoundsModal';
import { ContextMenu } from '../ContextMenu';
import { categoryModal } from '../CategoryModal';
import { createChannelModal } from '../CreateChannelModal';
import { soundboardModal } from '../SoundboardModal';
import { NOTIFICATION_ICONS, serverNotificationChoices } from '../serverNotifications';
import { showErrorToast } from '../CopyToast';
import { showAlert } from '../Dialog';
import logoUrl from '../../assets/Logo.png';
import { t } from '../../i18n';

export interface ServerHeaderHost {
  root: HTMLElement;
  openMembers(): void;
  openEvents(): void;
}

/**
 * The server's name and icon at the top of the channel list, with the menu of
 * what can be done with the server. The menu is a dropdown as wide as its
 * button; each action shows only to whoever may use it.
 */
export class ServerHeader {
  /** The person's own notifications for the server, a submenu beside the server menu. */
  private readonly notifications = new ContextMenu();

  private readonly root: HTMLElement;

  constructor(private readonly host: ServerHeaderHost) {
    this.root = host.root;
  }

  public markup(server: ServerDetails): SafeHtml {
    const item = (id: string, icon: string, label: string, title = label) => html`
      <button id="${id}" class="server-dropdown-item" title="${title}" hidden>
        <span class="material-symbols-outlined md-18" aria-hidden="true">${icon}</span>
        <span>${label}</span>
      </button>`;
    return html`
      <div class="server-header">
        <button id="server-dropdown-toggle" class="server-dropdown-toggle" title="${t('main.serverOptions')}">
          <img id="server-header-icon" src="${server.iconUrl ? getAvatarUrl(server.iconUrl) : logoUrl}" alt="${t('serverSettings.iconAlt')}" style="width: 22px; height: 22px; object-fit: cover; border-radius: var(--radius-sm); flex-shrink: 0;">
          <span id="server-name-title" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 700;">${server.name}</span>
          <span class="material-symbols-outlined md-18 server-dropdown-caret" aria-hidden="true">expand_more</span>
        </button>
        <div id="server-dropdown-menu" class="server-dropdown-menu" role="menu" aria-labelledby="server-dropdown-toggle" hidden>
          ${item('btn-server-settings', 'settings', t('serverSettings.title'), t('main.serverSettingsTitle'))}
          ${item('btn-server-monitor', 'monitor_heart', t('serverMonitor.title'))}
          ${item('btn-server-audit', 'policy', t('serverAudit.title'))}
          ${item('btn-recent-sounds', 'history', t('recentSounds.title'))}
          <button id="btn-server-notifications" class="server-dropdown-item" aria-haspopup="menu" aria-expanded="false" hidden>
            <span class="material-symbols-outlined md-18" aria-hidden="true">notifications</span>
            <span>${t('serverRail.notifications')}</span>
            <span class="material-symbols-outlined md-18 context-menu-trailing" aria-hidden="true">chevron_right</span>
          </button>
          ${item('btn-invite-friends', 'person_add', t('invite.title'), t('main.inviteTitle'))}
          <div class="server-dropdown-phone" role="none">
            ${item('btn-phone-members', 'group', t('server.members'))}
            <div class="server-dropdown-divider" role="separator"></div>
            ${item('btn-phone-events', 'event', t('community.events'))}
            ${item('btn-phone-bots', 'smart_toy', t('server.bots'))}
            ${item('btn-phone-soundboard', 'library_music', t('main.openSoundboard'))}
            ${item('btn-phone-channel', 'add', t('channelModal.title'))}
            ${item('btn-phone-category', 'create_new_folder', t('categories.create'))}
          </div>
        </div>
      </div>`;
  }

  /** Shows the menu actions this member may use on the server on screen, with its connection as it is now. */
  public refresh(): void {
    const show = (id: string, visible: boolean) => {
      const button = this.root.querySelector<HTMLElement>(`#${id}`);
      if (button && button.hidden === visible) button.hidden = !visible;
    };
    // Always the server on screen: while a background server's event is
    // handled, the store proxies point at that server instead (#400).
    const session = sessionManager.getActive();
    const store = session?.serverStore ?? serverStore;
    const connected = session?.client.getStatus() === 'CONNECTED';
    show('btn-server-settings', canOpenServerSettings(store));
    show('btn-server-monitor', !!session && canOpenServerMonitor(session.serverStore, connected));
    show('btn-server-audit', !!session && canOpenServerAudit(session.serverStore, connected));
    show('btn-recent-sounds', showsRecentSounds(store.serverDetails));
    show('btn-server-notifications', !!store.serverDetails?.id);
    show('btn-invite-friends', true);
    // On a phone the whole server is in this menu, as in the app; elsewhere these have their own places on screen.
    for (const id of ['btn-phone-members', 'btn-phone-events', 'btn-phone-soundboard']) show(id, true);
    show('btn-phone-bots', store.hasPermission(Permission.MANAGE_BOTS));
    const managesChannels = store.hasPermission(Permission.MANAGE_CHANNELS);
    show('btn-phone-channel', managesChannels);
    show('btn-phone-category', managesChannels);
  }

  /** A rename or a new icon of the server on screen (#400). */
  public showServer(name: string, iconUrl: string | null | undefined): void {
    const title = this.root.querySelector<HTMLElement>('#server-name-title');
    if (title) title.textContent = name;
    const icon = this.root.querySelector<HTMLImageElement>('#server-header-icon');
    if (icon) icon.src = iconUrl ? getAvatarUrl(iconUrl) : logoUrl;
  }

  public close(): void {
    this.notifications.close();
    const menu = this.root.querySelector<HTMLElement>('#server-dropdown-menu');
    const toggle = this.root.querySelector<HTMLElement>('#server-dropdown-toggle');
    if (menu && !menu.hidden) hideWithMotion(menu, 'popover');
    toggle?.classList.remove('open');
    toggle?.setAttribute('aria-expanded', 'false');
  }

  /**
   * "Notificações do servidor" opens its choices beside the menu, like the app's
   * other submenus: on hover, on click and with →. ← or Esc closes only the
   * choices; picking one closes both menus.
   */
  private bindNotifications(signal: AbortSignal): void {
    const trigger = this.root.querySelector<HTMLButtonElement>('#btn-server-notifications');
    const menu = this.root.querySelector<HTMLElement>('#server-dropdown-menu');
    if (!trigger || !menu) return;
    const open = () => {
      const serverId = sessionManager.getActive()?.serverStore.serverDetails?.id;
      if (!serverId || this.notifications.isOpenFor(trigger)) return;
      const items = serverNotificationChoices(serverId).map(choice => ({
        ...choice, onClick: () => { this.close(); choice.onClick(); },
      }));
      if (window.matchMedia(PHONE_PAGE_QUERY).matches) {
        // No room beside the menu on a phone: the choices take its place, as in the app.
        const cover = menu.getBoundingClientRect();
        this.notifications.open(cover.left, cover.top, [
          { label: t('serverRail.notifications'), icon: 'arrow_back', onClick: () => trigger.focus({ preventScroll: true }) },
          ...items.map(item => ({ ...item, icon: NOTIFICATION_ICONS[item.mode] })),
        ], trigger, { cover });
        return;
      }
      this.notifications.open(menu.getBoundingClientRect().right + 2, trigger.getBoundingClientRect().top - 6, items, trigger);
    };
    // A finger has no hover: opening under it would send the same tap to the choices.
    trigger.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') open(); }, { signal });
    trigger.addEventListener('click', open, { signal });
    trigger.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight') return;
      event.preventDefault();
      open();
    }, { signal });
    // Moving to another action of the menu closes the choices, as in the other submenus.
    menu.addEventListener('pointerover', (event) => {
      const item = event.target instanceof Element ? event.target.closest<HTMLElement>('.server-dropdown-item') : null;
      if (!item || item === trigger || !this.notifications.isOpen()) return;
      this.notifications.close();
      // The choices held the focus; it stays in the menu so the arrows keep working.
      item.focus({ preventScroll: true });
    }, { signal });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' || !this.notifications.isOpenFor(trigger)
        || !(event.target instanceof Node) || menu.contains(event.target)) return;
      event.preventDefault();
      this.notifications.close();
      trigger.focus({ preventScroll: true });
    }, { signal });
  }

  /** The menu's button, keyboard, actions and anchoring; returns their cleanup. */
  public bind(): () => void {
    const controller = new AbortController();
    const { signal } = controller;
    const toggle = this.root.querySelector<HTMLElement>('#server-dropdown-toggle');
    const menu = (): HTMLElement | null => this.root.querySelector<HTMLElement>('#server-dropdown-menu');
    const action = (id: string, run: (button: HTMLElement) => void) => {
      this.root.querySelector<HTMLElement>(`#${id}`)?.addEventListener('click', (event) => {
        this.close();
        if (event.currentTarget instanceof HTMLElement) run(event.currentTarget);
      }, { signal });
    };
    action('btn-invite-friends', button => withButtonLoading(button, () => inviteModal.open()));
    // The rare server screens load with their first opening, CSS included (#852).
    action('btn-server-settings', button => withButtonLoading(button, async () =>
      (await import('../ServerSettingsModal')).serverSettingsModal.open()));
    action('btn-server-monitor', button => {
      const session = sessionManager.getActive();
      withButtonLoading(button, async () => {
        if (!session) return showAlert({ title: t('serverMonitor.title'), message: t('serverMonitor.disconnected'), variant: 'warning' });
        const { serverMonitorModal } = await import('../ServerMonitorModal');
        // The server on screen may have changed while the screen loaded.
        if (sessionManager.getActive() === session) await serverMonitorModal.openRemote(session);
      });
    });
    action('btn-server-audit', button => {
      const session = sessionManager.getActive();
      withButtonLoading(button, async () => {
        if (!session) return showErrorToast(t('serverAudit.disconnected'));
        const { serverAuditModal } = await import('../ServerAuditModal');
        if (sessionManager.getActive() === session) await serverAuditModal.open(session);
      });
    });
    action('btn-recent-sounds', button => withButtonLoading(button, () => recentSoundsModal.open()));
    action('btn-phone-members', () => this.host.openMembers());
    action('btn-phone-events', () => this.host.openEvents());
    action('btn-phone-bots', button => withButtonLoading(button, async () =>
      (await import('../ServerSettingsModal')).serverSettingsModal.open('bots')));
    action('btn-phone-soundboard', () => soundboardModal.open());
    action('btn-phone-channel', () => createChannelModal.open('TEXT', null));
    action('btn-phone-category', () => categoryModal.open());
    this.bindNotifications(signal);
    this.refresh();

    const position = () => {
      const current = menu();
      if (!current || current.hidden || !toggle) return;
      current.style.width = `${toggle.getBoundingClientRect().width}px`;
      // On a phone the whole server is in this menu, and it may take the height it needs.
      const phone = window.matchMedia(PHONE_PAGE_QUERY).matches;
      positionAnchoredSurface(current, toggle, phone ? { maxHeight: window.innerHeight } : {});
    };
    const size = new ResizeObserver(position);
    signal.addEventListener('abort', () => size.disconnect(), { once: true });
    if (toggle) {
      size.observe(toggle);
      if (toggle.parentElement) size.observe(toggle.parentElement);
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-controls', 'server-dropdown-menu');
      toggle.setAttribute('aria-haspopup', 'menu');
      toggle.addEventListener('click', (event) => {
        event.stopPropagation();
        const current = menu();
        if (!current) return;
        if (toggle.classList.contains('open')) this.close();
        else {
          showWithMotion(current, 'popover');
          position();
          toggle.classList.add('open');
          toggle.setAttribute('aria-expanded', 'true');
        }
      }, { signal });
    }
    window.addEventListener('resize', position, { signal });
    window.addEventListener('scroll', position, { capture: true, signal });
    this.root.querySelectorAll<HTMLElement>('#server-dropdown-menu button').forEach(button => button.setAttribute('role', 'menuitem'));
    document.addEventListener('keydown', (event: KeyboardEvent) => {
      const current = menu();
      if (!current || !toggle) return;
      const items = () => [...current.querySelectorAll<HTMLElement>('button:not(:disabled)')]
        .filter(item => !item.hidden && item.getClientRects().length);
      if (event.target === toggle && event.key === 'ArrowDown' && !toggle.classList.contains('open')) {
        event.preventDefault();
        toggle.click();
        items()[0]?.focus();
        return;
      }
      if (!toggle.classList.contains('open')) return;
      if (event.key === 'Tab') {
        this.close();
        toggle.focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.close();
        toggle.focus();
      } else if (event.target instanceof Node && current.contains(event.target)
        && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const list = items();
        const active = document.activeElement instanceof HTMLElement ? list.indexOf(document.activeElement) : -1;
        const next = nextIndex(event.key, active, list.length);
        if (next !== null) list[next].focus();
      }
    }, { signal });
    // A click, or a right click that opens another menu, anywhere else closes this one:
    // two menus never stay open together.
    for (const type of ['click', 'contextmenu'] as const) {
      document.addEventListener(type, (event: MouseEvent) => {
        const current = menu();
        if (!current || current.hidden || current.hasAttribute('data-ui-closing')) return;
        const target = event.target instanceof Node ? event.target : null;
        if (!current.contains(target) && !toggle?.contains(target)) this.close();
      }, { signal });
    }

    const unbind = [
      // Monitor and audit depend on the session on screen and its connection;
      // another server connecting in the background changes neither.
      appEvents.on('session.changed', () => this.refresh()),
      appEvents.on('network.status', () => {
        if (isForegroundEvent()) this.refresh();
      }),
      () => controller.abort(),
    ];
    return () => unbind.forEach(off => off());
  }
}
