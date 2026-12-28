import './serverFiles.css';
import {
  LIMITS, SERVER_FILES_SORTS, marksNextRemoval,
  type AttachmentStorageInfo, type ServerFile, type ServerFilesCursor, type ServerFilesSort,
} from '@monky/shared';
import {
  SERVER_FILES_FAILURE_KEYS, ServerFilesError, ServerFilesSource, canManageServerFiles, isAbortError, serverHasFileList,
} from '@monky/client-core';
import { serverStore } from '../../../stores/serverStore';
import { fileIconName, formatBytes, resolveAttachmentUrl } from '../../../utils/attachment';
import { getLanguage, t, tCount } from '../../../i18n';
import { html, type SafeHtml } from '../../../utils/html';
import { errorMessage, reportError } from '../../../utils/feedback';
import { renderSearchField } from '../../../utils/formControls';
import { preserveViewState } from '../../../utils/preserveViewState';
import { downloadSingleFile } from '../../../utils/fileDownloads';
import { showInfoToast, showSuccessToast } from '../../CopyToast';
import { showConfirm } from '../../Dialog';
import { renderSettingsCard, renderSettingsSection } from '../../settings/settingsLayout';
import type { ServerSettingsContext } from '../ServerSettingsContext';

const SEARCH_DEBOUNCE_MS = 300;
/** From this share of the storage on, the bar turns yellow, and red from the next. */
const WARNING_RATIO = 0.75;
const DANGER_RATIO = 0.9;
const MEGABYTE = 1024 * 1024;

function storageOf(details: { attachmentStorage?: AttachmentStorageInfo } | null | undefined): AttachmentStorageInfo {
  return details?.attachmentStorage ?? {
    usedBytes: 0,
    maxTotalBytes: LIMITS.MAX_ATTACHMENT_STORAGE_TOTAL_DEFAULT,
    maxFileBytes: LIMITS.MAX_ATTACHMENT_FILE_SIZE_DEFAULT,
  };
}

function usageLevel(storage: AttachmentStorageInfo): { percent: number; level: 'ok' | 'warning' | 'danger' } {
  const ratio = storage.maxTotalBytes > 0 ? storage.usedBytes / storage.maxTotalBytes : 0;
  return {
    percent: Math.max(0, Math.min(100, Math.round(ratio * 100))),
    level: ratio >= DANGER_RATIO ? 'danger' : ratio >= WARNING_RATIO ? 'warning' : 'ok',
  };
}

function formatDate(timestamp: number): string {
  return new Intl.DateTimeFormat(getLanguage(), { dateStyle: 'short', timeStyle: 'short' }).format(timestamp);
}

/**
 * The server's storage: how much its chat files use, the limits, and the files
 * themselves (server-files). A manager lists them by date, size or name and
 * removes the ones they choose; the messages stay, with a placeholder saying a
 * manager removed the file.
 */
export class ServerStorageTab {
  private root: HTMLElement | null = null;
  private context: ServerSettingsContext | null = null;
  private source: ServerFilesSource | null = null;
  private files: ServerFile[] = [];
  private next: ServerFilesCursor | undefined;
  private total = 0;
  private totalBytes = 0;
  private sort: ServerFilesSort = 'newest';
  private query = '';
  private selecting = false;
  private readonly selected = new Set<string>();
  private loading = false;
  private deleting = false;
  private loaded = false;
  private failed = false;
  /** Advances with every new list: an answer for an older one is dropped. */
  private generation = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  /** The channels and permission the list was read with: a change reads it again. */
  private accessKey = '';

