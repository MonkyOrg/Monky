import '../../styles/downloads.css';
import type { DownloadItem, DownloadOpenResult } from '@monky/shared';
import { appEvents } from '../../core/EventBus';
import { getLanguage, t, tCount } from '../../i18n';
import { platformSupports } from '../../platform/capabilities';
import { downloadsProgress, downloadsStore } from '../../stores/downloadsStore';
import { announce } from '../../utils/a11y';
import { fileIconName, formatBytes } from '../../utils/attachment';
import { lockedAttributes } from '../../utils/desktopOnly';
import { reportError } from '../../utils/feedback';
import { html, trustedHtml, type SafeHtml } from '../../utils/html';
import { renderKeyedList } from '../../utils/keyedList';
import { nextIndex } from '../../utils/rovingFocus';
import { animateEnter, hideWithMotion, ownSurface, removeWithMotion, showWithMotion } from '../../utils/surfaceMotion';
import { showConfirm } from '../Dialog';

const RING_RADIUS = 20.5;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const PANEL_GAP = 8;
const PANEL_MARGIN = 8;

function time(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date().toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(getLanguage(), today ? { timeStyle: 'short' } : { dateStyle: 'short', timeStyle: 'short' }).format(date);
}

/** What a download's line says under its name. */
function statusText(item: DownloadItem): string {
  switch (item.state) {
    case 'downloading': {
      if (item.fileCount > 1) {
        return t('downloads.progressFiles', { done: item.filesDone, count: item.fileCount, received: formatBytes(item.receivedBytes) });
      }
      if (item.totalBytes !== null && item.totalBytes > 0) {
        return t('downloads.progressKnown', {
          received: formatBytes(item.receivedBytes), total: formatBytes(item.totalBytes),
          percent: Math.floor(item.receivedBytes / item.totalBytes * 100),
        });
      }
      return t('downloads.progressUnknown', { received: formatBytes(item.receivedBytes) });
    }
    case 'completed': {
      const finished = time(item.finishedAt ?? item.startedAt);
      const size = formatBytes(item.totalBytes ?? item.receivedBytes);
      const text = item.fileCount > 1
        ? t('downloads.completedFiles', { count: item.fileCount, size, time: finished })
        : t('downloads.completed', { size, time: finished });
      return platformSupports('openDownloads') && !item.available ? `${text} · ${t('downloads.missing')}` : text;
    }
    case 'failed': return t('downloads.failed', { error: item.error ?? '' });
    case 'cancelled': return t('downloads.cancelled');
    case 'interrupted': return t('downloads.interrupted');
  }
}

function itemIcon(item: DownloadItem): string {
  if (item.state === 'failed') return 'error';
  if (item.state === 'cancelled' || item.state === 'interrupted') return 'block';
  if (item.kind === 'zip') return 'folder_zip';
  if (item.kind === 'folder') return 'folder';
  return fileIconName('file', '', item.name);
}

function iconButton(action: string, icon: string, label: string, options: { disabled?: boolean; locked?: string; danger?: boolean } = {}): SafeHtml {
  return html`<button type="button" class="btn-icon download-action${options.danger ? ' download-action--danger' : ''}" data-download-action="${action}"
    aria-label="${label}"${options.locked ? trustedHtml(options.locked) : html` data-tooltip="${label}"`}${options.disabled ? html` disabled` : null}>
    <span class="material-symbols-outlined md-18" aria-hidden="true">${icon}</span>
  </button>`;
}

