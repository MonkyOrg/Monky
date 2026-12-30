import { AccessibilityInfo, AppState } from 'react-native';
import type { ChatMessage, MessageConceal } from '@monky/shared';
import { callAnnouncement, chatMessageAnnouncement, directMessageAnnouncement, type CallEvent } from '@monky/client-core';
import { preferences } from './preferences';

/**
 * What a screen reader is told about things that happen away from the focus,
 * as the desktop's Accessibility tab sets it: new messages and the call.
 * Nothing is said while the app is in the background.
 */
function say(text: string | null): void {
  if (text && AppState.currentState === 'active') AccessibilityInfo.announceForAccessibility(text);
}

export function announceChatMessage(message: ChatMessage, context: { viewing: boolean; isMention: boolean; channelName: string }): void {
  if (preferences().accessibility.announceMessages) say(chatMessageAnnouncement(message, context));
}

export function announceDirectMessage(author: string, content: string, attachments: number, concealed?: MessageConceal | null): void {
  if (preferences().accessibility.announceMessages) say(directMessageAnnouncement(author, content, attachments, concealed));
}

export function announceCallEvent(event: CallEvent, name: string): void {
  if (preferences().accessibility.announceCalls) say(callAnnouncement(event, name));
}
