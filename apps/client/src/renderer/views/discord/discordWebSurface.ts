import type { DiscordWebCommand, DiscordWebFrame } from '@monky/shared';

type Modifier = Extract<DiscordWebCommand, { action: 'mouse' }>['modifiers'][number];
type MouseButton = 'left' | 'middle' | 'right';
type KeyCommand = Extract<DiscordWebCommand, { action: 'key' }>;

const BUTTONS: Record<number, MouseButton> = { 0: 'left', 1: 'middle', 2: 'right' };
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_DISTANCE = 4;
const WHEEL_LINE = 40;
const MAX_WHEEL = 10000;
/** Keys whose DOM name differs from Electron's, and the text some of them type. */
const SPECIAL_KEYS: Record<string, { keyCode: string; text?: string }> = {
  Enter: { keyCode: 'Enter', text: '\r' },
  ' ': { keyCode: 'Space', text: ' ' },
  Backspace: { keyCode: 'Backspace' },
  Tab: { keyCode: 'Tab' },
  Escape: { keyCode: 'Escape' },
  Delete: { keyCode: 'Delete' },
  Insert: { keyCode: 'Insert' },
  Home: { keyCode: 'Home' },
  End: { keyCode: 'End' },
  PageUp: { keyCode: 'PageUp' },
  PageDown: { keyCode: 'PageDown' },
  ArrowUp: { keyCode: 'Up' },
  ArrowDown: { keyCode: 'Down' },
  ArrowLeft: { keyCode: 'Left' },
  ArrowRight: { keyCode: 'Right' },
};

/** Electron's cursor names that differ from CSS; the rest share CSS's name. */
const CURSOR_NAMES: Record<string, string> = { pointer: 'default', hand: 'pointer', nodrop: 'no-drop' };
const CSS_CURSORS = new Set(['default', 'pointer', 'text', 'wait', 'help', 'crosshair', 'move', 'progress', 'cell', 'copy', 'alias',
  'context-menu', 'vertical-text', 'no-drop', 'not-allowed', 'grab', 'grabbing', 'zoom-in', 'zoom-out', 'none', 'col-resize',
  'row-resize', 'all-scroll', 'e-resize', 'n-resize', 'ne-resize', 'nw-resize', 's-resize', 'se-resize', 'sw-resize', 'w-resize',
  'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize']);

export function discordCursor(electronName: string): string {
  const name = CURSOR_NAMES[electronName] ?? electronName;
  return CSS_CURSORS.has(name) ? name : 'default';
}

function clampWheel(value: number): number {
  return Math.max(-MAX_WHEEL, Math.min(MAX_WHEEL, value));
}

function keyModifiers(event: KeyboardEvent): Modifier[] {
  const list: Modifier[] = [];
  if (event.shiftKey) list.push('shift');
  if (event.ctrlKey) list.push('control');
  if (event.altKey) list.push('alt');
  if (event.metaKey) list.push('meta');
  if (event.repeat) list.push('isautorepeat');
  return list;
}

function pointerModifiers(event: PointerEvent | WheelEvent): Modifier[] {
  const list: Modifier[] = [];
  if (event.shiftKey) list.push('shift');
  if (event.ctrlKey) list.push('control');
  if (event.altKey) list.push('alt');
  if (event.metaKey) list.push('meta');
  if (event.buttons & 1) list.push('leftbuttondown');
  if (event.buttons & 2) list.push('rightbuttondown');
  if (event.buttons & 4) list.push('middlebuttondown');
  return list;
}

/** One printable character (letters with accents and emoji included), as the keyboard typed it. */
function typedText(event: KeyboardEvent): string | null {
  if ([...event.key].length !== 1) return null;
  // Control and Meta make shortcuts, except AltGr (Control + Alt on Windows), which types.
  const shortcut = (event.ctrlKey || event.metaKey) && !event.getModifierState('AltGraph');
  return shortcut ? null : event.key;
}

/** The key Electron should press for a shortcut: the physical letter or digit, whatever the layout typed. */
function shortcutKey(event: KeyboardEvent): string {
  const physical = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code);
  return physical ? (physical[1] ?? physical[2]) : event.key.length === 1 ? event.key.toUpperCase() : event.key;
}

/**
 * Draws the hidden Discord page into Monky's canvas and hands the person's
 * pointer and keyboard back to it. The canvas shows the page with its top-left
 * corner at the origin (client CSS px), and a point on the canvas maps back
 * the same way.
 */
export class DiscordWebSurface {
  private readonly backing = document.createElement('canvas');
  private readonly backingContext: CanvasRenderingContext2D | null;
  private origin = { x: 0, y: 0 };
  private painted = false;
  private drawFrame: number | null = null;
  private moveFrame: number | null = null;
  private pendingMove: Extract<DiscordWebCommand, { action: 'mouse' }> | null = null;
  private lastClick = { button: '' as string, time: 0, x: 0, y: 0, count: 0 };
  /** Keys whose press reached Discord, so their release does too. */
  private readonly pressed = new Map<string, string>();
  /** Whether Discord was last told Monky's keyboard is on it. */
  private keyboardOn = false;
  /** Ends with the listeners bind() added. */
  private bound: AbortSignal | null = null;