function renderItem(item: DownloadItem): SafeHtml {
  const running = item.state === 'downloading';
  const percent = running && item.totalBytes ? Math.min(100, Math.floor(item.receivedBytes / item.totalBytes * 100))
    : running && item.fileCount > 1 ? Math.floor(item.filesDone / item.fileCount * 100) : null;
  const locked = lockedAttributes('openDownloads', 'openDownloads');
  const actions = running
    ? iconButton('cancel', 'close', t('downloads.cancel'), { danger: true })
    : html`${item.state === 'completed' ? html`
        ${iconButton('open', 'open_in_new', t('downloads.openLabel', { name: item.name }), { disabled: !locked && !item.available, locked: locked || undefined })}
        ${iconButton('show', 'folder_open', t('downloads.showLabel', { name: item.name }), { disabled: !locked && !item.available, locked: locked || undefined })}` : null}
      ${iconButton('remove', 'delete_sweep', t('downloads.remove'))}`;
  return html`<li class="download-item" data-download-id="${item.id}" data-state="${item.state}">
    <span class="material-symbols-outlined md-20 download-item-icon" aria-hidden="true">${itemIcon(item)}</span>
    <div class="download-item-body">
      <span class="download-item-name" title="${item.name}">${item.name}</span>
      ${running ? html`<div class="download-item-bar${percent === null ? ' is-indeterminate' : ''}" role="progressbar" aria-label="${item.name}"
        aria-valuemin="0" aria-valuemax="100"${percent === null ? null : html` aria-valuenow="${percent}"`}>
        <div class="download-item-fill" style="width: ${percent ?? 100}%;"></div>
      </div>` : null}
      <span class="download-item-status">${statusText(item)}</span>
    </div>
    <div class="download-item-actions">${actions}</div>
  </li>`;
}

/**
 * The downloads of the app (#downloads): a button in the server rail, below
 * Home, while the list has anything, with the progress of what is running
 * around it and how many finished since the list was last opened; it opens
 * the list, where a running download is cancelled and a saved one opened or
 * shown in its folder. The button goes once the list is cleared.
 */
class DownloadsRail {
  private container: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  private anchor: HTMLButtonElement | null = null;
  private readonly panelTeardown: Array<() => void> = [];
  private readonly states = new Map<string, DownloadItem['state']>();
  private readonly teardown: Array<() => void> = [];

  /** The rail's place for the button; `mount` fills it after the rail is drawn. */
  markup(): string {
    return '<div class="server-rail-downloads" id="server-rail-downloads" hidden></div>';
  }

  mount(container: HTMLElement): void {
    this.container = container;
    if (this.teardown.length === 0) {
      this.teardown.push(appEvents.on('downloads.changed', (items) => {
        this.announceChanges(items);
        this.refresh();
      }), appEvents.on('i18n.language_changed', () => this.refresh()));
      downloadsStore.start();
    }
    this.refresh(false);
  }

  unmount(): void {
    for (const off of this.teardown.splice(0)) off();
    this.closePanel(false, false);
    downloadsStore.stop();
    this.container = null;
    this.states.clear();
  }

  private refresh(animate = true): void {
    const container = this.container?.isConnected ? this.container : null;
    const items = downloadsStore.list;
    if (!container) return;
    if (items.length === 0) {
      this.closePanel(false);
      if (!container.hidden) {
        if (animate) hideWithMotion(container, 'panel', () => { container.innerHTML = ''; });
        else {
          container.hidden = true;
          container.innerHTML = '';
        }
      }
      return;
    }
    let button = container.querySelector<HTMLButtonElement>('.server-rail-downloads-btn');
    if (!button) {
      container.innerHTML = `<button type="button" class="server-rail-downloads-btn" aria-haspopup="dialog" aria-expanded="false">
        <svg class="downloads-ring" viewBox="0 0 44 44" aria-hidden="true" focusable="false">
          <circle class="downloads-ring-track" cx="22" cy="22" r="${RING_RADIUS}"></circle>
          <circle class="downloads-ring-fill" cx="22" cy="22" r="${RING_RADIUS}" stroke-dasharray="${RING_LENGTH}"></circle>
        </svg>
        <span class="material-symbols-outlined md-22 downloads-icon" aria-hidden="true">download</span>
        <span class="server-rail-home-badge downloads-badge" hidden></span>
      </button>`;
      button = container.querySelector<HTMLButtonElement>('.server-rail-downloads-btn');
      button?.addEventListener('click', () => this.togglePanel());
    }
    if (container.hidden) {
      if (animate) showWithMotion(container, 'panel');
      else container.hidden = false;
    }
    if (button) this.syncButton(button, items);
    // A rebuilt rail replaced the button the open list hangs from.
    if (this.panel && button && this.anchor !== button) {
      this.anchor = button;
      button.setAttribute('aria-expanded', 'true');
      this.position();
    }
    if (this.panel) this.renderPanel();
  }

