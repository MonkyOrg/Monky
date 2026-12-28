import type { WebContents } from 'electron';
import type { DiscordWebCommand } from '@monky/shared';
import { isRecord } from './ipc/guards';
import { attachDevTools, modifierBits } from './discordWebFrames';

type MouseCommand = Extract<DiscordWebCommand, { action: 'mouse' }>;
type DragType = 'dragEnter' | 'dragOver' | 'drop' | 'dragCancel';

interface Drag { data: Record<string, unknown>; entered: boolean }

/**
 * Lets a person drag things within the page, such as Discord's servers and
 * folders to reorder them. Electron ends every drag an offscreen page starts
 * the moment it starts (OffScreenWebContentsView::StartDragging), so the page
 * never saw one. DevTools takes the drag before that, as Puppeteer does, and the
 * pointer then carries it over the page and drops it where the person lets go,
 * as Chromium would for a drag in a window of its own.
 */
export class DiscordWebDrags {
  private intercepting = false;
  /** A button is held on the page: a drag the page starts after it was released is dropped. */
  private pressed = false;
  private drag: Drag | null = null;
  /** Drag events wait for the one before them, and the pointer's release waits for the drop. */
  private queue: Promise<void> = Promise.resolve();
  /** The last move queued, while it still waits: a move queued right after it overtakes it. */
  private waitingMove: { overtaken: boolean } | null = null;

  constructor(private readonly contents: WebContents) {
    contents.debugger.on('message', (_event, method: string, params: unknown) => {
      if (method !== 'Input.dragIntercepted' || !isRecord(params) || !isRecord(params.data)) return;
      this.drag = { data: params.data, entered: false };
      if (!this.pressed) this.cancel();
    });
  }

  /** Asks DevTools for the page's drags; before the first press, so the first drag is caught too. */
  watch(): void {
    if (this.intercepting) return;
    try {
      attachDevTools(this.contents);
    } catch (error) {
      console.warn('[Discord web] Could not carry drags.', error instanceof Error ? error.message : error);
      return;
    }
    this.intercepting = true;
    void this.contents.debugger.sendCommand('Input.setInterceptDrags', { enabled: true }).catch(error => {
      this.intercepting = false;
      console.warn('[Discord web] Could not carry drags.', error instanceof Error ? error.message : error);
    });
  }

  /** DevTools let go of the page: drags are asked for again on the next input. */
  detached(): void {
    this.intercepting = false;
    this.pressed = false;
    this.drag = null;
    this.waitingMove = null;
  }

  /**
   * The pointer, in the page's CSS pixels. Returns whether it went to a drag;
   * otherwise `page` delivers it as usual. Releasing the button drops the drag
   * and then reaches the page, which ends the press it started with.
   */
  input(command: MouseCommand, page: () => void): boolean {
    if (command.type === 'down') this.pressed = true;
    if (command.type === 'up') this.pressed = false;
    const drag = this.drag;
    if (!drag) return false;
    if (command.type === 'move') {
      const entered = drag.entered;
      drag.entered = true;
      // Only a move over the page may be overtaken; the one entering it always goes.
      this.dispatch(drag, entered ? ['dragOver'] : ['dragEnter', 'dragOver'], command, null, entered);
    } else if (command.type === 'up') {
      this.drag = null;
      this.dispatch(drag, drag.entered ? ['dragOver', 'drop'] : ['dragCancel'], command, page);
    } else if (command.type === 'leave') {
      this.drag = null;
      this.dispatch(drag, ['dragCancel'], command);
    } else return false;
    return true;
  }

  /** Ends a drag going on without dropping it (Escape, or Monky no longer showing the page); whether there was one. */
  cancel(): boolean {
    const drag = this.drag;
    if (!drag) return false;
    this.drag = null;
    this.dispatch(drag, ['dragCancel'], null);
    return true;
  }

  private dispatch(drag: Drag, types: readonly DragType[], command: MouseCommand | null, then: (() => void) | null = null,
    move = false): void {
    const waiting = move ? { overtaken: false } : null;
    if (this.waitingMove) this.waitingMove.overtaken = true;
    this.waitingMove = waiting;
    const point = { x: command?.x ?? 0, y: command?.y ?? 0, modifiers: command ? modifierBits(command.modifiers) : 0 };
    this.queue = this.queue
      .then(async () => {
        if (this.waitingMove === waiting) this.waitingMove = null;
        // A move overtaken by the next before it was sent is left out rather than delivered late.
        if (waiting?.overtaken) return;
        for (const type of types) {
          await this.contents.debugger.sendCommand('Input.dispatchDragEvent', { type, ...point, data: drag.data });
        }
      })
      .catch(error => console.warn('[Discord web] Could not carry a drag.', error instanceof Error ? error.message : error))
      .finally(() => { if (then && !this.contents.isDestroyed()) then(); });
  }
}
