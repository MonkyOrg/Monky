import type { ChatMessage, MessageConceal } from '@monky/shared';
import { callAnnouncement, chatMessageAnnouncement, directMessageAnnouncement, type CallEvent } from '@monky/client-core';
import { participantManager } from './ParticipantManager';
import { serverStore } from '../stores/serverStore';
import { settingsStore } from '../stores/settingsStore';
import { announce } from '../utils/a11y';

export type { CallEvent };

/**
 * A message someone else sent, told to screen readers like the sound tells it
 * to everyone: read in full when its conversation is on screen, as a mention
 * when it calls the person from another room.
 */
export function announceChatMessage(message: ChatMessage, { viewing, isMention }: { viewing: boolean; isMention: boolean }): void {
  if (!settingsStore.accessibility.announceMessages) return;
  const text = chatMessageAnnouncement(message, { viewing, isMention, channelName: serverStore.getChannel(message.channelId)?.name ?? '' });
  if (text) announce(text);
}

/** A direct message arriving in the conversation on screen. */
export function announceDirectMessage(author: string, content: string, attachments: number, concealed?: MessageConceal | null): void {
  if (!settingsStore.accessibility.announceMessages) return;
  announce(directMessageAnnouncement(author, content, attachments, concealed));
}

/** What happens in the call: the same moments its sounds mark. Read before the person leaves the list. */
export function announceCallEvent(event: CallEvent, sessionId: string): void {
  if (!settingsStore.accessibility.announceCalls) return;
  const participant = participantManager.get(sessionId);
  if (!participant) return;
  announce(callAnnouncement(event, participantManager.displayName(participant)));
}