  private syncButton(button: HTMLButtonElement, items: readonly DownloadItem[]): void {
    const running = items.filter((item) => item.state === 'downloading');
    const progress = downloadsProgress(items);
    const unseen = downloadsStore.unseen;
    button.dataset.state = running.length ? 'running' : unseen ? 'done' : 'idle';
    button.classList.toggle('is-indeterminate', running.length > 0 && progress === null);
    const fill = button.querySelector<SVGCircleElement>('.downloads-ring-fill');
    fill?.setAttribute('stroke-dashoffset', String(RING_LENGTH * (1 - (progress ?? 0.25))));
    const icon = button.querySelector('.downloads-icon');
    if (icon) icon.textContent = running.length ? 'downloading' : unseen ? 'download_done' : 'download';
    const badge = button.querySelector<HTMLElement>('.downloads-badge');
    if (badge) {
      badge.hidden = running.length > 0 || unseen === 0;
      badge.textContent = String(unseen);
    }
    const label = running.length
      ? `${tCount('downloads.buttonRunning', running.length)}${progress === null ? '' : `, ${Math.floor(progress * 100)}%`}`
      : unseen ? tCount('downloads.buttonNew', unseen) : t('downloads.title');
    button.setAttribute('aria-label', label);
    button.title = label;
  }

  private togglePanel(): void {
    if (this.panel) this.closePanel(true);
    else this.openPanel();
  }

