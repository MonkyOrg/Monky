import { LIMITS, type AttachmentMeta } from '@monky/shared';
import type { UnsentFiles, UploadHandle } from '@monky/client-core';
import { getLanguage, t } from '../../i18n';
import { fileIconName, formatBytes, isAudioFile } from '../../utils/attachment';
import { errorMessage, reportError } from '../../utils/feedback';
import { html, type SafeHtml } from '../../utils/html';
import { preserveViewState } from '../../utils/preserveViewState';
import { smoothScrollTo } from '../../utils/scroll';
import { setSurfaceVisible } from '../../utils/surfaceVisibility';
import { initializeCustomMediaPlayers } from '../../utils/videoPlayer';
import { downloadLightboxFile, lightboxModal } from '../LightboxModal';

/** Sends a picked file right away, reporting progress from 0 to 1. */
export type TrayUpload = (file: File, progress: (fraction: number) => void) => UploadHandle;

export interface AttachmentTrayOptions {
  /** Most files one message carries. */
  maxFiles: number;
  /** Largest file accepted, in bytes; 0 or less accepts any size. Read whenever files arrive. */
  maxBytes(): number;
  /** Explains why `files`, refused together, are over `limit`. */
  tooLarge(files: readonly File[], limit: number): string;
  /** Explains that a message carries at most `max` files. */
  tooMany(max: number): string;
  /**
   * Uploads each file as soon as it is picked, as server channels do. Without
   * it the files wait in the tray until the message goes out (direct messages).
   */
  upload?: TrayUpload;
  /** The tray steps aside without losing its files, e.g. while a sent message is being edited. */
  hidden?(): boolean;
  /** The files or their uploads changed: the send button may change with them. */
  onChange?(): void;
}

/** `refused`: over the size limit, kept in sight but never sent. `failed`: its upload did not go through. */
type TrayStatus = 'staged' | 'uploading' | 'done' | 'failed' | 'refused';

/** How a file shows: the photo itself, a video or audio that plays right there, or a plain card. */
type TrayPreview = 'image' | 'video' | 'audio' | 'none';

interface TrayFile {
  id: string;
  file: File;
  /** `none` also for refused files and for formats that turned out not to open here. */
  preview: TrayPreview;
  previewUrl: string | null;
  /** The file's place in the row, built once: taking a video or audio out of the page would stop it. */
  element: HTMLElement | null;
  status: TrayStatus;
  progress: number;
  meta?: AttachmentMeta;
  /** When the server finished storing it. */
  storedAt?: number;
  handle?: UploadHandle;
  /** The size limit a refused file is over. */
  limit?: number;
  /** Why the upload failed. */
  failure?: string;
}

/** The server lets go of a file no message used after a while: past this, coming back sends it again. */
const RENEW_AFTER_MS = LIMITS.ATTACHMENT_PENDING_TTL_MS / 2;

/** Ids are unique across trays, since files move from one to another. */
let sequence = 0;

/**
 * The files of one unsent message. They outlive the tray showing them: leaving
 * the channel and coming back finds them there, and uploads go on meanwhile.
 */
export class TrayFiles implements UnsentFiles {
  public readonly items: TrayFile[] = [];
  /** The tray on screen with these files, if any. */
  public tray: AttachmentTray | null = null;

  public release(item: TrayFile): void {
    this.tray?.letGo(item);
    item.handle?.cancel();
    item.element?.querySelector<HTMLMediaElement>('video, audio')?.pause();
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }

  public clear(): void {
    if (this.items.length === 0) return;
    for (const item of this.items.splice(0)) this.release(item);
    this.tray?.changed();
  }

