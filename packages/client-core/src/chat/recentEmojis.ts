import { EMOJI_CATALOG } from './emojiCatalog';

export const RECENT_EMOJIS_KEY = 'monky.recent-emojis';
export const MAX_RECENT_EMOJIS = 32;
/** Offered first when nothing was picked yet. */
const STARTER_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const knownEmojis = new Set(EMOJI_CATALOG.flatMap((group) => group.emojis.map(([char]) => char)));

/** Where each app keeps the list: the desktop per account, the phone in its preferences. */
export type EmojiStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void };

export function sanitizeRecentEmojis(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const emoji of value.slice(0, 1024)) {
    if (typeof emoji === 'string' && knownEmojis.has(emoji) && !result.includes(emoji)) result.push(emoji);
    if (result.length === MAX_RECENT_EMOJIS) break;
  }
  return result;
}

/** One shared source for composer and reaction pickers, with an in-memory fallback. */
export class RecentEmojis {
  private recent: string[] = [];
  private unsaved = false;

  constructor(private readonly storage: () => EmojiStorage | undefined) {}

  public get(): string[] {
    if (this.unsaved) return [...this.recent];
    try {
      const raw = this.storage()?.getItem(RECENT_EMOJIS_KEY);
      if (!raw) this.recent = [];
      else if (raw.length <= 65536) this.recent = sanitizeRecentEmojis(JSON.parse(raw));
    } catch (error) {
      console.warn('[RecentEmojis] Could not read recent emojis', error);
    }
    return [...this.recent];
  }

  /** The reactions one tap away: the latest picked, completed with the usual ones. */
  public quick(count = 6): string[] {
    return [...new Set([...this.get(), ...STARTER_REACTIONS])].slice(0, count);
  }

  public select(emoji: string): void {
    if (!knownEmojis.has(emoji)) return;
    this.recent = [emoji, ...this.get().filter((entry) => entry !== emoji)].slice(0, MAX_RECENT_EMOJIS);
    try {
      this.storage()?.setItem(RECENT_EMOJIS_KEY, JSON.stringify(this.recent));
      this.unsaved = false;
    } catch (error) {
      this.unsaved = true;
      console.warn('[RecentEmojis] Could not save recent emojis', error);
    }
  }
}
