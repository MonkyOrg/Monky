import { escapeHtml } from '../utils/html';
import { resolveImageUrl } from '../utils/avatar';
import { t } from '../i18n';
import { PHONE_PAGE_QUERY } from '../utils/viewport';
import {
  resolveBotCarouselPresentation,
  type BotCarouselPresentation,
} from '@monky/shared';

/** A slide: an image the server stores, resolved against it, or a preview the app already holds. */
function source(url: string, baseUrl: string): string {
  return resolveImageUrl(url, baseUrl) ?? '';
}

interface CarouselFrameOptions {
  count: number;
  /** Markup of one `.image-carousel-slide`; `inert` goes in its tag, so Tab skips the slides out of sight. */
  slide(index: number, inert: '' | 'inert'): string;
  label?: string;
  className?: string;
  /** Extra controls over the slides, such as an editor's toolbar. */
  controls?: string;
  index?: number;
}

/** The frame every carousel shares: sliding track, arrows and dots. `moveImageCarousel` drives it. */
export function renderCarouselFrame({
  count, slide, label = t('community.images'), className = '', controls = '', index = 0,
}: CarouselFrameOptions): string {
  if (count === 0) return '';
  const selected = Math.min(count - 1, Math.max(0, index));
  const slides = Array.from({ length: count }, (_, position) => slide(position, position === selected ? '' : 'inert')).join('');
  return `<section class="image-carousel${className ? ` ${className}` : ''}" data-image-carousel data-carousel-index="${selected}"
    aria-label="${escapeHtml(label)}">
    <div class="image-carousel-track"${selected > 0 ? ` style="transform:translateX(${-100 * selected}%)"` : ''}>${slides}</div>
    ${controls}
    ${count > 1 ? `<button type="button" class="image-carousel-arrow image-carousel-arrow--previous"
      data-carousel-move="-1" aria-label="${escapeHtml(t('community.previous'))}"><span class="material-symbols-outlined" aria-hidden="true">chevron_left</span></button>
      <button type="button" class="image-carousel-arrow image-carousel-arrow--next"
      data-carousel-move="1" aria-label="${escapeHtml(t('community.next'))}"><span class="material-symbols-outlined" aria-hidden="true">chevron_right</span></button>
      <div class="image-carousel-dots" role="group" aria-label="${escapeHtml(label)}">${Array.from({ length: count }, (_, position) =>
        `<button type="button" class="image-carousel-dot${position === selected ? ' is-active' : ''}" data-carousel-index="${position}"
          aria-label="${escapeHtml(t('community.imagePosition', { current: position + 1, total: count }))}"
          aria-current="${position === selected ? 'true' : 'false'}"></button>`).join('')}</div>` : ''}
  </section>`;
}

function renderCarousel(
  urls: string[],
  baseUrl: string,
  label: string,
  className = '',
  controls = '',
  index = 0,
  presentation?: BotCarouselPresentation,
): string {
  return renderCarouselFrame({
    count: urls.length, label, controls, index,
    className: [className, presentation ? imageCarouselPresentationClass(presentation) : ''].filter(Boolean).join(' '),
    slide: (position, inert) => `<img class="image-carousel-slide" src="${escapeHtml(source(urls[position], baseUrl))}"
      alt="${escapeHtml(t('community.imagePosition', { current: position + 1, total: urls.length }))}" loading="lazy" ${inert}>`,
  });
}

export function imageCarouselPresentationClass(presentation?: BotCarouselPresentation): string {
  const resolved = resolveBotCarouselPresentation(presentation);
  return `image-carousel--format-${resolved.format} image-carousel--fit-${resolved.fit} image-carousel--size-${resolved.size}`;
}

export function renderImageCarousel(
  urls: string[],
  baseUrl = '',
  label = t('community.images'),
  presentation?: BotCarouselPresentation,
): string {
  return renderCarousel(urls, baseUrl, label, '', '', 0, presentation);
}

export function renderImageDropzone(disabled = false, presentation?: BotCarouselPresentation): string {
  const presentationClass = imageCarouselPresentationClass(presentation);
  const phone = window.matchMedia(PHONE_PAGE_QUERY).matches;
  return `<button type="button" class="image-carousel-dropzone ${presentationClass}" data-carousel-dropzone data-carousel-edit="add"
    ${disabled ? 'disabled' : ''}>
    <span class="material-symbols-outlined" aria-hidden="true">add_photo_alternate</span>
    <strong>${escapeHtml(t(phone ? 'poll.addImage' : 'community.imageDropTitle'))}</strong>
    <span>${escapeHtml(t('community.imageDropHint'))}</span>
  </button>`;
}

interface ImageCarouselEditorOptions {
  label: string;
  addLabel: string;
  removeLabel: string;
  moveBackLabel: string;
  moveForwardLabel: string;
  adjustLabel?: string;
  disabled?: boolean;
  addDisabled?: boolean;
  initialIndex?: number;
  presentation?: BotCarouselPresentation;
}