  public upload(item: TrayFile, upload: TrayUpload): void {
    item.status = 'uploading';
    item.progress = 0;
    item.meta = undefined;
    item.handle = upload(item.file, (fraction) => {
      item.progress = fraction;
      this.tray?.renderProgress(item);
    });
    item.handle.promise.then((meta) => {
      if (!this.items.includes(item)) return;
      item.status = 'done';
      item.meta = meta;
      item.storedAt = Date.now();
      item.handle = undefined;
      this.tray?.changed();
    }, (error: unknown) => {
      // A cancelled upload already left the tray.
      if (!this.items.includes(item)) return;
      item.status = 'failed';
      item.failure = errorMessage(error, t('upload.failed'));
      item.handle = undefined;
      // Out of sight, the file is found marked on the way back.
      this.tray?.reportFailures();
      this.tray?.changed();
    });
  }
}

/** `"a.txt", "b.txt" e "c.txt"`: file names listed in the app's language. */
export function listFileNames(files: readonly File[]): string {
  return new Intl.ListFormat(getLanguage(), { type: 'conjunction' }).format(files.map((file) => `"${file.name}"`));
}

function buildElement(markup: SafeHtml | string): HTMLElement {
  const holder = document.createElement('div');
  holder.innerHTML = markup.toString();
  return holder.firstElementChild as HTMLElement;
}

/** Breathing room at the ends of the row, as in the stylesheet. */
const STRIP_INSET = 10;

/** Leaves exactly `wanted` in `parent`, never moving the ones already in order. */
function keepChildren(parent: Element, wanted: readonly Element[]): void {
  for (const child of [...parent.children]) if (!wanted.includes(child)) child.remove();
  wanted.forEach((child, index) => {
    if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null);
  });
}

/**
 * Files picked for the next message, shared by server channels and direct
 * messages (R-CHAT-5): one row inside the text box, with photos on show, videos
 * and audio that play right there and other files as cards. When the row does not
 * fit, arrows slide it. It also applies the per-message limits (a file over the
 * size limit stays marked in the tray; the explanation goes to the shared toast)
 * and handles removal and, when the view uploads at once, progress and cancelling.
 */
export class AttachmentTray {
  /** The files kept by the view's own tray (direct messages), or by the channel on screen. */
  private readonly own = new TrayFiles();
  private kept = this.own;
  private element: HTMLElement | null = null;
  private listeners: AbortController | null = null;
  /** Watches the row and its items: a photo only takes its width once decoded. */
  private sizes: ResizeObserver | null = null;
  /** The first of the files that just arrived, kept in sight until the person moves the row. */
  private arrival: TrayFile | null = null;

  constructor(private readonly options: AttachmentTrayOptions) {
    this.own.tray = this;
  }

  private get items(): TrayFile[] {
    return this.kept.items;
  }

  /** Shows the files kept for a channel; the ones shown until now stay with theirs. */
  public open(files: TrayFiles): void {
    if (files === this.kept) return;
    this.leave();
    files.tray?.open(files.tray.own);
    this.kept = files;
    files.tray = this;
    const { upload } = this.options;
    for (const item of files.items) {
      if (upload && item.status === 'done' && Date.now() - (item.storedAt ?? 0) > RENEW_AFTER_MS) files.upload(item, upload);
    }
    this.render();
  }

  /** What plays stops, and each place in the row, bound to this tray, is built again by the next one. */
  private leave(): void {
    this.pausePlayback();
    this.arrival = null;
    for (const item of this.items) {
      if (item.element) this.sizes?.unobserve(item.element);
      item.element = null;
    }
    this.kept.tray = null;
  }

  /** The tray element of the composer on screen; a rebuilt composer brings a new one. */
  public mount(element: HTMLElement | null): void {
    this.unbind();
    this.element = element;
    if (element) this.bind(element);
    this.render();
  }

  /** The files that will go with the message: refused files and failed uploads do not. */
  public get count(): number {
    return this.items.filter((item) => this.goes(item)).length;
  }

  /** Whether an upload is still running: the message has to wait for it. */
  public get uploading(): boolean {
    return this.items.some((item) => item.status === 'uploading');
  }