  public renderHtml(): string {
    const details = serverStore.serverDetails;
    if (!details) return '';
    this.sort = 'newest';
    this.query = '';
    const storage = storageOf(details);
    const { percent, level } = usageLevel(storage);
    const usage = html`<div class="server-storage-usage" data-level="${level}">
      <div class="server-storage-usage-head">
        <span id="server-storage-usage">${t('serverSettings.storageUsed', { used: formatBytes(storage.usedBytes), total: formatBytes(storage.maxTotalBytes) })}</span>
        <span id="server-storage-percent" class="server-storage-percent">${percent}%</span>
      </div>
      <div class="server-storage-bar" role="progressbar" aria-labelledby="server-storage-usage" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">
        <div id="server-storage-fill" class="server-storage-fill" style="width: ${percent}%;"></div>
      </div>
    </div>`;
    const limit = (id: string, icon: string, label: string, value: number) => renderSettingsCard({
      icon, title: label, titleId: `${id}-label`,
      control: html`<input id="${id}" class="server-storage-limit" type="number" min="1" step="1" value="${value}" aria-labelledby="${id}-label">`,
    });
    const storageSection = renderSettingsSection({
      id: 'attachment-storage', label: t('serverSettings.storageSection'), icon: 'cloud',
      description: t('serverSettings.storageHint'),
      content: html`${usage}<div class="settings-group-list">
        ${limit('input-attach-file-mb', 'description', t('serverSettings.limitPerFile'), Math.round(storage.maxFileBytes / MEGABYTE))}
        ${limit('input-attach-total-mb', 'database', t('serverSettings.limitTotal'), Math.round(storage.maxTotalBytes / MEGABYTE))}
      </div>`,
    });
    const filesSection = renderSettingsSection({
      id: 'server-files', label: t('serverFiles.title'), icon: 'folder_open', description: t('serverFiles.description'),
      content: html`<div id="server-files" class="server-files">${this.renderFilesContent()}</div>`,
    });
    return html`${storageSection}${filesSection}`.toString();
  }

  /** Everything below the files' heading: the search, the order, the selection and the list. */
  private renderFilesContent(): SafeHtml {
    // Never hidden: on a server without the list, the section says why it is not there.
    if (!serverHasFileList(serverStore)) return html`<p class="settings-group-empty">${t('serverFiles.updateRequired')}</p>`;
    return html`
      <div class="server-files-head">
        ${renderSearchField({ id: 'server-files-search', label: t('serverFiles.searchPlaceholder'), controls: 'server-files-list' })}
        <select id="server-files-sort" class="server-files-sort" aria-label="${t('serverFiles.sortLabel')}">
          ${SERVER_FILES_SORTS.map((sort) => html`<option value="${sort}"${sort === this.sort ? html` selected` : null}>${t(`serverFiles.sort.${sort}`)}</option>`)}
        </select>
        <div id="server-files-bar" class="server-files-bar"></div>
      </div>
      <div id="server-files-next-hint" class="server-files-next-hint" role="note" hidden>
        <span class="material-symbols-outlined md-16" aria-hidden="true">warning</span><span>${t('serverFiles.nextToRemoveHint')}</span>
      </div>
      <div id="server-files-list" class="settings-group-list server-files-list" role="list" aria-label="${t('serverFiles.listLabel')}" aria-busy="true"></div>
      <div id="server-files-footer" class="server-files-footer"></div>
    `;
  }