  /** Files dropped on the canvas go to `drop`. */
  constructor(private readonly canvas: HTMLCanvasElement,
    private readonly send: (command: DiscordWebCommand) => void,
    private readonly drop: (drop: { x: number; y: number; files: File[] }) => void,
    private readonly onFirstPaint: () => void) {
    this.backingContext = this.backing.getContext('2d');
  }

  /** Where the page's top-left corner sits in the window. */
  setOrigin(x: number, y: number): void {
    if (this.origin.x === x && this.origin.y === y) return;
    this.origin = { x, y };
    this.scheduleDraw();
  }

  frame(frame: DiscordWebFrame): void {
    const context = this.backingContext;
    if (!context || frame.pixels.length !== frame.patchWidth * frame.patchHeight * 4) return;
    if (this.backing.width !== frame.width || this.backing.height !== frame.height) {
      this.backing.width = frame.width;
      this.backing.height = frame.height;
    }
    const image = new ImageData(frame.patchWidth, frame.patchHeight);
    image.data.set(frame.pixels);
    // BGRA to RGBA, four bytes at a time.
    const pixels = new Uint32Array(image.data.buffer);
    for (let index = 0; index < pixels.length; index++) {
      const value = pixels[index];
      pixels[index] = (value & 0xff00ff00) | ((value & 0xff) << 16) | ((value >>> 16) & 0xff);
    }
    context.putImageData(image, frame.x, frame.y);
    if (!this.painted) {
      this.painted = true;
      this.onFirstPaint();
    }
    this.scheduleDraw();
  }

  cursor(electronName: string): void {
    const cursor = discordCursor(electronName);
    if (this.canvas.style.cursor !== cursor) this.canvas.style.cursor = cursor;
  }

  /** Forgets the page's picture, for a page that closed. */
  reset(): void {
    this.backing.width = 0;
    this.backing.height = 0;
    this.painted = false;
    this.pressed.clear();
    this.keyboardOn = false;
    this.pendingMove = null;
    this.cancelFrames();
    this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.canvas.style.cursor = '';
  }

  cancelFrames(): void {
    if (this.drawFrame !== null) cancelAnimationFrame(this.drawFrame);
    if (this.moveFrame !== null) cancelAnimationFrame(this.moveFrame);
    this.drawFrame = null;
    this.moveFrame = null;
  }

  scheduleDraw(): void {
    if (this.drawFrame !== null) return;
    this.drawFrame = requestAnimationFrame(() => {
      this.drawFrame = null;
      this.draw();
    });
  }

  private draw(): void {
    const canvas = this.canvas, scale = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(0, Math.round(rect.width * scale)), height = Math.max(0, Math.round(rect.height * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context || width === 0 || height === 0) return;
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, width, height);
    if (this.backing.width === 0 || this.backing.height === 0) return;
    const sourceX = Math.round((rect.left - this.origin.x) * scale), sourceY = Math.round((rect.top - this.origin.y) * scale);
    context.drawImage(this.backing, sourceX, sourceY, width, height, 0, 0, width, height);
  }