  /** The files that will go with the message, in order. */
  public files(): File[] {
    return this.items.filter((item) => this.goes(item)).map((item) => item.file);
  }

  /** What the server stored for each finished upload, in order. */
  public uploaded(): AttachmentMeta[] {
    return this.items.flatMap((item) => item.status === 'done' && item.meta ? [item.meta] : []);
  }

  /**
   * Takes files that were picked, pasted or dropped. A file over the size limit
   * stays in the tray, marked, so it is plain what will not go. Whatever one
   * batch breaks is explained together: the toast shows one message at a time.
   */
  public add(files: Iterable<File>): void {
    const limit = this.options.maxBytes();
    const tooLarge: File[] = [];
    const before = this.items.length;
    let added = 0;
    let leftOut = false;
    for (const file of files) {
      if (this.items.length >= this.options.maxFiles) {
        leftOut = true;
        break;
      }
      added++;
      if (limit > 0 && file.size > limit) {
        tooLarge.push(file);
        this.stage(file, limit);
        continue;
      }
      const item = this.stage(file);
      if (this.options.upload) this.kept.upload(item, this.options.upload);
    }
    if (added > 0) {
      this.arrival = this.items[before];
      this.changed();
    }
    const refused = [
      tooLarge.length > 0 ? this.options.tooLarge(tooLarge, limit) : '',
      leftOut ? this.options.tooMany(this.options.maxFiles) : '',
      // The tray shows fewer files that will go than the maximum: the marked ones count until removed.
      leftOut && this.items.some((item) => item.status === 'refused') ? t('chat.attachmentsOverLimitTakeSlots') : '',
    ].filter(Boolean);
    if (refused.length > 0) reportError(refused.join(' '));
  }

  /** Puts back files kept from an earlier visit as they were picked, without checking the limits again. */
  public restore(files: readonly File[]): void {
    for (const file of files) this.stage(file);
    if (files.length > 0) this.changed();
  }