  private openPanel(): void {
    const anchor = this.container?.querySelector<HTMLButtonElement>('.server-rail-downloads-btn');
    if (!anchor) return;
    const panel = document.createElement('div');
    panel.className = 'downloads-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', t('downloads.title'));
    panel.innerHTML = html`<div class="downloads-panel-header">
        <span class="downloads-panel-title"><span class="material-symbols-outlined md-18" aria-hidden="true">download</span>${t('downloads.title')}</span>
        <button type="button" class="btn btn-secondary downloads-clear" data-download-action="clear">${t('downloads.clear')}</button>
      </div>
      ${platformSupports('openDownloads') ? null : html`<p class="downloads-panel-note">${t('downloads.webNote')}</p>`}
      <ul class="downloads-list" role="list"></ul>`.toString();
    document.body.appendChild(panel);
    this.panel = panel;
    this.anchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    this.renderPanel();
    this.position();
    this.panelTeardown.push(ownSurface(panel, anchor));
    animateEnter(panel, 'popover');
    this.bindPanel(panel);
    downloadsStore.markSeen();
    (panel.querySelector<HTMLElement>('.download-action:not(:disabled)') ?? panel.querySelector<HTMLElement>('.downloads-clear'))
      ?.focus({ preventScroll: true });
  }

  private closePanel(restoreFocus: boolean, animate = true): void {
    const { panel, anchor } = this;
    if (!panel) return;
    this.panel = null;
    this.anchor = null;
    for (const off of this.panelTeardown.splice(0)) off();
    if (animate) removeWithMotion(panel, 'popover');
    else panel.remove();
    anchor?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && anchor?.isConnected) anchor.focus({ preventScroll: true });
    // Looking at the list is what makes the finished downloads seen.
    downloadsStore.markSeen();
  }

  private renderPanel(): void {
    const panel = this.panel;
    const list = panel?.querySelector<HTMLElement>('.downloads-list');
    if (!panel || !list) return;
    const items = downloadsStore.list;
    renderKeyedList(list, items.map((item) => ({ key: item.id, html: renderItem(item) })));
    const clear = panel.querySelector<HTMLButtonElement>('.downloads-clear');
    if (clear) clear.disabled = !items.some((item) => item.state !== 'downloading');
  }

  /** Beside the rail, at the button's height, inside the window. */
  private position(): void {
    const { panel, anchor } = this;
    if (!panel || !anchor?.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(360, window.innerWidth - PANEL_MARGIN * 2);
    panel.style.width = `${width}px`;
    panel.style.maxHeight = `${Math.max(160, window.innerHeight - PANEL_MARGIN * 2)}px`;
    const box = panel.getBoundingClientRect();
    const fitsRight = rect.right + PANEL_GAP + width + PANEL_MARGIN <= window.innerWidth;
    const left = fitsRight ? rect.right + PANEL_GAP : Math.max(PANEL_MARGIN, window.innerWidth - width - PANEL_MARGIN);
    const top = fitsRight
      ? Math.max(PANEL_MARGIN, Math.min(rect.top, window.innerHeight - box.height - PANEL_MARGIN))
      : Math.min(rect.bottom + PANEL_GAP, window.innerHeight - box.height - PANEL_MARGIN);
    panel.style.left = `${left}px`;
    panel.style.top = `${Math.max(PANEL_MARGIN, top)}px`;
    panel.style.transformOrigin = fitsRight ? 'left top' : 'center top';
  }

  private bindPanel(panel: HTMLElement): void {
    const outside = (event: Event) => {
      const target = event.target instanceof Node ? event.target : null;
      // Dialogs it opened (a confirmation) belong to it.
      if (!target || panel.contains(target) || this.anchor?.contains(target) || target instanceof Element && target.closest('.modal-backdrop')) return;
      this.closePanel(false);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('.modal-backdrop:not([data-ui-closing])')) {
        event.preventDefault();
        event.stopPropagation();
        this.closePanel(true);
        return;
      }
      if (!panel.contains(document.activeElement)) return;
      const controls = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled)')];
      const next = event.key === 'ArrowDown' || event.key === 'ArrowUp'
        ? nextIndex(event.key, controls.findIndex((control) => control === document.activeElement), controls.length) : null;
      if (next === null) return;
      event.preventDefault();
      controls[next].focus({ preventScroll: true });
    };
    const click = (event: Event) => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-download-action]') : null;
      // A control the web locks is the desktop-only offer's to answer.
      if (!button || button.disabled || button.dataset.desktopOnly) return;
      const id = button.closest<HTMLElement>('[data-download-id]')?.dataset.downloadId;
      void this.act(button.dataset.downloadAction ?? '', id);
    };
    const reposition = () => this.position();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('resize', reposition);
    panel.addEventListener('click', click);
    this.panelTeardown.push(() => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('resize', reposition);
      panel.removeEventListener('click', click);
    });
  }

  private async act(action: string, id: string | undefined): Promise<void> {
    const api = window.api?.downloads;
    if (!api) return;
    const item = id ? downloadsStore.list.find((entry) => entry.id === id) : undefined;
    try {
      if (action === 'clear') await api.clear();
      else if (!item) return;
      else if (action === 'cancel') await api.cancel(item.id);
      else if (action === 'remove') await api.remove(item.id);
      else if (action === 'show') this.report(item, await api.show(item.id));
      else if (action === 'open') {
        if (item.risky && !await showConfirm({
          title: t('downloads.riskyTitle'),
          message: t('downloads.riskyMessage', { name: item.name }),
          confirmLabel: t('downloads.riskyConfirm'),
          variant: 'warning',
          focusCancel: true,
        })) return;
        this.report(item, await api.open(item.id, item.risky));
      }
    } catch (error) {
      console.warn('[Downloads] Action failed:', action, error);
      reportError(t('downloads.actionFailed'));
    }
  }

  private report(item: DownloadItem, result: DownloadOpenResult): void {
    if (result.ok) return;
    reportError(result.reason === 'failed'
      ? t('downloads.openFailed', { name: item.name })
      : t('downloads.missingError', { name: item.name }));
  }

  /** Says when a download ends, for whoever is not looking at the rail. */
  private announceChanges(items: readonly DownloadItem[]): void {
    const known = this.states.size > 0;
    for (const item of items) {
      const before = this.states.get(item.id);
      this.states.set(item.id, item.state);
      if (!known || before !== 'downloading') continue;
      if (item.state === 'completed') announce(t('downloads.announceDone', { name: item.name }));
      else if (item.state === 'failed') announce(t('downloads.announceFailed', { name: item.name }));
    }
    for (const id of [...this.states.keys()]) if (!items.some((item) => item.id === id)) this.states.delete(id);
  }
}

export const downloadsRail = new DownloadsRail();
