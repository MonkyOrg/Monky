import type { ChatMessage } from '@monky/shared';
import { participantManager } from './ParticipantManager';
import { serverStore } from '../stores/serverStore';
import { settingsStore } from '../stores/settingsStore';
import { announce } from '../utils/a11y';
import { t, tCount } from '../i18n';

/** Long messages are cut: a screen reader would otherwise read a whole wall of text over the conversation. */
const MAX_SPOKEN_LENGTH = 280;

function spokenText(content: string, attachments: number): string {
  const text = content.replace(/\s+/g, ' ').trim();
  const cut = text.length > MAX_SPOKEN_LENGTH ? `${text.slice(0, MAX_SPOKEN_LENGTH)}…` : text;
  if (!attachments) return cut;
  const files = tCount('a11y.attachments', attachments);
  return cut ? `${cut}, ${files}` : files;
}

/**
 * A message someone else sent, told to screen readers like the sound tells it
 * to everyone: read in full when its conversation is on screen, as a mention
 * when it calls the person from another room.
 */
export function announceChatMessage(message: ChatMessage, { viewing, isMention }: { viewing: boolean; isMention: boolean }): void {
  if (!settingsStore.accessibility.announceMessages || message.deletedAt) return;
  if (viewing) {
    announce(t('a11y.messageFrom', { author: message.userNickname, text: spokenText(message.content, message.attachments?.length ?? 0) }));
    return;
  }
  if (!isMention) return;
  const channel = serverStore.getChannel(message.channelId)?.name ?? '';
  announce(t('a11y.mentionFrom', { author: message.userNickname, channel }));
}

/** A direct message arriving in the conversation on screen. */
export function announceDirectMessage(author: string, content: string, attachments: number): void {
  if (!settingsStore.accessibility.announceMessages) return;
  announce(t('a11y.messageFrom', { author, text: spokenText(content, attachments) }));
}

export type CallEvent = 'joined' | 'left' | 'started-sharing' | 'stopped-sharing';

const CALL_EVENT_KEYS = {
  joined: 'a11y.callJoined',
  left: 'a11y.callLeft',
  'started-sharing': 'a11y.callStartedSharing',
  'stopped-sharing': 'a11y.callStoppedSharing',
} as const;

/** What happens in the call: the same moments its sounds mark. Read before the person leaves the list. */
export function announceCallEvent(event: CallEvent, sessionId: string): void {
  if (!settingsStore.accessibility.announceCalls) return;
  const participant = participantManager.get(sessionId);
  if (!participant) return;
  announce(t(CALL_EVENT_KEYS[event], { name: participantManager.displayName(participant) }));
}
