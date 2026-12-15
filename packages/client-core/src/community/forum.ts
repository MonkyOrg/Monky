import { Permission, forumCursorSchema, type ForumListResult, type ForumPost } from '@monky/shared';
import type { ServerStore } from '../state/ServerStore';
import { isServerTime } from '../text/serverTime';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A post as the server lists it; dates must be real so the list can show them. */
export function isForumPost(value: unknown): value is ForumPost {
  return isRecord(value) && typeof value.channelId === 'string' && typeof value.forumId === 'string'
    && typeof value.title === 'string' && typeof value.authorId === 'string' && typeof value.preview === 'string'
    && isServerTime(value.createdAt) && isServerTime(value.updatedAt)
    && typeof value.pinned === 'boolean' && typeof value.locked === 'boolean' && typeof value.closed === 'boolean';
}

/**
 * A page as the server sent it, or null when it is not one. A post the list could not show is
 * left out instead of taking the others down with it.
 */
export function forumListResult(value: unknown): ForumListResult | null {
  if (!isRecord(value) || !Array.isArray(value.posts) || typeof value.hasMore !== 'boolean'
    || typeof value.channelId !== 'string' || typeof value.nextOffset !== 'number' || !Number.isSafeInteger(value.nextOffset)) return null;
  const cursor = forumCursorSchema.safeParse(value.nextCursor);
  return { channelId: value.channelId, posts: value.posts.filter(isForumPost), hasMore: value.hasMore,
    nextOffset: Math.max(0, value.nextOffset), ...(cursor.success ? { nextCursor: cursor.data } : {}) };
}

/** A `FORUM_POST_SAVED` event's post and whether it was deleted, or null when the event is not one. */
export function forumPostSavedOf(value: unknown): { post: ForumPost; deleted: boolean } | null {
  return isRecord(value) && isForumPost(value.post) ? { post: value.post, deleted: value.deleted === true } : null;
}

/** The channel a `CHANNEL_DELETED` event removed, or null. */
export function deletedChannelOf(value: unknown): string | null {
  return isRecord(value) && typeof value.channelId === 'string' ? value.channelId : null;
}

/** What this member may do with a post: its author renames, closes and deletes it; channel managers also pin and lock. */
export interface ForumPostRules {
  readonly rename: boolean;
  readonly pin: boolean;
  readonly lock: boolean;
  readonly close: boolean;
  readonly delete: boolean;
}

export function forumPostRules(post: Pick<ForumPost, 'authorId'>, server: Pick<ServerStore, 'hasPermission' | 'currentUser'>): ForumPostRules {
  const manager = server.hasPermission(Permission.MANAGE_CHANNELS);
  const author = post.authorId === server.currentUser?.id;
  return { rename: manager || author, pin: manager, lock: manager, close: author, delete: manager || author };
}