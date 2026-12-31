/** How the focused tiles share the stage. Every value is this viewer's own choice; nobody else's stage changes. */
export const FOCUS_LAYOUTS = ['auto', 'side', 'bottom', 'floating', 'columns', 'rows'] as const;
export type FocusLayout = typeof FOCUS_LAYOUTS[number];

export const FLOAT_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type FloatCorner = typeof FLOAT_CORNERS[number];

export interface ShareRange { readonly min: number; readonly max: number; readonly initial: number }
/** The part of the stage the main tile takes in the side and bottom layouts. */
export const MAIN_SHARE: ShareRange = { min: 0.5, max: 0.85, initial: 0.72 };
/** The part of the stage's width each floating tile takes. */
export const FLOAT_SHARE: ShareRange = { min: 0.15, max: 0.5, initial: 0.25 };

/** What keeps a layout from being used now. */
export type FocusLayoutBlock = 'needs-two' | 'miniapp';

type Box = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

export function clampShare(value: unknown, range: ShareRange): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(range.max, Math.max(range.min, value)) : range.initial;
}

/** Whether one tile stands out from the others in this layout. */
export function hasMainTile(layout: FocusLayout): boolean {
  return layout === 'side' || layout === 'bottom' || layout === 'floating';
}

/**
 * A mini-app's page is drawn above every card, so a card floating over it would be hidden,
 * and one floating itself would cover the picture's controls.
 */
export function focusLayoutBlock(layout: FocusLayout, keys: readonly string[]): FocusLayoutBlock | null {
  if (keys.length < 2) return 'needs-two';
  return layout === 'floating' && keys.some(key => key.startsWith('miniapp:')) ? 'miniapp' : null;
}

/** The layout in use: the chosen one, or the automatic one while it does not fit what is in focus. */
export function activeFocusLayout(layout: FocusLayout, keys: readonly string[]): FocusLayout {
  return focusLayoutBlock(layout, keys) ? 'auto' : layout;
}

export function swapTiles(keys: readonly string[], a: string, b: string): string[] {
  return keys.map(key => key === a ? b : key === b ? a : key);
}

/** The order for a floating stage: a screen stays behind, with cameras over it. */
export function screenFirst(keys: readonly string[], isScreen: (key: string) => boolean): string[] {
  const main = keys[0];
  const screen = keys.find(isScreen);
  return main === undefined || screen === undefined || isScreen(main) ? [...keys] : swapTiles(keys, main, screen);
}

export function nearestCorner(x: number, y: number, box: Box): FloatCorner {
  const side = x < box.left + box.width / 2 ? 'left' : 'right';
  return y < box.top + box.height / 2 ? `top-${side}` : `bottom-${side}`;
}