  public remove(id: string): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index < 0) return;
    const [item] = this.items.splice(index, 1);
    this.kept.release(item);
    this.changed();
  }

  /** Forgets every file, cancelling the uploads still running. */
  public clear(): void {
    this.kept.clear();
  }

  public render(): void {
    const tray = this.element;
    if (!tray) return;
    if (this.items.length === 0) {
      setSurfaceVisible(tray, false, 'panel', undefined, () => tray.replaceChildren());
      return;
    }
    const visible = !this.options.hidden?.();
    if (!visible) this.pausePlayback();
    preserveViewState(tray, () => {
      keepChildren(this.strip(tray), this.items.map((item) => this.syncElement(item)));
      setSurfaceVisible(tray, visible, 'panel', 'flex');
    }, {
      scroller: null,
      itemKeys: ['data-tray-item'],
      fallback: () => tray.querySelector<HTMLElement>('[data-tray-remove]'),
    });
    this.settleStrip();
  }

  /** The row holding the files, with the arrows that slide it. */
  private strip(tray: HTMLElement): HTMLElement {
    const current = tray.querySelector<HTMLElement>(':scope > .tray-strip');
    if (current) return current;
    const arrow = (direction: 'previous' | 'next'): SafeHtml => html`<button type="button"
      class="image-carousel-arrow image-carousel-arrow--${direction}" data-tray-slide="${direction}" hidden
      title="${t(`community.${direction}`)}" aria-label="${t(`community.${direction}`)}">
      <span class="material-symbols-outlined md-20" aria-hidden="true">${direction === 'previous' ? 'chevron_left' : 'chevron_right'}</span>
    </button>`;
    const strip = buildElement(html`<div class="tray-strip" role="group" aria-label="${t('chat.attachedFiles')}"></div>`);
    tray.replaceChildren(strip, buildElement(arrow('previous')), buildElement(arrow('next')));
    strip.addEventListener('scroll', () => this.syncArrows());
    this.sizes?.observe(strip);
    return strip;
  }

  private bind(tray: HTMLElement): void {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    this.sizes = new ResizeObserver(() => this.settleStrip());
    for (const { element } of this.items) if (element) this.sizes.observe(element);
    tray.addEventListener('click', (event) => {
      const button = event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-tray-remove], [data-tray-open], [data-tray-slide]') : null;
      if (button?.dataset.trayRemove) this.remove(button.dataset.trayRemove);
      else if (button?.dataset.trayOpen) this.openMedia(button.dataset.trayOpen);
      else if (button?.dataset.traySlide) this.slide(button.dataset.traySlide === 'next');
    }, { signal });
    for (const kind of ['pointerdown', 'wheel', 'keydown'] as const) {
      tray.addEventListener(kind, () => { this.arrival = null; }, { signal, passive: true });
    }
    // One at a time: starting a video or audio stops the one before it.
    tray.addEventListener('play', (event) => this.pausePlayback(event.target), { signal, capture: true });
  }

  private unbind(): void {
    this.listeners?.abort();
    this.listeners = null;
    this.sizes?.disconnect();
    this.sizes = null;
  }

  /** After the row or something in it changed size: what just arrived stays in sight and the arrows follow. */
  private settleStrip(): void {
    const strip = this.element?.querySelector<HTMLElement>('.tray-strip');
    const arrived = this.arrival?.element;
    if (strip && arrived && strip.contains(arrived)) this.slideTo(strip, arrived.offsetLeft - STRIP_INSET);
    this.syncArrows();
  }

  private slideTo(strip: HTMLElement, left: number): void {
    const target = Math.max(0, Math.min(left, strip.scrollWidth - strip.clientWidth));
    if (Math.abs(target - strip.scrollLeft) > 1) smoothScrollTo(strip, { left: target });
  }

  /** Slides to the files out of sight on one side, starting from the first one cut off. */
  private slide(forward: boolean): void {
    const strip = this.element?.querySelector<HTMLElement>('.tray-strip');
    if (!strip) return;
    this.arrival = null;
    const start = strip.scrollLeft;
    const end = start + strip.clientWidth;
    const items = [...strip.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
    if (forward) {
      const cut = items.find((item) => item.offsetLeft + item.offsetWidth > end + 1);
      this.slideTo(strip, cut ? cut.offsetLeft - STRIP_INSET : strip.scrollWidth);
    } else {
      const cut = items.reverse().find((item) => item.offsetLeft < start - 1);
      this.slideTo(strip, cut ? cut.offsetLeft + cut.offsetWidth + STRIP_INSET - strip.clientWidth : 0);
    }
  }

  /** An arrow only shows while a file is cut off on its side: the row's own margin does not count. */
  private syncArrows(): void {
    const strip = this.element?.querySelector<HTMLElement>('.tray-strip');
    const [previous, next] = (['previous', 'next'] as const)
      .map((direction) => this.element?.querySelector<HTMLButtonElement>(`[data-tray-slide="${direction}"]`));
    if (!strip || !previous || !next) return;
    const focused = [previous, next].find((arrow) => arrow === document.activeElement);
    const room = strip.scrollWidth - strip.clientWidth;
    previous.hidden = strip.scrollLeft <= STRIP_INSET;
    next.hidden = strip.scrollLeft >= room - STRIP_INSET;
    if (focused?.hidden) (focused === next ? previous : next).focus({ preventScroll: true });
  }

  /** The view is gone: its own files go with it, a channel's stay with the channel. A later `open` brings the tray back. */
  public destroy(): void {
    this.unbind();
    this.element = null;
    this.leave();
    this.own.clear();
    this.kept = this.own;
    this.own.tray = this;
  }

  /** Adds a file to the tray; one over `refusedOver` bytes is kept marked, with no preview, and never sent. */
  private stage(file: File, refusedOver?: number): TrayFile {
    const refused = refusedOver !== undefined;
    const item: TrayFile = {
      id: `tray-${++sequence}`,
      file,
      preview: 'none',
      previewUrl: null,
      element: null,
      status: refused ? 'refused' : 'staged',
      progress: 0,
      limit: refusedOver,
    };
    // Decoding a file over the limit for a preview is not worth it.
    const kind: TrayPreview | null = isAudioFile(file.type, file.name) ? 'audio'
      : file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : null;
    if (!refused && kind) {
      item.preview = kind;
      item.previewUrl = URL.createObjectURL(file);
    }
    this.items.push(item);
    return item;
  }

  /** The photo itself, or a small player holding the video or audio. */
  private createPreview(item: TrayFile): HTMLElement {
    const media = document.createElement(item.preview === 'image' ? 'img' : item.preview === 'video' ? 'video' : 'audio');
    // A format this device can't open (HEIC, some MKV) is still sent, as a plain card.
    media.addEventListener('error', () => {
      // The file may have left, or be on show somewhere else by now.
      if (!this.items.includes(item) || !item.element?.contains(media)) return;
      item.preview = 'none';
      item.element = null;
      this.render();
    }, { once: true });
    if (media instanceof HTMLImageElement) {
      media.alt = '';
      media.draggable = false;
    } else media.preload = 'metadata';
    media.className = item.preview === 'audio' ? 'chat-attachment-audio' : 'tray-media-preview';
    media.src = item.previewUrl ?? '';
    if (media instanceof HTMLImageElement) return media;
    const player = document.createElement('div');
    player.className = `tray-player chat-media-preview chat-${item.preview}-player`;
    player.append(media);
    return player;
  }

  /** The place of `item` in the row, with its state up to date. */
  private syncElement(item: TrayFile): HTMLElement {
    if (item.element) {
      item.element.querySelector('.tray-info')?.replaceWith(buildElement(this.renderInfo(item)));
    } else {
      item.element = buildElement(item.preview === 'image' || item.preview === 'video' ? this.renderMedia(item) : this.renderFile(item));
      item.element.querySelector('[data-tray-preview]')?.replaceWith(this.createPreview(item));
      initializeCustomMediaPlayers(item.element);
      this.sizes?.observe(item.element);
    }
    item.element.classList.toggle('is-error', item.status === 'failed' || item.status === 'refused');
    return item.element;
  }

  /** Stops what plays in the tray, other than `except`. */
  private pausePlayback(except?: EventTarget | null): void {
    for (const item of this.items) {
      const media = item.element?.querySelector<HTMLMediaElement>('video, audio');
      if (media && media !== except) media.pause();
    }
  }

  /** The photos and videos, in order: what opens large. */
  private media(): TrayFile[] {
    return this.items.filter((item) => item.preview === 'image' || item.preview === 'video');
  }

  /** Opens a photo or video large, with the other photos and videos one step away. */
  private openMedia(id: string): void {
    const media = this.media();
    // The viewer carries a playing video on, at the same point and volume.
    this.pausePlayback(this.items.find((item) => item.id === id)?.element?.querySelector('video'));
    lightboxModal.open(media.map(({ file, previewUrl, preview, element }) => ({
      kind: preview === 'video' ? 'video' : 'image',
      url: previewUrl ?? '',
      fileName: file.name,
      senderName: '',
      timestamp: '',
      local: true,
      source: preview === 'video' ? element ?? undefined : undefined,
    })), media.findIndex((item) => item.id === id), downloadLightboxFile);
  }

  private goes(item: TrayFile): boolean {
    return item.status !== 'refused' && item.status !== 'failed';
  }

  /**
   * Uploads fail one by one, often together (the server's storage is full):
   * each report covers every failed file still in the tray, so a later one
   * does not hide an earlier one in the single toast.
   */
  public reportFailures(): void {
    const failed = this.items.filter((item) => item.status === 'failed');
    const [first] = failed;
    if (!first) return;
    const reason = [...new Set(failed.map((item) => item.failure ?? t('upload.failed')))].join('; ');
    reportError(failed.length === 1
      ? t('chat.attachmentUploadFailed', { name: first.file.name, reason })
      : t('chat.attachmentsUploadFailed', { names: listFileNames(failed.map((item) => item.file)), reason }));
  }

  /** `item` is leaving for good. */
  public letGo(item: TrayFile): void {
    if (this.arrival === item) this.arrival = null;
    if (item.element) this.sizes?.unobserve(item.element);
  }

  public changed(): void {
    this.render();
    this.options.onChange?.();
  }

  public renderProgress(item: TrayFile): void {
    const percent = Math.round(item.progress * 100);
    const bar = this.element?.querySelector<HTMLElement>(`[data-tray-progress="${CSS.escape(item.id)}"]`);
    if (bar) bar.style.width = `${percent}%`;
    const label = this.element?.querySelector<HTMLElement>(`[data-tray-progress-label="${CSS.escape(item.id)}"]`);
    if (label) label.textContent = `${percent}%`;
  }

  private renderMedia(item: TrayFile): SafeHtml {
    return html`<div class="tray-item tray-media tray-media--${item.preview}" data-tray-item="${item.id}" title="${item.file.name}">
      <span data-tray-preview></span>
      ${item.preview === 'image' ? html`<button type="button" class="tray-media-open" data-tray-open="${item.id}"
        aria-label="${t('chat.viewAttachment', { name: item.file.name })}"></button>` : html`<button type="button" class="tray-media-expand"
        data-tray-open="${item.id}" title="${t('chat.viewAttachment', { name: item.file.name })}" aria-label="${t('chat.viewAttachment', { name: item.file.name })}">
        <span class="material-symbols-outlined md-16" aria-hidden="true">open_in_full</span>
      </button>`}
      ${this.renderInfo(item)}
      ${this.renderRemove(item)}
    </div>`;
  }

  private renderFile(item: TrayFile): SafeHtml {
    const { name, type } = item.file;
    const kind = type.startsWith('image/') ? 'image' : type.startsWith('video/') ? 'video' : 'file';
    const audio = item.preview === 'audio';
    return html`<div class="tray-item tray-file${audio ? ' tray-file--audio' : ''}" data-tray-item="${item.id}" title="${name}">
      ${audio ? '' : html`<span class="material-symbols-outlined md-22 tray-thumb-icon" aria-hidden="true">${fileIconName(kind, type, name)}</span>`}
      ${this.renderInfo(item)}
      ${this.renderRemove(item)}
      ${audio ? html`<span data-tray-preview></span>` : ''}
    </div>`;
  }

  private renderInfo(item: TrayFile): SafeHtml {
    const percent = Math.round(item.progress * 100);
    const status = item.status === 'uploading'
      ? html`<div class="tray-progress"><div class="tray-progress-bar" data-tray-progress="${item.id}" style="width: ${percent}%;"></div></div>
        <span class="tray-status" data-tray-progress-label="${item.id}">${percent}%</span>`
      : item.status === 'refused' ? html`<span class="tray-status tray-error">${t('chat.attachmentOverLimit', { size: formatBytes(item.limit ?? 0) })}</span>`
        : item.status === 'failed' ? html`<span class="tray-status tray-error">${t('common.error')}</span>`
          : item.status === 'done' ? html`<span class="tray-status tray-done">${t('common.done')}</span>` : '';
    return html`<div class="tray-info">
      <span class="tray-name">${item.file.name}</span>
      <div class="tray-sub"><span class="tray-size">${formatBytes(item.file.size)}</span>${status}</div>
    </div>`;
  }

  private renderRemove(item: TrayFile): SafeHtml {
    return html`<button type="button" class="tray-remove" data-tray-remove="${item.id}" title="${t('common.remove')}" aria-label="${t('common.remove')}">
      <span class="material-symbols-outlined md-18" aria-hidden="true">close</span>
    </button>`;
  }
}
