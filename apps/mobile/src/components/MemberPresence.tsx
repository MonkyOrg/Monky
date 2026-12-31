import { StyleSheet, Text, View } from 'react-native';
import { Permission, type CustomStatus, type UserSummary } from '@monky/shared';
import {
  memberPresenceKind, memberPresenceText, presenceStatusOf, publishedCustomStatus, visibleCustomStatus, type MemberPresenceKind,
} from '@monky/client-core';
import type { MobileSession } from '../app/monky';
import { ownPresence } from '../app/ownProfile';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, translucent } from '../theme';
import { StatusDot, type DotShape } from './ui';

export interface MemberPresence {
  kind: MemberPresenceKind;
  text: string;
  customStatus: CustomStatus | null;
  offline: boolean;
  inVoice: boolean;
}

/**
 * How a member shows right now. Someone in a private room this person cannot
 * see shows as offline, so the list never gives away who is in there (#401).
 */
export function memberPresence(session: MobileSession, member: UserSummary): MemberPresence {
  const { server, participants } = session.stores;
  const voice = participants.getByUserId(member.id)?.voiceState;
  const hidden = !!voice && !server.hasPermission(Permission.VIEW_CHANNEL, voice.channelId);
  const offline = member.status === 'DISCONNECTED' || hidden;
  const inVoice = !!voice && !hidden;
  const reconnecting = !offline && participants.isUserReconnecting(member.id);
  const customStatus = offline ? null : visibleCustomStatus(member);
  const kind = memberPresenceKind(member, { offline, inVoice, reconnecting });
  return { kind, text: memberPresenceText(kind, customStatus, inVoice), customStatus, offline, inVoice };
}

/** The person's own presence where no server tells it: the status they chose on this phone. */
export function ownPresenceView(): MemberPresence {
  const settings = ownPresence();
  const kind = presenceStatusOf(settings);
  const customStatus = publishedCustomStatus(settings);
  return { kind, text: memberPresenceText(kind, customStatus, false), customStatus, offline: false, inVoice: false };
}

const DOT_TONE: Record<MemberPresenceKind, 'online' | 'pending' | 'offline'> = {
  online: 'online',
  voice: 'online',
  custom: 'online',
  brb: 'pending',
  reconnecting: 'pending',
  invisible: 'offline',
  offline: 'offline',
};

/** With "Status shapes" on: online stays a circle, in a call a square, away or reconnecting a diamond, offline a ring. */
const DOT_SHAPE: Record<MemberPresenceKind, DotShape> = {
  online: 'circle',
  custom: 'circle',
  voice: 'square',
  brb: 'diamond',
  reconnecting: 'diamond',
  invisible: 'ring',
  offline: 'ring',
};

/** The dot on a member's picture, in the colour of their custom status when they set one. */
export function PresenceDot({ presence }: { presence: MemberPresence }) {
  return <StatusDot tone={DOT_TONE[presence.kind]} shape={DOT_SHAPE[presence.kind]}
    color={presence.kind === 'custom' ? presence.customStatus?.color : undefined} />;
}

export function BrbTag() {
  return <Text style={[styles.tag, styles.brb]} accessibilityLabel={t('main.statusBrb')}>{t('main.brbTag')}</Text>;
}

/** What sits next to a name: the BRB tag, or the emoji and tag of a custom status the person chose to show. */
export function PresenceTag({ member, presence }: { member: UserSummary; presence: MemberPresence }) {
  if (presence.offline) return null;
  if (member.brb && !member.invisible) return <BrbTag />;
  const status = presence.customStatus;
  if (!status) return null;
  const emoji = status.showEmoji ? status.emoji : undefined;
  const tag = status.showTag ? status.tag : undefined;
  if (!emoji && !tag) return null;
  const label = status.text ?? [status.emoji, status.tag].filter(Boolean).join(' ');
  return (
    <View style={styles.custom} accessible accessibilityRole="image" accessibilityLabel={t('customStatus.aria', { status: label })}>
      {emoji ? <Text style={styles.emoji}>{emoji}</Text> : null}
      {tag ? <Text style={[styles.tag, tagColors(status.color)]}>{tag}</Text> : null}
    </View>
  );
}

function tagColors(color: string) {
  return { color, backgroundColor: translucent(color, 18), borderColor: translucent(color, 40) };
}

const styles = StyleSheet.create({
  custom: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  emoji: { fontSize: fontSize.md },
  tag: {
    fontFamily: fonts.bold, fontSize: fontSize.tiny, borderWidth: 1, borderRadius: radius.sm, paddingHorizontal: 4, overflow: 'hidden',
  },
  brb: tagColors(colors.warning),
});
