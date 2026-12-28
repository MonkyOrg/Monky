import { MessageType, type ClientMessageArgs } from '@monky/shared';
import type { ServerStore } from '../state/ServerStore';

/** One entry of the channel list: a channel or a category. */
export interface ChannelTreeTarget {
  kind: 'channel' | 'category';
  id: string;
}

type OrderStore = Pick<ServerStore, 'serverDetails' | 'hasChannelTreeOrder' | 'getChannelTreeRoot' | 'getChannel'>;

/** The list root with one entry moved next to `target`, or to the end without one. */
export function rootOrderWith(
  store: OrderStore, item: ChannelTreeTarget, target: ChannelTreeTarget | null, after: boolean,
): ChannelTreeTarget[] | null {
  const root: ChannelTreeTarget[] = store.getChannelTreeRoot()
    .map(({ kind, id }) => ({ kind, id }))
    .filter(entry => entry.kind !== item.kind || entry.id !== item.id);
  let index = root.length;
  if (target) {
    const at = root.findIndex(entry => entry.kind === target.kind && entry.id === target.id);
    if (at < 0) return null;
    index = after ? at + 1 : at;
  }
  root.splice(index, 0, item);
  return root;
}

/**
 * The request carrying a new root order. Servers with a shared root take it
 * whole; older ones order loose channels and categories separately, so only
 * the kind that moved is sent and the other keeps its place.
 */
export function rootOrderRequest(store: OrderStore, root: readonly ChannelTreeTarget[], moved: ChannelTreeTarget['kind']): ClientMessageArgs {
  if (store.hasChannelTreeOrder) {
    return [MessageType.CHANNEL_REORDER, { categoryId: null, orderedIds: root.map(entry => entry.id) }];
  }
  const orderedIds = root.filter(entry => entry.kind === moved).map(entry => entry.id);
  return moved === 'category'
    ? [MessageType.CATEGORY_REORDER, { orderedIds }]
    : [MessageType.CHANNEL_REORDER, { categoryId: null, orderedIds }];
}

/** The request placing a category next to `target` in the list root. */
export function categoryOrderRequest(
  store: OrderStore, categoryId: string, target: ChannelTreeTarget | null, after: boolean,
): ClientMessageArgs | null {
  const root = rootOrderWith(store, { kind: 'category', id: categoryId }, target, after);
  return root ? rootOrderRequest(store, root, 'category') : null;
}

/**
 * The requests that move a channel into `categoryId`, next to `target`, to be
 * sent one after the other: moving first keeps an override or adopts the
 * destination's rules for inherited channels, then the new order.
 */
export function channelOrderRequests(
  store: OrderStore, categoryId: string | null, channelId: string, target: ChannelTreeTarget | null, after: boolean,
): ClientMessageArgs[] | null {
  const channel = store.getChannel(channelId);
  if (!channel) return null;
  let reorder: ClientMessageArgs;
  if (categoryId === null) {
    // Outside every category the channel takes a slot in the shared root.
    const root = rootOrderWith(store, { kind: 'channel', id: channelId }, target, after);
    if (!root) return null;
    reorder = rootOrderRequest(store, root, 'channel');
  } else {
    const ids = (store.serverDetails?.channels ?? [])
      .filter(item => !item.forumId && (item.categoryId ?? null) === categoryId && item.id !== channelId)
      .map(item => item.id);
    let index = ids.length;
    if (target) {
      const at = target.kind === 'channel' ? ids.indexOf(target.id) : -1;
      if (at === -1) return null;
      index = after ? at + 1 : at;
    }
    ids.splice(index, 0, channelId);
    reorder = [MessageType.CHANNEL_REORDER, { categoryId, orderedIds: ids }];
  }
  const move: ClientMessageArgs[] = (channel.categoryId ?? null) !== categoryId
    ? [[MessageType.CHANNEL_UPDATE, { channelId, categoryId }]] : [];
  return [...move, reorder];
}

/** Where a channel's menu moves it: among its category's channels, or in the root with loose channels (and categories, with a shared root). */
export function channelSiblings(store: OrderStore, channelId: string): { categoryId: string | null; siblings: ChannelTreeTarget[]; index: number } {
  const channel = store.getChannel(channelId);
  const categoryId = channel?.categoryId && store.serverDetails?.categories?.some(item => item.id === channel.categoryId)
    ? channel.categoryId : null;
  const siblings: ChannelTreeTarget[] = categoryId
    ? (store.serverDetails?.channels ?? []).filter(item => !item.forumId && item.categoryId === categoryId)
      .map(item => ({ kind: 'channel', id: item.id }))
    : store.getChannelTreeRoot().filter(item => store.hasChannelTreeOrder || item.kind === 'channel')
      .map(({ kind, id }) => ({ kind, id }));
  return { categoryId, siblings, index: siblings.findIndex(item => item.kind === 'channel' && item.id === channelId) };
}

/** Where a category's menu moves it: past its root neighbour, loose channels included with a shared root. */
export function categorySiblings(store: OrderStore, categoryId: string): { siblings: ChannelTreeTarget[]; index: number } {
  const siblings = store.getChannelTreeRoot()
    .filter(item => store.hasChannelTreeOrder || item.kind === 'category')
    .map(({ kind, id }) => ({ kind, id }));
  return { siblings, index: siblings.findIndex(item => item.kind === 'category' && item.id === categoryId) };
}
