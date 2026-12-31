import type { ChatMessage, MessageConceal } from '@monky/shared';
import { concealedMessageText } from '../chat/conceal';
import { coreText } from '../i18n/text';

/** Long messages are cut: a screen reader would otherwise read a whole wall of text over the conversation. */
const MAX_SPOKEN_LENGTH = 280;

/** A message as a screen reader says it: its text in one line, cut when long, and how many files came with it. */
export function spokenMessageText(content: string, attachments: number): string {
  const text = content.replace(/\s+/g, ' ').trim();
  const cut = text.length > MAX_SPOKEN_LENGTH ? `${text.slice(0, MAX_SPOKEN_LENGTH)}…` : text;
  if (!attachments) return cut;
  const files = coreText(attachments === 1 ? 'a11y.attachments.one' : 'a11y.attachments.other', { count: attachments });
  return cut ? `${cut}, ${files}` : files;
}

/**
 * A message someone else sent, told to screen readers like the sound tells it
 * to everyone: read in full when its conversation is on screen, as a mention
 * when it calls the person from another room, and not at all otherwise.
 */
export function chatMessageAnnouncement(
  message: Pick<ChatMessage, 'userNickname' | 'content' | 'attachments' | 'deletedAt' | 'concealed'>,
  context: { viewing: boolean; isMention: boolean; channelName: string },
): string | null {
  if (message.deletedAt) return null;
  if (context.viewing) return directMessageAnnouncement(message.userNickname, message.content, message.attachments?.length ?? 0, message.concealed);
  return context.isMention ? coreText('a11y.mentionFrom', { author: message.userNickname, channel: context.channelName }) : null;
}

/** A message arriving in the conversation on screen. */
export function directMessageAnnouncement(author: string, content: string, attachments: number, concealed?: MessageConceal | null): string {
  return coreText('a11y.messageFrom', { author, text: concealed ? concealedMessageText(concealed) : spokenMessageText(content, attachments) });
}

export type CallEvent = 'joined' | 'left' | 'started-sharing' | 'stopped-sharing';

const CALL_EVENT_KEYS = {
  joined: 'a11y.callJoined',
  left: 'a11y.callLeft',
  'started-sharing': 'a11y.callStartedSharing',
  'stopped-sharing': 'a11y.callStoppedSharing',
} as const;

/** What happens in the call: the same moments its sounds mark. */
export function callAnnouncement(event: CallEvent, name: string): string {
  return coreText(CALL_EVENT_KEYS[event], { name });
}
