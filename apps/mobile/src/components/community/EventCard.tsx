import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ServerEventPublic } from '@monky/shared';
import { eventImagePaths, eventLocationName, resolveImageUrl } from '@monky/client-core';
import type { MobileSession } from '../../app/monky';
import { getLanguage, t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { Icon, type IconName } from '../ui';

export const LOCATION_ICONS: Record<ServerEventPublic['location']['kind'], IconName> = { voice: 'volume-up', text: 'tag', external: 'place' };

/** When an event happens, as the desktop's card says it: the start of one scheduled, or its state. */
export function eventWhen(event: Pick<ServerEventPublic, 'status' | 'startsAt'>): string {
  return event.status === 'scheduled'
    ? t('community.beginsAt', { date: new Date(event.startsAt).toLocaleString(getLanguage(), { dateStyle: 'short', timeStyle: 'short' }) })
    : t(`community.${event.status}`);
}

/** The cover images of an event, as addresses on its server. */
export function eventImageUrls(session: MobileSession, event: ServerEventPublic): string[] {
  return eventImagePaths(event).flatMap(path => resolveImageUrl(path, session.client.getHttpBaseUrl()) ?? []);
}

/** A badge for what only some members see. */
export function PrivateBadge() {
  return (
    <View style={styles.private}>
      <Icon name="lock" size={12} color={colors.textMuted} />
      <Text style={styles.privateText}>{t('audience.privateBadge')}</Text>
    </View>
  );
}

/** What the card shows of an event, so one not saved yet can be reviewed as a card too. */
export type EventCardContent = Pick<ServerEventPublic, 'status' | 'startsAt' | 'title' | 'description' | 'location' | 'audience' | 'interestedCount'>;

/** One event in a list: its cover, state, title, place and how many care, opening the event when pressed. */
export function EventCard({ session, event, cover, onPress }: {
  session: MobileSession;
  event: EventCardContent;
  cover?: string;
  /** Without it the card is only a preview. */
  onPress?: () => void;
}) {
  const place = eventLocationName(session.stores.server, event);
  return (
    <Pressable accessibilityRole={onPress ? 'button' : undefined} disabled={!onPress} accessibilityLabel={`${event.title}, ${eventWhen(event)}, ${place}`} onPress={onPress}
      style={({ pressed }) => [styles.card, event.status === 'active' && styles.active, pressed && styles.pressed]}>
      {cover ? <Image source={{ uri: cover }} style={styles.cover} resizeMode="cover" accessibilityIgnoresInvertColors /> : null}
      <View style={styles.body}>
        <View style={styles.meta}>
          <Icon name="event" size={16} color={event.status === 'active' ? colors.success : colors.accentPrimary} />
          <Text style={[styles.when, event.status === 'active' && styles.live]} numberOfLines={1}>{eventWhen(event)}</Text>
          {event.audience.visibility === 'private' ? <PrivateBadge /> : null}
          <View style={styles.count} accessibilityLabel={t('community.interestedCount', { count: event.interestedCount })}>
            <Icon name="group" size={14} color={colors.textMuted} />
            <Text style={styles.countText}>{event.interestedCount}</Text>
          </View>
        </View>
        <Text style={styles.title} numberOfLines={2}>{event.title}</Text>
        {event.description ? <Text style={styles.description} numberOfLines={2}>{event.description}</Text> : null}
        <View style={styles.place}>
          <Icon name={LOCATION_ICONS[event.location.kind]} size={16} color={colors.textMuted} />
          <Text style={styles.placeText} numberOfLines={1}>{place}</Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.md, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor, overflow: 'hidden' },
  active: { borderColor: colors.success },
  pressed: { backgroundColor: colors.bgCardHover },
  cover: { width: '100%', aspectRatio: 5 / 2 },
  body: { padding: spacing.md, gap: spacing.xs },
  meta: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  when: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.accentPrimary },
  live: { color: colors.success },
  count: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 2 },
  countText: { fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textMuted },
  title: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  description: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  place: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  placeText: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  private: {
    flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.full,
    backgroundColor: translucent(colors.textMuted, 15),
  },
  privateText: { fontFamily: fonts.medium, fontSize: fontSize.xs, color: colors.textMuted },
});
