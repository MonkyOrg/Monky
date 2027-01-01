import { MESSAGE_CONCEAL_TEXT_MAX_LENGTH, type MessageConceal, type MessageConcealReason, type MessageConcealRequest } from '@monky/shared';
import { coreText, type CoreTextKey } from '../i18n/text';
import type { ServerStore } from '../state/ServerStore';

const REASON_KEYS: Record<MessageConcealReason, CoreTextKey> = {
  spoiler: 'chat.concealReason.spoiler',
  surprise: 'chat.concealReason.surprise',
  sensitive: 'chat.concealReason.sensitive',
};

export const concealReasonText = (reason: MessageConcealReason): string => coreText(REASON_KEYS[reason]);

/** Why the message is hidden, in the reader's language or the author's own words; null when nobody said. */
export function concealReasonOf(conceal: MessageConcealRequest): string | null {
  return conceal.text ?? (conceal.reason ? concealReasonText(conceal.reason) : null);
}

/** What stands for a hidden message wherever its content would leak: previews, screen readers, search. */
export function concealedMessageText(conceal: MessageConcealRequest): string {
  const reason = concealReasonOf(conceal);
  return reason ? coreText('chat.concealedWithReason', { reason }) : coreText('chat.concealed');
}

/** Letters per made-up word: a fixed rhythm, so the real words cannot be guessed from their lengths. */
const WORD_RHYTHM = [5, 8, 3, 6, 10, 4, 7];
const SHAPE_MAX_LINES = 8;
const SHAPE_MAX_LETTERS = 420;

/**
 * What a hidden text looks like from afar: for each of its lines, the widths (in letters) of made-up
 * words that add up to about its length. Only the lengths of the lines come from the text.
 */
export function concealedTextShape(text: string): number[][] {
  const lines: number[][] = [];
  let left = SHAPE_MAX_LETTERS;
  let beat = 0;
  for (const line of text.split('\n')) {
    let letters = Math.min(line.trim().length, left);
    if (!letters) continue;
    left -= letters;
    const words: number[] = [];
    while (letters > 0) {
      const width = Math.min(WORD_RHYTHM[beat++ % WORD_RHYTHM.length], letters);
      words.push(width);
      letters -= width + 1;
    }
    lines.push(words);
    if (lines.length === SHAPE_MAX_LINES || !left) break;
  }
  return lines;
}

/** The same choice for another message; who hid the original does not follow the copy. */
export function concealRequestOf(conceal: MessageConceal | null | undefined): MessageConcealRequest | undefined {
  if (!conceal) return undefined;
  return { ...(conceal.reason ? { reason: conceal.reason } : {}), ...(conceal.text ? { text: conceal.text } : {}) };
}

/** The choices of the picker: no reason, a ready-made one, or the person's own words. */
export type ConcealChoice = 'none' | MessageConcealReason | 'other';
export const CONCEAL_CHOICES: readonly ConcealChoice[] = ['none', 'spoiler', 'surprise', 'sensitive', 'other'];

export const concealChoiceText = (choice: ConcealChoice): string => choice === 'none' ? coreText('chat.concealReason.none')
  : choice === 'other' ? coreText('chat.concealReason.other') : concealReasonText(choice);

export const concealChoiceOf = (conceal: MessageConcealRequest | null | undefined): ConcealChoice =>
  conceal?.text ? 'other' : conceal?.reason ?? 'none';

/** What the picker asks for. "Other" left blank is the same as no reason. */
export function concealFromChoice(choice: ConcealChoice, text: string): MessageConcealRequest {
  if (choice === 'none') return {};
  if (choice !== 'other') return { reason: choice };
  const own = text.trim().slice(0, MESSAGE_CONCEAL_TEXT_MAX_LENGTH).trim();
  return own ? { text: own } : {};
}

/** Why messages cannot be hidden on `server`, or null: one without the feature would show them to everyone. */
export function concealBlocker(server: Pick<ServerStore, 'serverDetails'>): string | null {
  return server.serverDetails?.protocol?.features.includes('message-conceal') ? null : coreText('chat.featureUpdateRequired');
}