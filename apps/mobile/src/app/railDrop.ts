import {
  findRailFolder, groupRailServers, moveRailNode, moveRailServer, railFolderOf, serverAddressKey,
  type RailItem, type RailNode, type ServerAddress,
} from '@monky/client-core';

/** Where one item of the rail is drawn, in the scrolled content's own coordinates. */
export interface RailSlot {
  item: RailItem;
  /** The folder a server is drawn inside, or `null` for whatever is on the rail itself. */
  folderId: string | null;
  /** Its place among its neighbours. */
  index: number;
  top: number;
  height: number;
}

/** What letting go would do: put the item in a place, or join it to the server or folder under it. */
export type RailDrop =
  | { kind: 'place'; folderId: string | null; index: number; line: number }
  | { kind: 'group'; server: ServerAddress }
  | { kind: 'join'; folderId: string };

/** The share of an item, at each end, that means "beside it" instead of "with it", as on the desktop. */
const EDGE = 0.25;
const LINE_GAP = 4;

export function isSameRailItem(a: RailItem, b: RailItem): boolean {
  if ('folderId' in a) return 'folderId' in b && a.folderId === b.folderId;
  return 'server' in b && serverAddressKey(a.server) === serverAddressKey(b.server);
}

/** What dropping `dragged` at `y` would do, or `null` where nothing would change hands. */
export function railDropAt(layout: readonly RailNode[], slots: readonly RailSlot[], dragged: RailItem, y: number): RailDrop | null {
  const last = slots.at(-1);
  if (!last) return null;
  if (y > last.top + last.height + LINE_GAP) {
    return { kind: 'place', folderId: null, index: layout.length, line: last.top + last.height + LINE_GAP };
  }
  const away = (slot: RailSlot) => Math.max(slot.top - y, y - slot.top - slot.height, 0);
  const slot = slots.reduce((nearest, candidate) => away(candidate) < away(nearest) ? candidate : nearest);
  const share = (y - slot.top) / slot.height;
  const before = slot.top - LINE_GAP;
  const after = slot.top + slot.height + LINE_GAP;

  if ('folderId' in dragged) {
    // A folder only lands on the rail itself: over another one's servers, it goes after that folder.
    if (slot.folderId === null) {
      if (isSameRailItem(slot.item, dragged)) return null;
      const below = share > 0.5;
      const inside = slots.filter(other => below && 'folderId' in slot.item && other.folderId === slot.item.folderId).at(-1);
      return {
        kind: 'place', folderId: null, index: slot.index + (below ? 1 : 0),
        line: !below ? before : inside ? inside.top + inside.height + LINE_GAP : after,
      };
    }
    if (slot.folderId === dragged.folderId) return null;
    const inside = slots.filter(other => other.folderId === slot.folderId).at(-1) ?? slot;
    const index = layout.findIndex(node => node.type === 'folder' && node.id === slot.folderId);
    return { kind: 'place', folderId: null, index: index + 1, line: inside.top + inside.height + LINE_GAP };
  }

  if ('server' in slot.item) {
    if (isSameRailItem(slot.item, dragged)) return null;
    if (share < EDGE) return { kind: 'place', folderId: slot.folderId, index: slot.index, line: before };
    if (share > 1 - EDGE) return { kind: 'place', folderId: slot.folderId, index: slot.index + 1, line: after };
    return { kind: 'group', server: slot.item.server };
  }
  if (share < EDGE) return { kind: 'place', folderId: null, index: slot.index, line: before };
  if (share > 1 - EDGE) {
    return findRailFolder(layout, slot.item.folderId)?.collapsed
      ? { kind: 'place', folderId: null, index: slot.index + 1, line: after }
      : { kind: 'place', folderId: slot.item.folderId, index: 0, line: after };
  }
  return railFolderOf(layout, dragged.server)?.id === slot.item.folderId ? null : { kind: 'join', folderId: slot.item.folderId };
}

export function applyRailDrop(layout: readonly RailNode[], dragged: RailItem, drop: RailDrop): RailNode[] {
  if ('folderId' in dragged) {
    const from = layout.findIndex(node => node.type === 'folder' && node.id === dragged.folderId);
    return drop.kind === 'place' ? moveRailNode(layout, from, drop.index) : [...layout];
  }
  if (drop.kind === 'group') return groupRailServers(layout, drop.server, dragged.server)?.layout ?? [...layout];
  if (drop.kind === 'join') return moveRailServer(layout, dragged.server, drop.folderId);
  return moveRailServer(layout, dragged.server, drop.folderId, drop.index);
}