export function renderImageCarouselEditor(
  urls: string[],
  options: ImageCarouselEditorOptions,
): string {
  if (urls.length === 0) return '';
  const disabled = options.disabled ? 'disabled' : '';
  const controls = `<div class="image-carousel-editor-toolbar">
    <button type="button" class="image-carousel-editor-add" data-carousel-edit="add"
      ${options.disabled || options.addDisabled ? 'disabled' : ''}>
      <span class="material-symbols-outlined md-18" aria-hidden="true">add_photo_alternate</span>${escapeHtml(options.addLabel)}</button>
    <div class="image-carousel-editor-actions">
      ${options.adjustLabel ? `<button type="button" data-carousel-edit="adjust"
        aria-label="${escapeHtml(options.adjustLabel)}" ${disabled}>
        <span class="material-symbols-outlined md-18" aria-hidden="true">crop_free</span></button>` : ''}
      <button type="button" data-carousel-edit="back" data-carousel-edit-disabled="${!!options.disabled}"
        aria-label="${escapeHtml(options.moveBackLabel)}" ${options.disabled || !options.initialIndex ? 'disabled' : ''}>
        <span class="material-symbols-outlined md-18" aria-hidden="true">arrow_back</span></button>
      <button type="button" data-carousel-edit="forward" data-carousel-edit-disabled="${!!options.disabled}"
        aria-label="${escapeHtml(options.moveForwardLabel)}"
        ${options.disabled || (options.initialIndex ?? 0) >= urls.length - 1 ? 'disabled' : ''}>
        <span class="material-symbols-outlined md-18" aria-hidden="true">arrow_forward</span></button>
      <button type="button" data-carousel-edit="remove" aria-label="${escapeHtml(options.removeLabel)}" ${disabled}>
        <span class="material-symbols-outlined md-18" aria-hidden="true">delete</span></button>
    </div>
  </div>`;
  return renderCarousel(
    urls, '', options.label, 'image-carousel--editor', controls, options.initialIndex, options.presentation,
  );
}

export function imageCarouselNavigationButton(target: EventTarget | null): HTMLButtonElement | null {
  return target instanceof Element
    ? target.closest<HTMLButtonElement>('button[data-carousel-move],button[data-carousel-index]:not([data-carousel-edit])')
    : null;
}

/**
 * Applies an editor's remove, back or forward to the images it shows, at `index`.
 * Returns the image to show next, or null when nothing moved.
 */
export function editCarouselList<T>(images: T[], index: number, action: string | undefined): number | null {
  if (action === 'remove') {
    images.splice(index, 1);
    return Math.min(index, Math.max(0, images.length - 1));
  }
  const target = index + (action === 'back' ? -1 : action === 'forward' ? 1 : 0);
  if (target === index || target < 0 || target >= images.length) return null;
  [images[index], images[target]] = [images[target], images[index]];
  return target;
}

/**
 * Lets image files be dropped on the drop zones inside `root`: a drag over one is
 * highlighted, and a drop hands its files to `drop` instead of the browser.
 */
export function bindImageDropzone(
  root: HTMLElement,
  signal: AbortSignal,
  options: { disabled?: () => boolean; drop: (files: FileList) => void },
): void {
  const dropzone = (event: Event): HTMLElement | null => event.target instanceof Element
    ? event.target.closest<HTMLElement>('[data-carousel-dropzone]') : null;
  root.addEventListener('dragover', event => {
    const zone = dropzone(event);
    if (!zone || options.disabled?.()) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    zone.classList.add('is-dragging');
  }, { signal });
  root.addEventListener('dragleave', event => {
    const zone = dropzone(event);
    if (zone && !(event.relatedTarget instanceof Node && zone.contains(event.relatedTarget))) {
      zone.classList.remove('is-dragging');
    }
  }, { signal });
  root.addEventListener('drop', event => {
    const zone = dropzone(event);
    if (!zone || options.disabled?.()) return;
    event.preventDefault();
    zone.classList.remove('is-dragging');
    const files = event.dataTransfer?.files;
    if (files?.length) options.drop(files);
  }, { signal });
}

export function moveImageCarousel(button: HTMLButtonElement): boolean {
  const carousel = button.closest<HTMLElement>('[data-image-carousel]');
  const movement = Number(button.dataset.carouselMove);
  const requested = Number(button.dataset.carouselIndex);
  if (!carousel || (!Number.isInteger(movement) && !Number.isInteger(requested))) return false;
  const slides = [...carousel.querySelectorAll<HTMLElement>('.image-carousel-slide')];
  if (slides.length < 2) return false;
  const current = Number(carousel.dataset.carouselIndex ?? 0);
  const index = Number.isInteger(requested)
    ? Math.min(slides.length - 1, Math.max(0, requested))
    : (current + movement + slides.length) % slides.length;
  carousel.dataset.carouselIndex = String(index);
  const track = carousel.querySelector<HTMLElement>('.image-carousel-track');
  if (track) track.style.transform = `translateX(${-100 * index}%)`;
  slides.forEach((slide, position) => { slide.inert = position !== index; });
  [...carousel.querySelectorAll<HTMLElement>('.image-carousel-dot')].forEach((dot, dotIndex) => {
    dot.classList.toggle('is-active', dotIndex === index);
    dot.setAttribute('aria-current', dotIndex === index ? 'true' : 'false');
  });
  for (const action of ['back', 'forward'] as const) {
    const control = carousel.querySelector<HTMLButtonElement>(`[data-carousel-edit="${action}"]`);
    if (control && control.dataset.carouselEditDisabled !== 'true') {
      control.disabled = action === 'back' ? index === 0 : index === slides.length - 1;
    }
  }
  return true;
}
