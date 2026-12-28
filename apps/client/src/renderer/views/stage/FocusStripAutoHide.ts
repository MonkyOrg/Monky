import { hasOwnedSurface, topModal } from '../../utils/surfaceMotion';

const IDLE = 'data-strip-idle';

/**
 * With tiles in focus, the strip of the other cards gives way to them after a
 * few seconds without input and comes back on the next mouse movement, click,
 * scroll or key on the stage. It stays while the pointer or keyboard focus is
 * on it, or while a menu or dialog is open. A compact layout has its own
 * chrome rules (ImmersiveStageChrome), so the strip stays there.
 */
export class FocusStripAutoHide {
  static HIDE_DELAY_MS = 3000;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly controller = new AbortController();

  constructor(private readonly root: HTMLElement) {
    const { signal } = this.controller;
    const reveal = (): void => this.reveal();
    // Anywhere in the window: the pointer may rest on the chat beside the stage.
    for (const type of ['pointermove', 'pointerdown', 'wheel'] as const) {
      document.addEventListener(type, reveal, { capture: true, passive: true, signal });
    }
    root.addEventListener('keydown', reveal, { capture: true, signal });
    root.addEventListener('focusin', reveal, { signal });
    this.schedule();
  }

  dispose(): void {
    this.controller.abort();
    clearTimeout(this.timer);
    this.root.removeAttribute(IDLE);
  }

  /** Brings the strip back and starts counting again, as after any input. */
  reveal(): void {
    if (this.controller.signal.aborted) return;
    if (this.root.hasAttribute(IDLE)) this.root.removeAttribute(IDLE);
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.hide(), FocusStripAutoHide.HIDE_DELAY_MS);
  }

  private hide(): void {
    const strip = this.root.querySelector<HTMLElement>('.stage-focused-strip');
    // Without a strip there is nothing to hide; the next input starts counting again.
    if (!strip || this.root.closest('.main-layout[data-compact]')) return;
    if (strip.matches(':hover') || strip.contains(document.activeElement) || topModal() || hasOwnedSurface(this.root)) {
      this.schedule();
      return;
    }
    this.root.setAttribute(IDLE, '');
  }
}