  public attach(root: HTMLElement, context: ServerSettingsContext, signal: AbortSignal): void {
    this.dispose();
    this.root = root;
    this.context = context;
    signal.addEventListener('abort', () => this.dispose(), { once: true });
    const search = root.querySelector<HTMLInputElement>('#server-files-search');
    search?.addEventListener('input', () => {
      if (this.searchTimer) clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => {
        this.searchTimer = null;
        this.query = search.value.trim();
        void this.reload();
      }, SEARCH_DEBOUNCE_MS);
    }, { signal });
    const sort = root.querySelector<HTMLSelectElement>('#server-files-sort');
    sort?.addEventListener('change', () => {
      const value = SERVER_FILES_SORTS.find((entry) => entry === sort.value);
      if (!value || value === this.sort) return;
      this.sort = value;
      void this.reload();
    }, { signal });
    root.querySelector('#server-files')?.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const action = target?.closest<HTMLElement>('[data-server-files-action]');
      if (action instanceof HTMLButtonElement && action.disabled) return;
      if (action) {
        this.act(action.dataset.serverFilesAction ?? '', action.dataset.fileId);
        return;
      }
      // While choosing, the whole card picks the file.
      const card = this.selecting && !this.deleting ? target?.closest<HTMLElement>('[data-server-file]') : null;
      if (card?.dataset.serverFile) this.toggle(card.dataset.serverFile);
    }, { signal });
  }

  /** The tab came into view: its list is read the first time, and again after it failed. */
  public activate(): void {
    if (this.root && !this.loading && (!this.loaded || this.failed)) void this.reload();
  }

  public refreshState(root: HTMLElement): void {
    const storage = storageOf(serverStore.serverDetails);
    const { percent, level } = usageLevel(storage);
    root.querySelector<HTMLElement>('.server-storage-usage')?.setAttribute('data-level', level);
    const usage = root.querySelector('#server-storage-usage');
    if (usage) usage.textContent = t('serverSettings.storageUsed', { used: formatBytes(storage.usedBytes), total: formatBytes(storage.maxTotalBytes) });
    const label = root.querySelector('#server-storage-percent');
    if (label) label.textContent = `${percent}%`;
    root.querySelector('.server-storage-bar')?.setAttribute('aria-valuenow', String(percent));
    const fill = root.querySelector<HTMLElement>('#server-storage-fill');
    if (fill) fill.style.width = `${percent}%`;
    this.syncNextHint(root);
    // Losing the permission, or a channel, takes away what was listed at once; the list is read again.
    if (this.loaded && this.accessKey !== this.currentAccessKey()) {
      this.clearList();
      if (canManageServerFiles(serverStore)) void this.reload();
    }
  }

  public dispose(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = null;
    this.source?.dispose();
    this.source = null;
    this.generation++;
    this.root = null;
    this.context = null;
    this.files = [];
    this.next = undefined;
    this.selected.clear();
    this.selecting = false;
    this.loading = false;
    this.deleting = false;
    this.loaded = false;
    this.failed = false;
  }

  private currentAccessKey(): string {
    const details = serverStore.serverDetails;
    return `${canManageServerFiles(serverStore)}:${details?.id ?? ''}:${(details?.channels ?? []).map((channel) => channel.id).sort().join(',')}`;
  }

  /** The source of this server, connection and member, made again once any of them changed. */
  private filesSource(): ServerFilesSource | null {
    const context = this.context;
    if (!context) return null;
    try {
      this.source?.assertCurrent();
    } catch {
      this.source?.dispose();
      this.source = null;
    }
    this.source ??= new ServerFilesSource(context.client, context.store, () => context.isCurrent());
    return this.source;
  }

  private syncNextHint(root: ParentNode): void {
    const hint = root.querySelector<HTMLElement>('#server-files-next-hint');
    if (hint) hint.hidden = !marksNextRemoval(storageOf(serverStore.serverDetails)) || !this.files.some((file) => file.nextToRemove);
  }

  private clearList(): void {
    this.generation++;
    this.files = [];
    this.next = undefined;
    this.total = 0;
    this.totalBytes = 0;
    this.selected.clear();
    this.loading = false;
    this.loaded = false;
    this.renderList();
  }

  private async reload(): Promise<void> {
    this.files = [];
    this.next = undefined;
    this.selected.clear();
    await this.load(false);
  }

  private async load(more: boolean): Promise<void> {
    if (!this.root || !serverHasFileList(serverStore)) return;
    const generation = ++this.generation;
    this.loading = true;
    this.failed = false;
    this.accessKey = this.currentAccessKey();
    this.renderList();
    try {
      const source = this.filesSource();
      if (!source) return;
      const page = await source.list({
        sort: this.sort, ...(this.query ? { query: this.query } : {}), ...(more && this.next ? { after: this.next } : {}),
      });
      if (generation !== this.generation) return;
      const known = new Set(this.files.map((file) => file.id));
      this.files = more ? [...this.files, ...page.files.filter((file) => !known.has(file.id))] : page.files;
      this.next = page.next;
      this.total = page.total;
      this.totalBytes = page.totalBytes;
      this.loaded = true;
      serverStore.setAttachmentStorage(page.storage);
    } catch (error) {
      if (generation !== this.generation || isAbortError(error)) return;
      this.failed = true;
      reportError(error instanceof ServerFilesError
        ? t(SERVER_FILES_FAILURE_KEYS[error.reason])
        : t('serverFiles.loadFailed', { error: errorMessage(error, t('serverFiles.invalidResponse')) }));
    } finally {
      if (generation === this.generation) {
        this.loading = false;
        this.renderList();
      }
    }
  }

  private act(action: string, fileId: string | undefined): void {
    const file = fileId ? this.files.find((entry) => entry.id === fileId) : undefined;
    switch (action) {
      case 'retry': void (this.files.length > 0 ? this.load(true) : this.reload()); break;
      case 'more': void this.load(true); break;
      case 'select-mode': this.setSelecting(!this.selecting); break;
      case 'select-all':
        for (const entry of this.files) this.selected.add(entry.id);
        this.renderList();
        break;
      case 'toggle': if (fileId) this.toggle(fileId); break;
      case 'delete-selected': void this.remove(this.files.filter((entry) => this.selected.has(entry.id))); break;
      case 'delete': if (file) void this.remove([file]); break;
      case 'download': {
        const url = file ? resolveAttachmentUrl(file.url, this.context?.client.getHttpBaseUrl() ?? '') : '';
        if (file && url) void downloadSingleFile(url, file.originalName);
        break;
      }
    }
  }

  private setSelecting(selecting: boolean): void {
    this.selecting = selecting;
    this.selected.clear();
    this.renderList();
  }

  private toggle(fileId: string): void {
    if (!this.selected.delete(fileId)) this.selected.add(fileId);
    this.renderList();
  }

  private async remove(files: readonly ServerFile[]): Promise<void> {
    if (files.length === 0 || this.deleting) return;
    const bytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
    const confirmed = await showConfirm({
      title: tCount('serverFiles.confirmTitle', files.length),
      message: tCount('serverFiles.confirmMessage', files.length, { name: files[0].originalName, size: formatBytes(bytes) }),
      variant: 'danger',
      confirmLabel: t('serverFiles.delete'),
      focusCancel: true,
    });
    if (!confirmed || !this.root || this.deleting) return;
    const generation = this.generation;
    this.deleting = true;
    this.renderList();
    try {
      const source = this.filesSource();
      if (!source) return;
      const result = await source.remove(files.map((file) => file.id));
      const removed = new Set(result.removed);
      const freed = files.filter((file) => removed.has(file.id)).reduce((sum, file) => sum + file.sizeBytes, 0);
      serverStore.setAttachmentStorage(result.storage);
      if (removed.size === 0) showInfoToast(t('serverFiles.nothingDeleted'));
      else showSuccessToast(tCount('serverFiles.deleted', removed.size, { size: formatBytes(freed) }));
      // A list read again meanwhile already leaves the removed files out.
      if (generation !== this.generation) return;
      this.files = this.files.filter((file) => !removed.has(file.id));
      this.total = Math.max(0, this.total - removed.size);
      this.totalBytes = Math.max(0, this.totalBytes - freed);
      for (const id of removed) this.selected.delete(id);
      if (this.selecting && this.selected.size === 0) this.selecting = false;
    } catch (error) {
      if (!isAbortError(error)) {
        reportError(error instanceof ServerFilesError
          ? t(SERVER_FILES_FAILURE_KEYS[error.reason])
          : t('serverFiles.deleteFailed', { error: errorMessage(error, t('serverFiles.invalidResponse')) }));
      }
    } finally {
      this.deleting = false;
      this.renderList();
    }
  }

  private renderList(): void {
    const root = this.root;
    const container = root?.querySelector<HTMLElement>('#server-files');
    const list = container?.querySelector<HTMLElement>('#server-files-list');
    if (!root || !container || !list) return;
    const busy = this.loading || this.deleting;
    preserveViewState(container, () => {
      list.setAttribute('aria-busy', String(this.loading));
      list.innerHTML = this.renderRows(busy).toString();
      const bar = container.querySelector<HTMLElement>('#server-files-bar');
      if (bar) bar.innerHTML = this.renderBar(busy).toString();
      const footer = container.querySelector<HTMLElement>('#server-files-footer');
      if (footer) footer.innerHTML = this.renderFooter(busy).toString();
    }, { scroller: null, itemKeys: ['data-server-file'], fallback: () => container.querySelector<HTMLElement>('#server-files-search') });
    this.syncNextHint(container);
  }

  /**
   * The selection toggle beside the order, and the line under them: how many files there are or are chosen,
   * with the choice's actions lined up under the order and the toggle.
   */
  private renderBar(busy: boolean): SafeHtml {
    // Never hidden: with nothing listed there is nothing to choose, so it waits disabled.
    const toggleDisabled = this.selecting ? this.deleting : busy || this.files.length === 0;
    const toggle = html`<button type="button" class="btn btn-secondary server-files-toggle" data-server-files-action="select-mode"${
      toggleDisabled ? html` disabled` : null}>
      <span class="material-symbols-outlined md-16" aria-hidden="true">${this.selecting ? 'close' : 'checklist'}</span>${
        t(this.selecting ? 'serverFiles.cancelSelection' : 'serverFiles.selectMode')}
    </button>`;
    if (!this.selecting) {
      if (this.files.length === 0) return toggle;
      // The choice's actions keep their place, unseen, so starting a choice moves nothing.
      return html`${toggle}
        <span class="server-files-summary" role="status">${tCount('serverFiles.summary', this.total, { size: formatBytes(this.totalBytes) })}</span>
        <button type="button" class="btn btn-secondary server-files-select-all server-files-reserved" tabindex="-1" aria-hidden="true" disabled>${
          t('serverFiles.selectAll')}</button>
        <button type="button" class="btn btn-danger server-files-delete-selected server-files-reserved" tabindex="-1" aria-hidden="true" disabled>
          <span class="material-symbols-outlined md-16" aria-hidden="true">delete</span>${t('serverFiles.deleteSelected')}
        </button>`;
    }
    const bytes = this.files.filter((file) => this.selected.has(file.id)).reduce((sum, file) => sum + file.sizeBytes, 0);
    return html`${toggle}
      <span class="server-files-summary" role="status">${tCount('serverFiles.selected', this.selected.size, { size: formatBytes(bytes) })}</span>
      <button type="button" class="btn btn-secondary server-files-select-all" data-server-files-action="select-all"${busy ? html` disabled` : null}>${
        t('serverFiles.selectAll')}</button>
      <button type="button" class="btn btn-danger server-files-delete-selected" data-server-files-action="delete-selected"${
        busy || this.selected.size === 0 ? html` disabled` : null}>
        <span class="material-symbols-outlined md-16" aria-hidden="true">delete</span>${t('serverFiles.deleteSelected')}
      </button>`;
  }

  private renderRows(busy: boolean): SafeHtml {
    if (this.files.length === 0) {
      if (this.loading) return html`<p class="settings-group-empty">${t('common.loading')}</p>`;
      if (this.failed || !this.loaded) return html``;
      return html`<p class="settings-group-empty">${t(this.query ? 'serverFiles.noMatch' : 'serverFiles.empty')}</p>`;
    }
    const baseUrl = this.context?.client.getHttpBaseUrl() ?? '';
    return html`${this.files.map((file) => {
      const url = resolveAttachmentUrl(file.url, baseUrl);
      const selected = this.selected.has(file.id);
      const media = file.kind === 'image' && url
        ? html`<img class="server-file-thumb" src="${url}" alt="" loading="lazy">`
        : html`<span class="server-file-thumb server-file-thumb--icon"><span class="material-symbols-outlined md-20" aria-hidden="true">${
          fileIconName(file.kind, file.mimeType, file.originalName)}</span></span>`;
      const control = this.selecting
        ? html`<button type="button" class="btn-icon server-file-pick" data-server-files-action="toggle" data-file-id="${file.id}"
            aria-pressed="${selected}" aria-label="${t('serverFiles.selectFile', { name: file.originalName })}"${this.deleting ? html` disabled` : null}>
            <span class="material-symbols-outlined md-20" aria-hidden="true">${selected ? 'check_circle' : 'radio_button_unchecked'}</span>
          </button>`
        : html`<button type="button" class="btn btn-secondary" data-server-files-action="download" data-file-id="${file.id}"
            aria-label="${t('common.download')}: ${file.originalName}" data-tooltip="${t('common.download')}"${url ? null : html` disabled`}>
            <span class="material-symbols-outlined md-16" aria-hidden="true">download</span>
          </button>
          <button type="button" class="btn btn-secondary server-file-delete" data-server-files-action="delete" data-file-id="${file.id}"
            aria-label="${t('serverFiles.deleteLabel', { name: file.originalName })}" data-tooltip="${t('serverFiles.delete')}"${busy ? html` disabled` : null}>
            <span class="material-symbols-outlined md-16" aria-hidden="true">delete</span>
          </button>`;
      return html`<div role="listitem" class="server-file${selected ? ' is-selected' : ''}${this.selecting ? ' is-selecting' : ''}" data-server-file="${file.id}">${
        renderSettingsCard({
          item: true, media, title: file.originalName,
          badges: file.nextToRemove ? html`<span class="server-file-next">${t('serverFiles.nextToRemove')}</span>` : null,
          description: t('serverFiles.meta', {
            size: formatBytes(file.sizeBytes), uploader: file.uploaderName || t('serverFiles.unknownUploader'),
            channel: file.channelName, date: formatDate(file.createdAt),
          }),
          control,
        })}</div>`;
    })}`;
  }

  private renderFooter(busy: boolean): SafeHtml {
    if (this.failed) {
      return html`<button type="button" class="btn btn-secondary" data-server-files-action="retry"${busy ? html` disabled` : null}>
        <span class="material-symbols-outlined md-16" aria-hidden="true">refresh</span>${t('serverFiles.retry')}</button>`;
    }
    if (!this.next) return html``;
    return html`<button type="button" class="btn btn-secondary" data-server-files-action="more"${busy ? html` disabled` : null}>
      ${this.loading && this.files.length > 0 ? t('common.loading') : t('serverFiles.loadMore')}</button>`;
  }
}
