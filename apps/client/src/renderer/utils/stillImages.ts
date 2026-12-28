/**
 * "Animated images: play on hover" (Accessibility). A GIF, an animated WebP or
 * an APNG cannot be paused, so each one is shown as a still copy of its first
 * frame, drawn on a canvas next to it, and the moving image only comes back
 * while it is pointed at or its row has the focus. A canvas displays images
 * from other servers without reading their pixels, so no CORS is needed.
 */
const MAYBE_ANIMATED = /\.(gif|webp|apng)(?:$|[?#])/i;
const SOURCE = 'still-image-source';

let observer: MutationObserver | null = null;
const frames = new Map<HTMLImageElement, { canvas: HTMLCanvasElement; controller: AbortController }>();

function maybeAnimated(image: HTMLImageElement): boolean {
  const src = image.currentSrc || image.src;
  return src.startsWith('data:image/gif') || src.startsWith('data:image/webp') || MAYBE_ANIMATED.test(src)
    || MAYBE_ANIMATED.test(image.alt) || MAYBE_ANIMATED.test(image.title);
}

function play(image: HTMLImageElement, playing: boolean): void {
  const frame = frames.get(image);
  if (!frame) return;
  image.classList.toggle(SOURCE, !playing);
  frame.canvas.hidden = playing;
}

function freeze(image: HTMLImageElement): void {
  if (!observer || frames.has(image) || !image.isConnected || !maybeAnimated(image)) return;
  if (!image.complete) {
    image.addEventListener('load', () => freeze(image), { once: true });
    return;
  }
  // 1×1 placeholders and broken images have nothing to stop.
  if (image.naturalWidth <= 1 || image.naturalHeight <= 1) return;
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d')?.drawImage(image, 0, 0);
  canvas.className = image.className;
  const style = image.getAttribute('style');
  if (style) canvas.setAttribute('style', style);
  canvas.setAttribute('role', 'img');
  if (image.alt) canvas.setAttribute('aria-label', image.alt);
  if (image.title) canvas.title = image.title;
  image.after(canvas);
  const controller = new AbortController();
  const { signal } = controller;
  frames.set(image, { canvas, controller });
  image.classList.add(SOURCE);
  const row = image.parentElement;
  canvas.addEventListener('pointerenter', () => play(image, true), { signal });
  image.addEventListener('pointerleave', () => play(image, false), { signal });
  row?.addEventListener('focusin', () => play(image, true), { signal });
  row?.addEventListener('focusout', () => play(image, false), { signal });
  // A new picture in the same element (an avatar changing) is frozen again.
  image.addEventListener('load', () => { thaw(image); freeze(image); }, { signal });
}

function thaw(image: HTMLImageElement): void {
  const frame = frames.get(image);
  if (!frame) return;
  frame.controller.abort();
  frame.canvas.remove();
  image.classList.remove(SOURCE);
  frames.delete(image);
}

function freezeWithin(root: ParentNode): void {
  if (root instanceof HTMLImageElement) freeze(root);
  for (const image of root.querySelectorAll('img')) freeze(image);
}

/** Turns still images on or off for the whole app, including what is drawn later. */
export function setStillImages(enabled: boolean): void {
  if (enabled === (observer !== null)) return;
  if (!enabled) {
    observer?.disconnect();
    observer = null;
    for (const image of [...frames.keys()]) thaw(image);
    return;
  }
  observer = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) if (node instanceof Element) freezeWithin(node);
      for (const node of record.removedNodes) {
        if (!(node instanceof Element)) continue;
        for (const image of [...frames.keys()]) if (!image.isConnected) thaw(image);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  freezeWithin(document.body);
}
