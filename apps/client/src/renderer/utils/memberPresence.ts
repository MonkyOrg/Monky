import { Permission, type CustomStatus, type UserSummary } from '@monky/shared';
import { memberPresenceKind, memberPresenceText, visibleCustomStatus, type MemberPresenceKind } from '@monky/client-core';
import { participantManager } from '../core/ParticipantManager';
import { serverStore } from '../stores/serverStore';

export interface MemberPresence {
  kind: MemberPresenceKind;
  text: string;
  customStatus: CustomStatus | null;
  offline: boolean;
  inVoice: boolean;
  reconnecting: boolean;
}

/**
 * How a member shows right now. Someone in a private room this person cannot
 * see shows as offline, so the list never gives away who is in there (#401).
 */
export function memberPresence(member: UserSummary): MemberPresence {
  const voice = participantManager.getByUserId(member.id)?.voiceState;
  const hidden = !!voice && !serverStore.hasPermission(Permission.VIEW_CHANNEL, voice.channelId);
  const offline = member.status === 'DISCONNECTED' || hidden;
  const inVoice = !!voice && !hidden;
  const reconnecting = !offline && participantManager.isUserReconnecting(member.id);
  const customStatus = offline ? null : visibleCustomStatus(member);
  const kind = memberPresenceKind(member, { offline, inVoice, reconnecting });
  return { kind, text: memberPresenceText(kind, customStatus, inVoice), customStatus, offline, inVoice, reconnecting };
}
