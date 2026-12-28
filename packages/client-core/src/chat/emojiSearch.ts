import { EMOJI_CATALOG, type EmojiEntry, type EmojiGroupId } from './emojiCatalog';
import { normalizeSearchString } from '../text/search';

/** One representative emoji per category, used as its quick-nav icon. */
export const EMOJI_GROUP_ICONS: Readonly<Record<EmojiGroupId, string>> = {
  smileys: '😀',
  people: '👋',
  nature: '🐻',
  food: '🍔',
  travel: '✈️',
  activities: '⚽',
  objects: '💡',
  symbols: '❤️',
  flags: '🏁',
};

/** Searching the whole catalog can match hundreds of emojis; only the first ones are shown. */
const MAX_SEARCH_RESULTS = 240;

/** The emojis whose name or terms contain `query`, in catalog order; the terms are already accent-folded. */
export function searchEmojis(query: string, max = MAX_SEARCH_RESULTS): EmojiEntry[] {
  const folded = normalizeSearchString(query).trim();
  if (!folded) return [];
  const matches: EmojiEntry[] = [];
  for (const group of EMOJI_CATALOG) {
    for (const entry of group.emojis) {
      if (!entry[2].includes(folded)) continue;
      matches.push(entry);
      if (matches.length >= max) return matches;
    }
  }
  return matches;
}