  /** Listens to the person on the canvas until `signal` aborts. */
  bind(signal: AbortSignal): void {
    const canvas = this.canvas, options = { signal };
    canvas.addEventListener('pointerdown', event => this.pointerDown(event), options);
    canvas.addEventListener('pointermove', event => this.pointerMove(event), options);
    canvas.addEventListener('pointerup', event => this.pointerUp(event), options);
    canvas.addEventListener('pointercancel', event => this.pointerLeave(event), options);
    canvas.addEventListener('pointerleave', event => {
      if (!canvas.hasPointerCapture(event.pointerId)) this.pointerLeave(event);
    }, options);
    canvas.addEventListener('wheel', event => this.wheel(event), { signal, passive: false });
    // Discord draws its own menus; Monky's must not open over them.
    canvas.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); }, options);
    canvas.addEventListener('keydown', event => this.keyDown(event), options);
    canvas.addEventListener('keyup', event => this.keyUp(event), options);
    canvas.addEventListener('blur', () => this.releaseKeys(), options);
    canvas.addEventListener('focus', () => this.syncFocus(), options);
    canvas.addEventListener('blur', () => this.syncFocus(), options);
    // Files dragged from the system are taken here and dropped on Discord's page at the same point.
    const acceptFiles = (event: DragEvent): void => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    };
    canvas.addEventListener('dragenter', acceptFiles, options);
    canvas.addEventListener('dragover', acceptFiles, options);
    canvas.addEventListener('drop', event => {
      const files = [...event.dataTransfer?.files ?? []];
      if (!files.length) return;
      event.preventDefault();
      event.stopPropagation();
      const { x, y } = this.point(event);
      this.drop({ x, y, files });
    }, options);
    this.bound = signal;
    window.addEventListener('focus', () => this.syncFocus(), { signal });
    window.addEventListener('blur', () => this.syncFocus(), { signal });
    signal.addEventListener('abort', () => { this.keyboardOn = false; }, { once: true });
    // A canvas that grows or shrinks with Monky's frame is redrawn before that frame paints, never shown stretched.
    const resized = new ResizeObserver(() => {
      if (this.drawFrame !== null) cancelAnimationFrame(this.drawFrame);
      this.drawFrame = null;
      this.draw();
    });
    resized.observe(canvas);
    signal.addEventListener('abort', () => resized.disconnect(), { once: true });
  }

  private point(event: MouseEvent): { x: number; y: number } {
    return { x: event.clientX - this.origin.x, y: event.clientY - this.origin.y };
  }

  private pointerDown(event: PointerEvent): void {
    const button = BUTTONS[event.button];
    if (!button) return;
    // No middle-button autoscroll or text selection in Monky itself.
    event.preventDefault();
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(event.pointerId);
    this.flushMove();
    const { x, y } = this.point(event);
    const last = this.lastClick, now = performance.now();
    const repeat = last.button === button && now - last.time < DOUBLE_CLICK_MS
      && Math.abs(x - last.x) <= DOUBLE_CLICK_DISTANCE && Math.abs(y - last.y) <= DOUBLE_CLICK_DISTANCE;
    this.lastClick = { button, time: now, x, y, count: repeat ? Math.min(3, last.count + 1) : 1 };
    this.send({ action: 'mouse', type: 'down', x, y, button, clickCount: this.lastClick.count, modifiers: pointerModifiers(event) });
  }

  private pointerMove(event: PointerEvent): void {
    const { x, y } = this.point(event);
    this.pendingMove = { action: 'mouse', type: 'move', x, y, modifiers: pointerModifiers(event) };
    this.moveFrame ??= requestAnimationFrame(() => {
      this.moveFrame = null;
      this.flushMove();
    });
  }

  private flushMove(): void {
    const move = this.pendingMove;
    this.pendingMove = null;
    if (move) this.send(move);
  }

  private pointerUp(event: PointerEvent): void {
    const button = BUTTONS[event.button];
    if (!button) return;
    this.flushMove();
    const { x, y } = this.point(event);
    this.send({ action: 'mouse', type: 'up', x, y, button, clickCount: this.lastClick.count || 1, modifiers: pointerModifiers(event) });
  }

  private pointerLeave(event: PointerEvent): void {
    this.flushMove();
    const { x, y } = this.point(event);
    this.send({ action: 'mouse', type: 'leave', x, y, modifiers: pointerModifiers(event) });
  }

  private wheel(event: WheelEvent): void {
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? window.innerHeight : 1;
    const { x, y } = this.point(event);
    this.send({ action: 'wheel', x, y, deltaX: clampWheel(event.deltaX * unit), deltaY: clampWheel(event.deltaY * unit),
      modifiers: pointerModifiers(event) });
  }
  private keyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.key === 'Dead' || event.key === 'Process' || event.key === 'Unidentified') return;
    const special = SPECIAL_KEYS[event.key] ?? (/^F([1-9]|1[0-9]|2[0-4])$/.test(event.key) ? { keyCode: event.key } : undefined);
    const text = special ? null : typedText(event);
    const keyCode = special?.keyCode ?? (text ?? shortcutKey(event));
    // Shift, Control, Alt and Meta reach Discord as modifiers of the other keys.
    if (!special && !text && ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock'].includes(event.key)) return;
    if (keyCode.length > 32) return;
    event.preventDefault();
    event.stopPropagation();
    const modifiers = keyModifiers(event);
    this.key('down', keyCode, modifiers);
    const typed = special?.text ?? text;
    if (typed && !((event.ctrlKey || event.metaKey) && !event.getModifierState('AltGraph'))) this.key('char', typed, modifiers);
    this.pressed.set(event.code || event.key, keyCode);
  }

  private keyUp(event: KeyboardEvent): void {
    const keyCode = this.pressed.get(event.code || event.key);
    if (!keyCode) return;
    this.pressed.delete(event.code || event.key);
    event.preventDefault();
    event.stopPropagation();
    this.key('up', keyCode, keyModifiers(event));
  }

  /** A key held when Monky's canvas lost focus would otherwise stay down inside Discord. */
  private releaseKeys(): void {
    for (const keyCode of this.pressed.values()) this.key('up', keyCode, []);
    this.pressed.clear();
  }

  /**
   * Tells Discord whether Monky's keyboard is on it, so it draws its text
   * cursor. Read once focus settles, so a blur followed at once by a focus
   * does not make Discord blink out between.
   * A page just opened knows nothing yet, so it is told again then.
   */
  syncFocus(): void {
    const signal = this.bound;
    queueMicrotask(() => {
      if (!signal || signal.aborted) return;
      const active = document.activeElement;
      const on = document.hasFocus() && active === this.canvas;
      if (on === this.keyboardOn) return;
      this.keyboardOn = on;
      this.send({ action: 'focus', focused: on });
    });
  }

  private key(type: KeyCommand['type'], keyCode: string, modifiers: Modifier[]): void {
    this.send({ action: 'key', type, keyCode, modifiers });
  }
}
