import { z } from 'zod';
import { messageReferenceSchema } from './validators.js';

/** Why a message is hidden. Shown on its cover, so readers know what they would be opening. */
export const MESSAGE_CONCEAL_REASONS = ['spoiler', 'surprise', 'sensitive'] as const;
export type MessageConcealReason = typeof MESSAGE_CONCEAL_REASONS[number];
export const MESSAGE_CONCEAL_TEXT_MAX_LENGTH = 60;

/** What the person asks for: a ready-made reason, their own words, or neither. */
export interface MessageConcealRequest {
  reason?: MessageConcealReason;
  text?: string;
}

/** A hidden message (message-conceal): readers click its cover to see the content. */
export interface MessageConceal extends MessageConcealRequest {
  /** Set by the server when a moderator hid someone else's message; its author cannot undo that. */
  byModerator?: true;
}

const concealTextSchema = z.string()
  .transform(value => value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim())
  .pipe(z.string().min(1).max(MESSAGE_CONCEAL_TEXT_MAX_LENGTH));

export const messageConcealRequestSchema = z.object({
  reason: z.enum(MESSAGE_CONCEAL_REASONS).optional(),
  text: concealTextSchema.optional(),
}).strict().refine(value => value.reason === undefined || value.text === undefined, {
  message: 'Use a reason or a text, not both.',
});

export const chatConcealSchema = z.object({
  channelId: messageReferenceSchema,
  messageId: messageReferenceSchema,
  conceal: messageConcealRequestSchema.nullable(),
});

/**
 * Reads a stored or received marker. Anything present but unreadable (a reason
 * from a newer version) still means "hidden", without a reason: failing open
 * would publish what the author chose to cover.
 */
export function readMessageConceal(value: unknown): MessageConceal | null {
  if (value === null || value === undefined || value === false) return null;
  if (typeof value !== 'object') return {};
  const moderated = 'byModerator' in value && value.byModerator === true ? { byModerator: true as const } : {};
  const parsed = messageConcealRequestSchema.safeParse({
    ...('reason' in value ? { reason: value.reason } : {}),
    ...('text' in value ? { text: value.text } : {}),
  });
  return { ...(parsed.success ? parsed.data : {}), ...moderated };
}

/**
 * What an app without message-conceal shows in place of a hidden message. Neither
 * the server nor the sender knows that app's language, so it carries both.
 */
export const MESSAGE_CONCEALED_NOTICE = '🙈 Mensagem oculta. Atualize o Monky para ver. / Hidden message. Update Monky to view it.';
/** The same for direct messages, whose content an older app never receives. */
export const DM_CONCEALED_NOTICE = '🙈 Mensagem oculta. Atualize o Monky e peça para enviarem de novo. / Hidden message. Update Monky and ask for it to be sent again.';
