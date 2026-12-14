import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  canCreateLiveAction, communityBannerItems, communityBannerTitle, communityLiveCount, communityUpcomingCount,
  eventLocationName, type CommunityBannerItem,
} from '@monky/client-core';
import { hiddenActivity, useCommunity } from '../../app/community';
import type { MobileSession } from '../../app/monky';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { Button, Icon } from '../ui';
import { LOCATION_ICONS } from './EventCard';

/**
 * What the desktop shows above a server's channels: a banner for what is
 * happening now (an event started, a live action, poll or form), which the
 * person may close or step through, and the way into events and live actions.
 */
export function CommunityStrip({ session, onOpenItem, onOpenList }: {
  session: MobileSession;
  onOpenItem: (item: CommunityBannerItem) => void;
  onOpenList: (tab: 'events' | 'live') => void;
}) {
  const snapshot = useCommunity(session);
  const hidden = useMemo(() => hiddenActivity(session), [session]);
  const [, setHiddenCount] = useState(0);
  const [index, setIndex] = useState(0);
  if (!snapshot) return null;
  const { server } = session.stores;
  const items = communityBannerItems(snapshot, hidden);
  const at = items.length ? Math.min(index, items.length - 1) : 0;
  const item = items[at];
  const enabled = snapshot.settings.eventsEnabled;
  const liveCount = communityLiveCount(snapshot);
  const eventCount = communityUpcomingCount(snapshot);
  const canCreate = enabled && canCreateLiveAction(server);
  const activeEvent = snapshot.events.some(event => event.status === 'active');
  if (!item && !enabled && !liveCount && !canCreate) return null;
  return (
    <View style={styles.strip}>
      {item ? (
        <View style={styles.banner} accessibilityLiveRegion="polite">
          <View style={styles.bannerTop}>
            <View style={styles.live}>
              <View style={styles.dot} />
              <Text style={styles.liveText}>{t(item.event ? 'community.active' : 'community.liveActions')}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={t('community.closeBanner')} hitSlop={10}
              onPress={() => { hidden.hide(item.key); setHiddenCount(count => count + 1); }}>
              <Icon name="close" size={20} />
            </Pressable>
          </View>
          <Text style={styles.title} numberOfLines={2}>{communityBannerTitle(item)}</Text>
          {item.event ? (
            <>
              <View style={styles.row}>
                <Icon name={LOCATION_ICONS[item.event.location.kind]} size={16} color={colors.textSecondary} />
                <Text style={styles.meta} numberOfLines={1}>{eventLocationName(server, item.event)}</Text>
              </View>
              <Text style={styles.meta}>{t('community.interestedCount', { count: item.event.interestedCount })}</Text>
            </>
          ) : null}
          <View style={styles.bannerActions}>
            <Button label={t('community.open')} variant="secondary" onPress={() => onOpenItem(item)} />
            {items.length > 1 ? (
              <View style={styles.row}>
                <Pressable accessibilityRole="button" accessibilityLabel={t('community.previous')} hitSlop={8}
                  onPress={() => setIndex((at - 1 + items.length) % items.length)}>
                  <Icon name="chevron-left" size={24} />
                </Pressable>
                <Text style={styles.meta}>{t('community.bannerPosition', { current: at + 1, total: items.length })}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={t('community.next')} hitSlop={8}
                  onPress={() => setIndex((at + 1) % items.length)}>
                  <Icon name="chevron-right" size={24} />
                </Pressable>
              </View>
            ) : null}
          </View>
        </View>
      ) : null}
      <View style={styles.links}>
        <Pressable accessibilityRole="button" accessibilityLabel={eventCount === 0 ? t('community.events') : eventCount === 1
          ? t('community.sidebarOneEvent') : t('community.sidebarEventCount', { count: eventCount })}
          accessibilityHint={enabled ? undefined : t('poll.liveActionsDisabled')}
          onPress={() => onOpenList('events')} style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
          <Icon name="event" size={20} color={enabled ? colors.textSecondary : colors.textMuted} />
          {activeEvent ? <View style={styles.dot} /> : null}
          <Text style={[styles.linkText, !enabled && styles.muted]} numberOfLines={1}>{eventCount === 0 ? t('community.events') : eventCount === 1
            ? t('community.sidebarOneEvent') : t('community.sidebarEventCount', { count: eventCount })}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={liveCount === 0 ? t('community.liveActions')
          : t(liveCount === 1 ? 'community.oneLiveAction' : 'community.liveActionCount', { count: liveCount })}
          onPress={() => onOpenList('live')} style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
          <Icon name="bolt" size={20} color={colors.textSecondary} />
          {liveCount ? <View style={styles.dot} /> : null}
          <Text style={styles.linkText} numberOfLines={1}>{liveCount === 0 ? t('community.liveActions')
            : t(liveCount === 1 ? 'community.oneLiveAction' : 'community.liveActionCount', { count: liveCount })}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  strip: { gap: spacing.sm, marginBottom: spacing.sm },
  banner: {
    gap: spacing.xs, padding: spacing.md, borderRadius: radius.md, borderWidth: 1,
    borderColor: translucent(colors.danger, 40), backgroundColor: colors.bgCard,
  },
  bannerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  live: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  dot: { width: 8, height: 8, borderRadius: radius.full, backgroundColor: colors.danger },
  liveText: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.dangerText, textTransform: 'uppercase' },
  title: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  meta: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  bannerActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.xs },
  // One under the other, as the web lists them above the channels, with a line before the categories.
  links: { paddingBottom: spacing.xs, borderBottomWidth: 1, borderBottomColor: colors.borderColor },
  link: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: 10, borderRadius: radius.md },
  pressed: { backgroundColor: colors.bgPanel },
  linkText: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.title, color: colors.textSecondary },
  muted: { color: colors.textMuted },
});
