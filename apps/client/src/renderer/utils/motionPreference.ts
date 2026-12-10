/**
 * Whether the app moves less: when the system asks for it (prefers-reduced-motion)
 * or when the person chose "Always reduce" in Accessibility. Every animation in
 * code asks here, so the app's own choice reaches all of them, not only the CSS.
 */
type Listener = (reduced: boolean) => void;

let forced = false;
let query: MediaQueryList | null | undefined;
let effective: boolean | undefined;
const listeners = new Set<Listener>();

function systemPreference(): MediaQueryList | null {
  if (query === undefined) {
    query = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    query?.addEventListener('change', notify);
  }
  return query;
}

function notify(): void {
  const reduced = prefersReducedMotion();
  if (reduced === effective) return;
  effective = reduced;
  for (const listener of [...listeners]) listener(reduced);
}

export function prefersReducedMotion(): boolean {
  return forced || !!systemPreference()?.matches;
}

/** The app's own "Always reduce", on top of the system's preference. */
export function setReducedMotionForced(value: boolean): void {
  if (forced === value) return;
  forced = value;
  notify();
}

/** Called each time reduced motion turns on or off, from the system or from the app. */
export function onReducedMotionChange(listener: Listener): () => void {
  effective ??= prefersReducedMotion();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
