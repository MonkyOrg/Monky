import { serverAddressKey, type ServerAddress } from '../address/serverAddress';

export interface RailServerNode {
  type: 'server';
  host: string;
  port: number;
}

export interface RailFolderNode {
  type: 'folder';
  id: string;
  /** May be empty: the rail then names the folder after its servers. */
  name: string;
  /** `#rrggbb`; absent means the default accent colour. */
  color?: string;
  collapsed: boolean;
  children: RailServerNode[];
}

export type RailNode = RailServerNode | RailFolderNode;

/** What moves on the rail: a server, wherever it is, or a whole folder. */
export type RailItem = { server: ServerAddress } | { folderId: string };

export const DEFAULT_FOLDER_COLOR = '#5865f2';
export const MAX_FOLDER_NAME_LENGTH = 100;

/** Discord's folder palette: a bright row and a darker one. */
export const FOLDER_SWATCHES = [
  '#1abc9c', '#2ecc71', '#3498db', '#9b59b6', '#e91e63', '#f1c40f', '#e67e22', '#e74c3c', '#95a5a6', '#607d8b',
  '#11806a', '#1f8b4c', '#206694', '#71368a', '#ad1457', '#c27c0e', '#a84300', '#992d22', '#979c9f', '#546e7a',
] as const;

const FOLDER_COLOR = /^#[0-9a-f]{6}$/i;

const isServer = (node: RailServerNode, address: ServerAddress): boolean =>
  serverAddressKey(node) === serverAddressKey(address);

const serverNode = ({ host, port }: ServerAddress): RailServerNode => ({ type: 'server', host, port });

const clamp = (index: number, length: number): number => Math.max(0, Math.min(index, length));

function insertAt<T>(items: readonly T[], index: number, item: T): T[] {
  const at = clamp(index, items.length);
  return [...items.slice(0, at), item, ...items.slice(at)];
}

/** A folder only groups: with fewer than two servers it gives way to them. */
function dissolveSmallFolders(layout: readonly RailNode[]): RailNode[] {
  return layout.flatMap((node): RailNode[] => node.type === 'folder' && node.children.length < 2 ? node.children : [node]);
}

function parseNode(value: unknown): RailNode | null {
  if (!value || typeof value !== 'object') return null;
  const node = value as Partial<RailFolderNode> & Partial<Omit<RailServerNode, 'type'>>;
  const type: unknown = node.type;
  if (type === 'server') {
    return typeof node.host === 'string' && typeof node.port === 'number' ? serverNode({ host: node.host, port: node.port }) : null;
  }
  if (type !== 'folder' || typeof node.id !== 'string' || typeof node.name !== 'string'
    || typeof node.collapsed !== 'boolean' || !Array.isArray(node.children)) return null;
  return {
    type: 'folder',
    id: node.id,
    name: node.name.slice(0, MAX_FOLDER_NAME_LENGTH),
    ...(typeof node.color === 'string' && FOLDER_COLOR.test(node.color) ? { color: node.color.toLowerCase() } : {}),
    collapsed: node.collapsed,
    children: node.children.map(parseNode).filter((child): child is RailServerNode => child?.type === 'server'),
  };
}

/** The stored layout, without whatever in it is not a rail. */
export function parseRailLayout(value: unknown): RailNode[] {
  return Array.isArray(value) ? value.map(parseNode).filter((node): node is RailNode => node !== null) : [];
}

/** Keeps the order of the servers still saved, drops the others and puts the new ones at the end. */
export function syncRailLayout(layout: readonly RailNode[], servers: readonly ServerAddress[]): RailNode[] {
  const missing = new Map(servers.map(server => [serverAddressKey(server), server]));
  const keep = (node: RailServerNode): boolean => missing.delete(serverAddressKey(node));
  const kept = layout.flatMap((node): RailNode[] => {
    if (node.type === 'server') return keep(node) ? [serverNode(node)] : [];
    return [{ ...node, name: node.name.trim(), children: node.children.filter(keep) }];
  });
  return [...dissolveSmallFolders(kept), ...[...missing.values()].map(serverNode)];
}

export function findRailFolder(layout: readonly RailNode[], folderId: string): RailFolderNode | undefined {
  return layout.find((node): node is RailFolderNode => node.type === 'folder' && node.id === folderId);
}

export function railFolderOf(layout: readonly RailNode[], server: ServerAddress): RailFolderNode | undefined {
  return layout.find((node): node is RailFolderNode => node.type === 'folder' && node.children.some(child => isServer(child, server)));
}

/** The saved servers in the order the rail shows them. */
export function orderByRail<T extends ServerAddress>(layout: readonly RailNode[], servers: readonly T[]): T[] {
  const byKey = new Map(servers.map(server => [serverAddressKey(server), server]));
  return layout.flatMap(node => node.type === 'folder' ? node.children : [node])
    .map(node => byKey.get(serverAddressKey(node)))
    .filter((server): server is T => server !== undefined);
}

function changeFolder(layout: readonly RailNode[], folderId: string, change: (folder: RailFolderNode) => RailFolderNode): RailNode[] {
  return layout.map(node => node.type === 'folder' && node.id === folderId ? change(node) : node);
}

export function updateRailFolder(
  layout: readonly RailNode[], folderId: string, changes: { name?: string; color?: string | null },
): RailNode[] {
  return changeFolder(layout, folderId, folder => {
    const { color: previous, ...rest } = folder;
    let color = previous;
    if (changes.color !== undefined) {
      const next = changes.color?.toLowerCase();
      if (!next || next === DEFAULT_FOLDER_COLOR) color = undefined;
      else if (FOLDER_COLOR.test(next)) color = next;
    }
    return {
      ...rest,
      ...(changes.name !== undefined ? { name: changes.name.trim().slice(0, MAX_FOLDER_NAME_LENGTH) } : {}),
      ...(color ? { color } : {}),
    };
  });
}

