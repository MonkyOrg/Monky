import { appEvents } from '../../core/EventBus';
import { t } from '../../i18n';
import { settingsStore } from '../../stores/settingsStore';
import { onPrimaryPress, followPointerReorder } from '../../utils/pointerReorder';
import { motionDuration, reducedMotion } from '../../utils/surfaceMotion';
import {
  activeFocusLayout, clampShare, FLOAT_SHARE, hasMainTile, MAIN_SHARE, nearestCorner, screenFirst, swapTiles,
  type FloatCorner, type FocusLayout, type ShareRange,
} from '../../utils/focusLayout';
import { FocusedStackGrid } from './FocusedStackGrid';
import { stageTileKey } from './stageTiles';

/** Where a press belongs to the tile's own controls, or pans a zoomed picture, instead of dragging the tile. */
const NOT_A_HANDLE = 'button, a, input, .stage-card-controls, .stage-viewers, .is-zoomed, [data-bot-screen-slot]';
const SHARE_STEP = 0.02;

export interface StageFocusLayoutHost {
  /** The focused tiles, main one first. */
  keys(): readonly string[];
  reorder(keys: readonly string[]): void;
  /** The tiles moved or changed size: whatever is drawn over them has to follow. */
  moved(): void;
}

/** The one thing the handle resizes in each layout that has a main tile. */
interface HandleKind {
  readonly range: ShareRange;
  readonly share: 'stageFocusMainShare' | 'stageFocusFloatShare';
  readonly label: 'stage.layoutDivider' | 'stage.layoutFloatSize';
}
const DIVIDER: HandleKind = { range: MAIN_SHARE, share: 'stageFocusMainShare', label: 'stage.layoutDivider' };
const FLOAT_SIZE: HandleKind = { range: FLOAT_SHARE, share: 'stageFocusFloatShare', label: 'stage.layoutFloatSize' };

/**
 * Arranges the focused tiles in the layout this viewer picked, and lets them
 * rearrange it by hand: drag a tile onto another to swap them, a floating one
 * to any corner, and the handle to change how much room each side takes.
 */
export class StageFocusLayout {
  private readonly grid = new FocusedStackGrid();
  private stack: HTMLElement | null = null;
  private handle: HTMLElement | null = null;
  private binding: AbortController | null = null;
  private drag: AbortController | null = null;
  private resize: ResizeObserver | null = null;
  private animations: Animation[] = [];

  constructor(private readonly host: StageFocusLayoutHost) {}

  /** The layout in use, which is the automatic one while the chosen one does not fit. */
  get active(): FocusLayout {
    return activeFocusLayout(settingsStore.stageFocusLayout, this.host.keys());
  }

  /** Follows the focused tiles after a render; null when the stage left focus. */
  sync(stack: HTMLElement | null): void {
    if (this.stack !== stack) {
      this.release();
      if (stack) this.bind(stack);
    }
    this.apply();
  }

  choose(layout: FocusLayout): void {
    this.animate(() => {
      const keys = this.host.keys();
      settingsStore.stageFocusLayout = layout;
      settingsStore.save();
      const order = this.active === 'floating' ? screenFirst(keys, stageTileKey.isScreen) : keys;
      if (order[0] !== keys[0]) this.host.reorder(order);
    });
  }

  chooseCorner(corner: FloatCorner): void {
    this.animate(() => {
      settingsStore.stageFocusFloatCorner = corner;
      settingsStore.save();
    });
  }

  /** Where newly focused tiles go: at the end, except a screen joining cameras on a floating stage, which goes behind them. */
  arrange(keys: string[]): string[] {
    const current = this.host.keys();
    const screenJoins = current.length > 0 && keys.some(key => stageTileKey.isScreen(key) && !current.includes(key));
    return screenJoins && activeFocusLayout(settingsStore.stageFocusLayout, keys) === 'floating'
      ? screenFirst(keys, stageTileKey.isScreen) : keys;
  }

  /** Makes a tile the main one, picking a layout that has a main one when the current does not. */
  promote(key: string): void {
    const keys = this.host.keys();
    if (!keys.includes(key)) return;
    this.animate(() => {
      if (!hasMainTile(this.active)) {
        settingsStore.stageFocusLayout = 'side';
        settingsStore.save();
      }
      if (keys[0] !== key) this.host.reorder(swapTiles(keys, key, keys[0]));
    });
  }

