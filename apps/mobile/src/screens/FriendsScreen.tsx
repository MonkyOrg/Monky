import { useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { friendPlacesText, resolveImageUrl } from '@monky/client-core';
import type { DmPeerView } from '@monky/shared';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { HeaderTitle } from '../components/CompactHeader';
import { peerName, runDm } from '../components/friendActions';
import { measureAnchor, type ViewHandle } from '../components/Menu';
import { PersonMenu, type PersonMenuTarget } from '../components/PersonMenu';
import { Avatar, Icon, StatusDot, type IconName } from '../components/ui';
import { i18nEvents, t, type TranslationKey } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

type FriendsTab = 'online' | 'all' | 'pending' | 'blocked';

const EMPTY: Record<FriendsTab, { icon: IconName; title: TranslationKey; text: TranslationKey }> = {
  online: { icon: 'person-add', title: 'home.emptyAvailableTitle', text: 'home.emptyAvailableDescTouch' },
  all: { icon: 'group-add', title: 'home.emptyAllTitle', text: 'home.emptyAllDescTouch' },
  pending: { icon: 'hourglass-empty', title: 'home.emptyPendingTitle', text: 'home.emptyPendingDesc' },
  blocked: { icon: 'block', title: 'home.emptyBlockedTitle', text: 'home.emptyBlockedDesc' },
};

function Tab({ label, count, alert = false, selected, onPress }: { label: string; count: number; alert?: boolean; selected: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="tab" accessibilityLabel={`${label}, ${count}`} accessibilityState={{ selected }} onPress={onPress}
      style={[styles.tab, selected && styles.tabSelected]}>
      <Text style={[styles.tabText, selected && styles.tabTextSelected]}>{label}</Text>
      <Text style={[styles.count, alert && styles.countAlert]}>{count}</Text>
    </Pressable>
  );
}

/** Someone in the list: a card with their picture, where the friendship stands and the buttons that answer it. */
function PersonRow({ peer, name, detail, online, actions, onPress, onMenu }: {
  peer: DmPeerView;
  name: string;
  detail: string;
  /** Known only for friends. */
  online?: boolean;
  actions: Array<{ icon: IconName; label: string; run: () => void }>;
  onPress?: () => void;
  /** Absent when there is nothing else to do with them. */
  onMenu?: (view: ViewHandle | null) => void;
}) {
  const row = useRef<ViewHandle>(null);
  const more = useRef<ViewHandle>(null);
  return (
    <Pressable ref={row} accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={`${name}, ${detail}`} disabled={!onPress && !onMenu}
      onPress={onPress} onLongPress={onMenu ? () => onMenu(row.current) : undefined}
      style={({ pressed }) => [styles.row, pressed && onPress ? styles.rowPressed : null]}>
      <View>
        <Avatar uri={resolveImageUrl(peer.avatar ?? null, '')} size={40} />
        {online === undefined ? null : <View style={styles.dot}><StatusDot tone={online ? 'online' : 'offline'} /></View>}
      </View>
      <View style={styles.text}>
        <Text style={styles.name} numberOfLines={1}>{name}</Text>
        <Text style={styles.detail} numberOfLines={1}>{detail}</Text>
      </View>
      {actions.map(action => (
        <Pressable key={action.icon} accessibilityRole="button" accessibilityLabel={`${action.label}: ${name}`} hitSlop={4} onPress={action.run}
          style={({ pressed }) => [styles.action, pressed && styles.actionPressed]}>
          <Icon name={action.icon} size={20} />
        </Pressable>
      ))}
      {onMenu ? (
        <Pressable ref={more} accessibilityRole="button" accessibilityLabel={`${t('home.moreActions')}: ${name}`} hitSlop={4} onPress={() => onMenu(more.current)}
          style={({ pressed }) => [styles.action, pressed && styles.actionPressed]}>
          <Icon name="more-vert" size={20} />
        </Pressable>
      ) : null}
    </Pressable>
  );
}

/** Friends and friend requests, as the web's friends page (#743); the conversations stay on Home. */
export function FriendsScreen({ navigation }: ScreenProps<'Friends'>) {
  const dms = useDirectMessages(['changed', 'presence']);
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['sessions.changed']);
  const [chosen, setChosen] = useState<FriendsTab>('online');
  const [menu, setMenu] = useState<PersonMenuTarget | null>(null);

  useLayoutEffect(() => {
    navigation.setOptions({ headerTitle: () => <HeaderTitle icon="group" text={t('home.friendsTitle')} /> });
  });

  if (!dms || dms.loading) {
    return <View style={[styles.screen, styles.center]}><ActivityIndicator color={colors.accentPrimary} /></View>;
  }

  const friends = dms.friends();
  const pending = dms.pending();
  const blocked = dms.blocked();
  const lists: Record<FriendsTab, DmPeerView[]> = {
    online: friends.filter(peer => dms.isOnline(peer.publicKey)), all: friends, pending, blocked,
  };
  const tab = chosen === 'blocked' && blocked.length === 0 ? 'online' : chosen;
  const empty = EMPTY[tab];
  const open = (peer: string) => navigation.navigate('Dm', { peer });

  const renderPerson = (peer: DmPeerView) => {
    const id = peer.publicKey;
    const name = peerName(dms, id);
    const onMenu = (view: ViewHandle | null) => measureAnchor(view, anchor => setMenu({ peer: id, name, anchor }));
    if (tab === 'blocked') {
      return (
        <PersonRow peer={peer} name={name} detail={t('home.blockedUser')} actions={[
          { icon: 'lock-open', label: t('home.unblockUser'), run: () => void runDm(dms.unblock(id), name, t('dm.unblocked', { nickname: name })) },
        ]} />
      );
    }
    if (tab === 'pending') {
      const incoming = peer.relation === 'incoming';
      return (
        <PersonRow peer={peer} name={name} detail={t(incoming ? 'home.pendingIncoming' : 'home.pendingOutgoing')} onMenu={onMenu} actions={incoming ? [
          { icon: 'check', label: t('home.acceptRequest'), run: () => void runDm(dms.acceptFriend(id), name, t('dm.accepted', { nickname: name })) },
          { icon: 'close', label: t('home.declineRequest'), run: () => void runDm(dms.declineFriend(id), name) },
        ] : [
          { icon: 'close', label: t('home.cancelRequest'), run: () => void runDm(dms.cancelFriendRequest(id), name) },
        ]} />
      );
    }
    const online = dms.isOnline(id);
    return (
      <PersonRow peer={peer} name={name} detail={online ? friendPlacesText(dms.placesOf(id)) ?? t('main.statusOnline') : t('main.statusOffline')} online={online} onMenu={onMenu}
        onPress={() => open(id)} actions={[{ icon: 'chat', label: t('dm.sendMessage'), run: () => open(id) }]} />
    );
  };

  return (
    <View style={styles.screen}>
      <View style={styles.tabs} accessibilityRole="tablist" accessibilityLabel={t('home.friendsTabsLabel')}>
        <Tab label={t('home.tabAvailable')} count={lists.online.length} selected={tab === 'online'} onPress={() => setChosen('online')} />
        <Tab label={t('home.tabAll')} count={friends.length} selected={tab === 'all'} onPress={() => setChosen('all')} />
        <Tab label={t('home.tabPending')} count={pending.length} alert={pending.some(peer => peer.relation === 'incoming')}
          selected={tab === 'pending'} onPress={() => setChosen('pending')} />
        {blocked.length > 0 ? <Tab label={t('home.tabBlocked')} count={blocked.length} selected={tab === 'blocked'} onPress={() => setChosen('blocked')} /> : null}
      </View>
      <FlatList
        data={lists[tab]}
        keyExtractor={peer => peer.publicKey}
        contentContainerStyle={styles.list}
        renderItem={({ item }) => renderPerson(item)}
        ListEmptyComponent={(
          <View style={styles.empty}>
            <View style={styles.emptyIcon}><Icon name={empty.icon} size={48} color={colors.accentPrimary} /></View>
            <Text style={styles.emptyTitle}>{t(empty.title)}</Text>
            <Text style={styles.emptyText}>{t(empty.text)}</Text>
          </View>
        )}
      />
      <PersonMenu dms={dms} target={menu} align="end" onClose={() => setMenu(null)} onConversation={open} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  center: { alignItems: 'center', justifyContent: 'center' },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingHorizontal: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.borderColor },
  tab: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.sm,
    borderBottomWidth: 2, borderBottomColor: 'transparent',
  },
  tabSelected: { borderBottomColor: colors.accentPrimary },
  tabText: { fontFamily: fonts.bold, fontSize: fontSize.md, color: colors.textSecondary },
  tabTextSelected: { color: colors.textPrimary },
  count: {
    minWidth: 20, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.full, overflow: 'hidden', textAlign: 'center',
    fontFamily: fonts.bold, fontSize: fontSize.xs, color: colors.textMuted, backgroundColor: colors.bgCard,
  },
  countAlert: { color: colors.white, backgroundColor: colors.danger },
  list: { flexGrow: 1, gap: spacing.sm, padding: spacing.md },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  rowPressed: { backgroundColor: colors.bgCardHover },
  dot: { position: 'absolute', right: -2, bottom: -2, padding: 2, borderRadius: radius.full, backgroundColor: colors.bgCard },
  text: { flex: 1, gap: 2, marginLeft: spacing.xs },
  name: { fontFamily: fonts.bold, fontSize: fontSize.lg, color: colors.textPrimary },
  detail: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  action: { width: 36, height: 36, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bgPanel },
  actionPressed: { backgroundColor: colors.bgActive },
  empty: { flex: 1, minHeight: 320, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyIcon: { opacity: 0.85, marginBottom: spacing.md },
  emptyTitle: { fontFamily: fonts.bold, fontSize: fontSize.display, color: colors.textPrimary, textAlign: 'center', marginBottom: spacing.sm },
  emptyText: { fontFamily: fonts.regular, fontSize: fontSize.md, lineHeight: 20, color: colors.textSecondary, textAlign: 'center' },
});