export function toggleRailFolder(layout: readonly RailNode[], folderId: string): RailNode[] {
  return changeFolder(layout, folderId, folder => ({ ...folder, collapsed: !folder.collapsed }));
}

export function hasOpenRailFolder(layout: readonly RailNode[]): boolean {
  return layout.some(node => node.type === 'folder' && !node.collapsed);
}

export function collapseRailFolders(layout: readonly RailNode[]): RailNode[] {
  return layout.map(node => node.type === 'folder' && !node.collapsed ? { ...node, collapsed: true } : node);
}

/** Ungroups a folder: its servers take its place, in order. */
export function dissolveRailFolder(layout: readonly RailNode[], folderId: string): RailNode[] {
  return layout.flatMap((node): RailNode[] => node.type === 'folder' && node.id === folderId ? node.children : [node]);
}

/** Moves a root item in front of whatever is at `toIndex` now. */
export function moveRailNode(layout: readonly RailNode[], fromIndex: number, toIndex: number): RailNode[] {
  const node = layout[fromIndex];
  if (!node) return [...layout];
  const target = clamp(toIndex, layout.length);
  return insertAt(layout.filter((_, index) => index !== fromIndex), fromIndex < target ? target - 1 : target, node);
}

/**
 * Puts a server in a folder, or at the root with `null`, in front of whatever is
 * at `index` there now; without an index, at the end.
 */
export function moveRailServer(
  layout: readonly RailNode[], server: ServerAddress, folderId: string | null, index?: number,
): RailNode[] {
  if (folderId !== null && !findRailFolder(layout, folderId)) return [...layout];
  const place = <T extends RailNode>(siblings: readonly T[], node: T): T[] => {
    const from = siblings.findIndex(item => item.type === 'server' && isServer(item, server));
    const target = index ?? siblings.length;
    return insertAt(siblings.filter((_, at) => at !== from), from >= 0 && from < target ? target - 1 : target, node);
  };
  const without = (node: RailNode): RailNode => node.type === 'folder'
    ? { ...node, children: node.children.filter(child => !isServer(child, server)) } : node;
  const node = serverNode(server);
  if (folderId === null) return dissolveSmallFolders(place<RailNode>(layout, node).map(without));
  return dissolveSmallFolders(layout
    .filter(item => item.type !== 'server' || !isServer(item, server))
    .map(item => item.type === 'folder' && item.id === folderId ? { ...item, children: place(item.children, node) } : without(item)));
}

/**
 * Dropping one server on another groups them, as in Discord: on a loose
 * server a new folder takes its place; on a server already in a folder the
 * dragged one joins that folder right after it.
 */
export function groupRailServers(
  layout: readonly RailNode[], target: ServerAddress, dragged: ServerAddress,
): { layout: RailNode[]; folderId: string } | null {
  if (serverAddressKey(target) === serverAddressKey(dragged)) return null;
  const existing = railFolderOf(layout, target);
  if (existing) {
    const index = existing.children.findIndex(child => isServer(child, target));
    return { layout: moveRailServer(layout, dragged, existing.id, index + 1), folderId: existing.id };
  }
  if (!layout.some(node => node.type === 'server' && isServer(node, target))) return null;
  const folderId = `folder_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const grouped = layout.flatMap((node): RailNode[] => {
    if (node.type === 'folder') return [{ ...node, children: node.children.filter(child => !isServer(child, dragged)) }];
    if (isServer(node, dragged)) return [];
    return [isServer(node, target)
      ? { type: 'folder', id: folderId, name: '', collapsed: false, children: [node, serverNode(dragged)] } : node];
  });
  return { layout: dissolveSmallFolders(grouped), folderId };
}

/** Where an item is among its neighbours: the rail itself, or the folder it is in. */
function siblingsOf(layout: readonly RailNode[], item: RailItem): { folderId: string | null; index: number; count: number } | null {
  if ('folderId' in item) {
    const index = layout.findIndex(node => node.type === 'folder' && node.id === item.folderId);
    return index < 0 ? null : { folderId: null, index, count: layout.length };
  }
  const folder = railFolderOf(layout, item.server);
  const siblings: readonly RailNode[] = folder?.children ?? layout;
  const index = siblings.findIndex(node => node.type === 'server' && isServer(node, item.server));
  return index < 0 ? null : { folderId: folder?.id ?? null, index, count: siblings.length };
}

/** Which one-place moves are left for an item; it never leaves its folder this way. */
export function railSteps(layout: readonly RailNode[], item: RailItem): { up: boolean; down: boolean } {
  const place = siblingsOf(layout, item);
  return { up: !!place && place.index > 0, down: !!place && place.index < place.count - 1 };
}

/** Moves an item one place up (-1) or down (1) among its neighbours. */
export function stepRailItem(layout: readonly RailNode[], item: RailItem, direction: -1 | 1): RailNode[] {
  const place = siblingsOf(layout, item);
  if (!place || !railSteps(layout, item)[direction < 0 ? 'up' : 'down']) return [...layout];
  const target = direction < 0 ? place.index - 1 : place.index + 2;
  return 'folderId' in item || place.folderId === null
    ? moveRailNode(layout, place.index, target)
    : moveRailServer(layout, item.server, place.folderId, target);
}

/** A server whose address changed keeps its place. */
export function replaceRailServer(layout: readonly RailNode[], from: ServerAddress, to: ServerAddress): RailNode[] {
  const replace = (node: RailServerNode): RailServerNode => isServer(node, from) ? serverNode(to) : node;
  return layout.map(node => node.type === 'folder' ? { ...node, children: node.children.map(replace) } : replace(node));
}
