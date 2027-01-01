import type { FocusLayout } from '../../utils/focusLayout';

/** The shape most focused tiles show: a share or a camera on its side. */
const TILE_ASPECT = 16 / 9;

/**
 * How many columns let `count` focused tiles show the largest picture in a
 * `width`×`height` stack, each picture fitted inside its cell. A wide stage
 * lines three shares up side by side; a tall one stacks them.
 */
export function focusedGridColumns(count: number, width: number, height: number, gap = 0, aspect = TILE_ASPECT): number {
  if (count <= 1 || width <= 0 || height <= 0) return 1;
  let best = 1;
  let bestSize = -1;
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const cellWidth = (width - gap * (columns - 1)) / columns;
    const cellHeight = (height - gap * (rows - 1)) / rows;
    const pictureWidth = Math.min(cellWidth, cellHeight * aspect);
    if (pictureWidth > bestSize) {
      bestSize = pictureWidth;
      best = columns;
    }
  }
  return best;
}

/**
 * Several focused tiles split the focus area (`--split`), in the layout the
 * viewer picked (`data-focus-layout`). In the automatic one, three or more share
 * it as a grid (`--grid`) whose column count follows the area's size; two keep
 * the side-by-side split, which the compact layouts arrange themselves.
 */
export class FocusedStackGrid {
  private observer: ResizeObserver | null = null;
  private stack: HTMLElement | null = null;

  /** Lays out `stack` for `count` focused tiles; null when the stage left focus. */
  sync(stack: HTMLElement | null, count: number, layout: FocusLayout): void {
    const grid = !!stack && count > 2 && layout === 'auto';
    if (stack) {
      stack.classList.toggle('stage-focused-stack--split', count > 1);
      stack.classList.toggle('stage-focused-stack--grid', grid);
      if (layout === 'auto') stack.removeAttribute('data-focus-layout');
      else stack.dataset.focusLayout = layout;
    }
    if (!grid) {
      stack?.style.removeProperty('--stage-focus-columns');
      this.release();
      return;
    }
    if (this.stack !== stack) {
      this.release();
      this.stack = stack;
      this.observer = new ResizeObserver(() => this.layout());
      this.observer.observe(stack);
    }
    this.layout();
  }

  release(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.stack = null;
  }

  private layout(): void {
    const stack = this.stack;
    if (!stack?.isConnected) return;
    const count = stack.childElementCount;
    const style = getComputedStyle(stack);
    const columns = focusedGridColumns(count, stack.clientWidth, stack.clientHeight,
      Number.parseFloat(style.columnGap) || 0);
    if (stack.style.getPropertyValue('--stage-focus-columns') !== String(columns)) {
      stack.style.setProperty('--stage-focus-columns', String(columns));
    }
  }
}