  release(): void {
    this.drag?.abort();
    this.drag = null;
    this.binding?.abort();
    this.binding = null;
    this.resize?.disconnect();
    this.resize = null;
    this.settle();
    this.handle?.remove();
    this.handle = null;
    this.grid.release();
    this.stack = null;
  }

  private bind(stack: HTMLElement): void {
    this.stack = stack;
    this.binding = new AbortController();
    const { signal } = this.binding;
    onPrimaryPress(stack, press => this.startTileDrag(stack, press), { signal });
    stack.addEventListener('click', event => {
      const key = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-promote-key]')?.dataset.promoteKey : undefined;
      if (key) this.promote(key);
    }, { signal });
    signal.addEventListener('abort', appEvents.on('settings.updated', () => this.apply()), { once: true });
    this.resize = new ResizeObserver(() => this.placeHandle());
  }

  private tiles(): HTMLElement[] {
    return this.stack ? [...this.stack.querySelectorAll<HTMLElement>(':scope > .stage-focused-main')] : [];
  }

  private apply(): void {
    const { stack } = this;
    if (!stack) return;
    const tiles = this.tiles();
    const layout = this.active;
    this.grid.sync(stack, tiles.length, layout);
    const vars = {
      '--stage-main-share': String(settingsStore.stageFocusMainShare),
      '--stage-float-share': String(settingsStore.stageFocusFloatShare),
      '--stage-side-count': String(Math.max(1, tiles.length - 1)),
    };
    for (const [name, value] of Object.entries(vars)) {
      if (stack.style.getPropertyValue(name) !== value) stack.style.setProperty(name, value);
    }
    stack.dataset.floatCorner = settingsStore.stageFocusFloatCorner;
    tiles.forEach((tile, index) => {
      tile.style.setProperty('--stage-side-index', String(Math.max(0, index - 1)));
      this.syncPromote(tile, tiles.length < 2 ? 'stage.layoutNeedsTwo' : index === 0 && hasMainTile(layout) ? 'stage.layoutAlreadyMain' : null);
    });
    this.syncHandle(layout);
    this.resize?.disconnect();
    this.resize?.observe(stack);
    if (this.handle) for (const tile of tiles) this.resize?.observe(tile);
    this.host.moved();
  }

  /** The card menu's option stays in sight when it has nothing to do, saying why. */
  private syncPromote(tile: HTMLElement, reason: 'stage.layoutNeedsTwo' | 'stage.layoutAlreadyMain' | null): void {
    const button = tile.querySelector<HTMLButtonElement>('.stage-promote-btn');
    if (!button) return;
    button.disabled = reason !== null;
    button.title = reason ? t(reason) : '';
  }

  /** One pointer rearranges the stage at a time: a new press ends whatever the last one left. */
  private newDrag(): AbortController {
    this.drag?.abort();
    this.drag = new AbortController();
    return this.drag;
  }

  // ---- Dragging a tile ----

  private startTileDrag(stack: HTMLElement, press: PointerEvent): void {
    if (!(press.target instanceof Element) || press.target.closest(NOT_A_HANDLE)) return;
    const card = press.target.closest<HTMLElement>('.stage-focused-main');
    const key = card?.dataset.tileKey;
    if (!card || !key || this.tiles().length < 2) return;
    const drag = this.newDrag();
    const end = () => {
      card.classList.remove('is-dragging');
      card.style.removeProperty('translate');
      this.markTarget(null);
    };
    followPointerReorder(press, {
      capture: stack,
      signal: drag.signal,
      mouseAtOnce: true,
      onStart: () => {
        this.settle();
        card.classList.add('is-dragging');
      },
      onMove: (x, y) => {
        card.style.translate = `${x - press.clientX}px ${y - press.clientY}px`;
        this.markTarget(this.tileAt(x, y, card));
      },
      onDrop: (x, y) => {
        const target = this.tileAt(x, y, card)?.dataset.tileKey;
        const box = stack.getBoundingClientRect();
        const floats = stack.dataset.focusLayout === 'floating' && card !== stack.firstElementChild;
        this.animate(() => {
          end();
          if (target) this.host.reorder(swapTiles(this.host.keys(), key, target));
          else if (floats) {
            settingsStore.stageFocusFloatCorner = nearestCorner(x, y, box);
            settingsStore.save();
          }
        });
      },
      onCancel: () => this.animate(end),
    });
  }

  /** The tile a drop there would swap with. Behind a floating tile there is only the main one, which it moves over. */
  private tileAt(x: number, y: number, dragged: HTMLElement): HTMLElement | null {
    const tiles = this.tiles();
    const floating = this.stack?.dataset.focusLayout === 'floating';
    return tiles.reverse().find(tile => {
      if (tile === dragged || (floating && tile === this.stack?.firstElementChild)) return false;
      const box = tile.getBoundingClientRect();
      return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    }) ?? null;
  }

  private markTarget(target: HTMLElement | null): void {
    for (const tile of this.tiles()) tile.classList.toggle('is-swap-target', tile === target);
  }

  // ---- The handle between the tiles, or on the floating one's inner corner ----

  private handleKind(layout: FocusLayout): HandleKind | null {
    return layout === 'floating' ? FLOAT_SIZE : hasMainTile(layout) ? DIVIDER : null;
  }

  private syncHandle(layout: FocusLayout): void {
    const kind = this.handleKind(layout);
    const parent = this.stack?.parentElement;
    if (!kind || !parent) {
      this.handle?.remove();
      this.handle = null;
      return;
    }
    const handle = this.handle ?? this.createHandle();
    if (handle.parentElement !== parent) parent.append(handle);
    const { min, max } = kind.range;
    const label = t(kind.label);
    const percent = (share: number) => String(Math.round(share * 100));
    const attributes: Record<string, string> = {
      role: kind === DIVIDER ? 'separator' : 'slider',
      'data-layout': layout,
      'data-corner': settingsStore.stageFocusFloatCorner,
      'aria-orientation': layout === 'side' ? 'vertical' : 'horizontal',
      'aria-label': label,
      title: `${label} · ${t('stage.layoutResetHint')}`,
      'aria-valuemin': percent(min),
      'aria-valuemax': percent(max),
      'aria-valuenow': percent(settingsStore[kind.share]),
      'aria-valuetext': `${percent(settingsStore[kind.share])}%`,
    };
    for (const [name, value] of Object.entries(attributes)) {
      if (handle.getAttribute(name) !== value) handle.setAttribute(name, value);
    }
    this.placeHandle();
  }

  private createHandle(): HTMLElement {
    const handle = document.createElement('div');
    handle.className = 'stage-layout-handle';
    handle.tabIndex = 0;
    const signal = this.binding?.signal;
    onPrimaryPress(handle, press => this.startResize(handle, press), { signal });
    handle.addEventListener('click', event => event.stopPropagation(), { signal });
    handle.addEventListener('dblclick', () => {
      const kind = this.handleKind(this.active);
      if (kind) this.animate(() => this.resizeTo(kind, kind.range.initial, true));
    }, { signal });
    handle.addEventListener('keydown', event => {
      const layout = this.active;
      const kind = this.handleKind(layout);
      if (!kind) return;
      const grow = layout === 'side' ? ['ArrowRight'] : layout === 'bottom' ? ['ArrowDown'] : ['ArrowRight', 'ArrowUp'];
      const shrink = layout === 'side' ? ['ArrowLeft'] : layout === 'bottom' ? ['ArrowUp'] : ['ArrowLeft', 'ArrowDown'];
      const share = settingsStore[kind.share];
      const next = grow.includes(event.key) ? share + SHARE_STEP
        : shrink.includes(event.key) ? share - SHARE_STEP
          : event.key === 'Home' ? kind.range.min
            : event.key === 'End' ? kind.range.max : null;
      if (next === null) return;
      event.preventDefault();
      event.stopPropagation();
      this.resizeTo(kind, next, true);
    }, { signal });
    this.handle = handle;
    return handle;
  }

  private resizeTo(kind: HandleKind, share: number, keep: boolean): void {
    settingsStore[kind.share] = clampShare(Math.round(share * 1000) / 1000, kind.range);
    if (keep) settingsStore.save();
    else this.apply();
  }

  private startResize(handle: HTMLElement, press: PointerEvent): void {
    const { stack } = this;
    const layout = this.active;
    const kind = this.handleKind(layout);
    if (!stack || !kind) return;
    press.preventDefault();
    handle.focus({ preventScroll: true });
    this.settle();
    const drag = this.newDrag();
    const { signal } = drag;
    const start = settingsStore[kind.share];
    const box = stack.getBoundingClientRect();
    const floats = this.tiles().length - 1;
    // A small stage shows the floating tiles wider than their share: the drag goes on from the width in sight.
    const shown = layout === 'floating' ? Math.max(start, (this.tiles()[1]?.offsetWidth ?? 0) / box.width) : start;
    const outward = settingsStore.stageFocusFloatCorner.endsWith('left') ? 1 : -1;
    const travelled = (event: PointerEvent) => layout === 'side' ? (event.clientX - press.clientX) / box.width
      : layout === 'bottom' ? (event.clientY - press.clientY) / box.height
        : outward * (event.clientX - press.clientX) / box.width / Math.max(1, floats);
    let moved = false;
    const finish = (keep: boolean) => {
      drag.abort();
      handle.classList.remove('is-dragging');
      if (!keep) this.resizeTo(kind, start, false);
      else if (moved) settingsStore.save();
    };
    handle.classList.add('is-dragging');
    // Captured, so the drag goes on over a mini-app's page, which would otherwise take the pointer.
    handle.setPointerCapture(press.pointerId);
    handle.addEventListener('pointermove', event => {
      if (event.pointerId !== press.pointerId) return;
      const by = travelled(event);
      if (by === 0 && !moved) return;
      moved = true;
      this.resizeTo(kind, shown + by, false);
    }, { signal });
    handle.addEventListener('pointerup', event => { if (event.pointerId === press.pointerId) finish(true); }, { signal });
    handle.addEventListener('lostpointercapture', () => finish(true), { signal });
    handle.addEventListener('pointercancel', () => finish(false), { signal });
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish(false);
    }, { capture: true, signal });
  }

  private placeHandle(): void {
    const { stack, handle } = this;
    const [main, ...others] = this.tiles();
    const last = others.at(-1);
    if (!stack || !handle?.isConnected || !main || !last) return;
    // Offsets, unlike the boxes on screen, ignore a transition still moving the tiles.
    let left = stack.offsetLeft;
    let top = stack.offsetTop;
    let width = 0;
    let height = 0;
    if (handle.dataset.layout === 'side') {
      left += main.offsetLeft + main.offsetWidth;
      width = Math.max(0, others[0].offsetLeft - main.offsetLeft - main.offsetWidth);
      height = stack.offsetHeight;
    } else if (handle.dataset.layout === 'bottom') {
      top += main.offsetTop + main.offsetHeight;
      width = stack.offsetWidth;
      height = Math.max(0, others[0].offsetTop - main.offsetTop - main.offsetHeight);
    } else {
      const corner = settingsStore.stageFocusFloatCorner;
      left += last.offsetLeft + (corner.endsWith('left') ? last.offsetWidth : 0);
      top += last.offsetTop + (corner.startsWith('top') ? last.offsetHeight : 0);
    }
    Object.assign(handle.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  }

  // ---- Motion ----

  private settle(): void {
    for (const animation of this.animations) animation.cancel();
    this.animations = [];
  }

  /**
   * Runs `update` and slides each tile from where it was. A mini-app's page follows its tile's
   * box on screen instead of moving with it, so with one in focus the tiles change at once.
   */
  private animate(update: () => void): void {
    const before = new Map(this.tiles().map(tile => [tile.dataset.tileKey, tile.getBoundingClientRect()]));
    this.settle();
    update();
    this.apply();
    if (reducedMotion() || this.host.keys().some(key => key.startsWith('miniapp:'))) return;
    const duration = motionDuration('panel');
    for (const tile of this.tiles()) {
      const from = before.get(tile.dataset.tileKey);
      const to = tile.getBoundingClientRect();
      if (!from?.width || !from.height || !to.width || !to.height) continue;
      if (Math.hypot(from.left - to.left, from.top - to.top) < 1 && Math.abs(from.width - to.width) < 1
        && Math.abs(from.height - to.height) < 1) continue;
      this.animations.push(tile.animate([{
        transformOrigin: '0 0',
        transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
      }, { transformOrigin: '0 0', transform: 'none' }], { duration, easing: 'ease-out' }));
    }
  }
}
