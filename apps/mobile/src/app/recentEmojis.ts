import { RecentEmojis } from '@monky/client-core';
import { keyValueStorage } from '../platform/storage';

/** The emojis this person picked last, shared by the composer and the reaction picker. */
export const recentEmojis = new RecentEmojis(() => keyValueStorage);

/** Offered first when nothing was picked yet. */
const STARTER_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

/** The reactions one tap away: the latest picked, completed with the usual ones. */
export function quickReactions(count = 6): string[] {
  const recent = recentEmojis.get();
  return [...recent, ...STARTER_REACTIONS.filter(emoji => !recent.includes(emoji))].slice(0, count);
}
