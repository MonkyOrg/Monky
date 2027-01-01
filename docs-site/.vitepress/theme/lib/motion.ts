import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

const REDUCED = '(prefers-reduced-motion: reduce)';

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(REDUCED).matches;
}

export const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

/** Maps a slice of the scene (`from`..`to`) to 0..1. */
export const slice = (progress: number, from: number, to: number) => clamp((progress - from) / (to - from));

/**
 * How far the page has scrolled through a tall scene: 0 when its top reaches the
 * top of the window, 1 when its bottom reaches the bottom. Stays at 1, the final
 * state, in the server-rendered HTML and for people who asked for less motion.
 */
export function useSceneProgress(scene: Ref<HTMLElement | null>): Ref<number> {
  const progress = ref(1);
  let frame = 0;
  let query: MediaQueryList | undefined;

  const measure = () => {
    frame = 0;
    const element = scene.value;
    if (!element) return;
    if (query?.matches) {
      progress.value = 1;
      return;
    }
    const { top, height } = element.getBoundingClientRect();
    const travel = height - window.innerHeight;
    progress.value = travel > 0 ? clamp(-top / travel) : 1;
  };
  const schedule = () => { frame ||= requestAnimationFrame(measure); };

  onMounted(() => {
    query = window.matchMedia(REDUCED);
    query.addEventListener('change', schedule);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    measure();
  });
  onBeforeUnmount(() => {
    cancelAnimationFrame(frame);
    query?.removeEventListener('change', schedule);
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
  });
  return progress;
}

/** Whether the element is on screen, to pause whatever nobody is looking at. */
export function useOnScreen(target: Ref<HTMLElement | null>, threshold = 0): Ref<boolean> {
  const visible = ref(false);
  let observer: IntersectionObserver | undefined;
  onMounted(() => {
    if (!target.value) return;
    observer = new IntersectionObserver(([entry]) => { visible.value = entry.isIntersecting; }, { threshold });
    observer.observe(target.value);
  });
  onBeforeUnmount(() => observer?.disconnect());
  return visible;
}

/**
 * Fades in every `[data-reveal]` below the fold as it arrives. Only elements that
 * are still out of sight get hidden, so nothing blinks and the page works without JS.
 */
export function useReveal(root: Ref<HTMLElement | null>): void {
  let observer: IntersectionObserver | undefined;
  onMounted(() => {
    if (!root.value || prefersReducedMotion()) return;
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.remove('mk-hidden');
        observer?.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -12% 0px' });
    for (const element of root.value.querySelectorAll('[data-reveal]')) {
      if (element.getBoundingClientRect().top < window.innerHeight) continue;
      element.classList.add('mk-hidden');
      observer.observe(element);
    }
  });
  onBeforeUnmount(() => observer?.disconnect());
}

export type Draw = (context: CanvasRenderingContext2D, width: number, height: number, seconds: number) => void;

interface CanvasOptions {
  /** Canvas pixels per CSS pixel; defaults to the screen's own, up to 2. */
  scale?: () => number;
  fps?: () => number;
}

/** Animates a canvas while it is on screen; draws a single still frame with reduced motion. */
export function useCanvas(canvas: Ref<HTMLCanvasElement | null>, draw: Draw, options: CanvasOptions = {}): void {
  let frame = 0;
  let last = 0;
  let intersection: IntersectionObserver | undefined;
  let resize: ResizeObserver | undefined;

  const paint = (time: number) => {
    const element = canvas.value;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    if (!width || !height) return;
    const scale = options.scale?.() ?? Math.min(window.devicePixelRatio, 2);
    const pixelWidth = Math.max(1, Math.round(width * scale));
    const pixelHeight = Math.max(1, Math.round(height * scale));
    if (element.width !== pixelWidth) element.width = pixelWidth;
    if (element.height !== pixelHeight) element.height = pixelHeight;
    context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
    context.clearRect(0, 0, width, height);
    draw(context, width, height, time / 1000);
  };
  const loop = (time: number) => {
    frame = requestAnimationFrame(loop);
    const fps = options.fps?.();
    if (fps && time - last < 1000 / fps - 2) return;
    last = time;
    paint(time);
  };

  onMounted(() => {
    if (!canvas.value) return;
    if (prefersReducedMotion()) {
      resize = new ResizeObserver(() => paint(4000));
      resize.observe(canvas.value);
      return;
    }
    intersection = new IntersectionObserver(([entry]) => {
      cancelAnimationFrame(frame);
      if (entry.isIntersecting) frame = requestAnimationFrame(loop);
    });
    intersection.observe(canvas.value);
  });
  onBeforeUnmount(() => {
    cancelAnimationFrame(frame);
    intersection?.disconnect();
    resize?.disconnect();
  });
}
