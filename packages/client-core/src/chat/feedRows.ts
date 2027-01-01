import { coreLanguage } from '../i18n/text';

/** The calendar day of a timestamp, as a conversation groups messages under day dividers. */
export function dayOf(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** What a day divider says. */
export function dayLabel(ts: number): string {
  return new Date(ts).toLocaleDateString(coreLanguage(), { day: 'numeric', month: 'long', year: 'numeric' });
}

interface DmFeedRow { author: string; createdAt: number; deleted?: boolean; replyTo?: string | null }

/** Consecutive direct messages of one person on the same day share one header. */
export function sharesDmHeader(previous: DmFeedRow | undefined, message: DmFeedRow): boolean {
  return !!previous && previous.author === message.author && !previous.deleted && !message.replyTo
    && dayOf(previous.createdAt) === dayOf(message.createdAt);
}
