/** The space between two cards of the call, and between its rows. */
export const CALL_GAP = 8;
/** Up to this width, up to three people stand one per row, as on the web. */
const PHONE_WIDTH = 600;
const COLUMN = 140;

export interface Size { width: number; height: number }

/** On its side, a phone puts the controls in a column at the end instead of under the cards, as the web does. */
export function isCallOnSide({ width, height }: Size): boolean {
  return height <= 540 && width / height >= 1.5;
}

/**
 * How the call lays its cards out in `room`, as the web's `.stage-grid` does on a phone: up to three people
 * stand one per row and more go side by side; on its side the grid fills 2×2, 3×2 or four columns. Rows
 * share the room and scroll once they reach their smallest height. `screens` are rows of their own.
 */
export function callGrid(people: number, screens: number, room: Size, screen: Size): { columns: number; height: number } {
  const side = isCallOnSide(screen);
  const fit = Math.max(1, Math.floor((room.width + CALL_GAP) / (COLUMN + CALL_GAP)));
  const columns = Math.max(1, side ? (people < 4 ? people : people === 4 ? 2 : people < 7 ? 3 : 4)
    : people < 4 && screen.width <= PHONE_WIDTH ? 1 : Math.min(fit, people));
  const rows = Math.max(1, Math.ceil(people / columns) + screens);
  const share = Math.floor((room.height - CALL_GAP * (rows - 1)) / rows);
  const smallest = side ? 96 : 124;
  const largest = side ? room.height : Math.min(240, Math.round(screen.height * 0.28));
  return { columns, height: Math.max(smallest, Math.min(share, largest)) };
}

/** Splits `items` into rows of `columns`. */
export function rowsOf<T>(items: readonly T[], columns: number): T[][] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += columns) rows.push(items.slice(index, index + columns));
  return rows;
}
