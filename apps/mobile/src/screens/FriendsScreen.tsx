import { useLayoutEffect } from 'react';
import { ActivityIndicator, Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { friendPlacesText } from '@monky/client-core';
import type { DmConversationSummary, DmPeerView } from '@monky/shared';
import type { MobileDmStore } from '../app/directMessages';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { openPersonActions, peerName, runDm } from '../components/friendActions';
import { Avatar, Icon, StatusDot } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

type Row =
  | { kind: 'request'; peer: DmPeerView }
  | { kind: 'conversation'; conversation: DmConversationSummary }
  | { kind: 'friend'; peer: DmPeerView };

function rowKey(row: Row): string {
  return row.kind === 'conversation' ? `c:${row.conversation.peer}` : `${row.kind}:${row.peer.publicKey}`;
}

function PersonAvatar({ name, online }: { name: string; online: boolean }) {
  return (
    <View>
      <Avatar name={name} />
      <View style={styles.dot}><StatusDot tone={online ? 'online' : 'offline'} /></View>
    </View>
  );
}

function RequestRow({ dms, peer }: { dms: MobileDmStore; peer: DmPeerView }) {
  const incoming = peer.relation === 'incoming';
  const name = peer.nickname || peerName(dms, peer.publicKey);
  return (
    <View style={styles.row}>
      <Avatar name={name} />
      <View style={styles.text}>
        <Text style={styles.name} numberOfLines={1}>{name}</Text>
        <Text style={styles.meta}>{incoming ? t('dm.incomingRequest') : t('dm.requestPending')}</Text>
      </View>
      {incoming ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('dm.accept')} hitSlop={8} style={styles.action}
          onPress={() => void runDm(dms.acceptFriend(peer.publicKey), name, t('dm.accepted', { nickname: name }))}>
          <Icon name="check" color={colors.success} />
        </Pressable>
      ) : null}
      <Pressable accessibilityRole="button" accessibilityLabel={incoming ? t('dm.decline') : t('dm.cancelRequest')} hitSlop={8} style={styles.action}
        onPress={() => void runDm(incoming ? dms.declineFriend(peer.publicKey) : dms.cancelFriendRequest(peer.publicKey), name)}>
        <Icon name="close" color={colors.dangerText} />
      </Pressable>
    </View>
  );
}

/** Friends, friend requests and direct message conversations (#743). */
export function FriendsScreen({ navigation }: ScreenProps<'Friends'>) {
  const dms = useDirectMessages(['changed', 'presence', 'typing']);
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['sessions.changed']);

  useLayoutEffect(() => {
    navigation.setOptions({ title: t('dm.title') });
  });

  if (!dms || dms.loading) {
    return <View style={[styles.screen, styles.center]}><ActivityIndicator color={colors.accentPrimary} /></View>;
  }

  const me = dms.snapshot.me?.publicKey;
  const open = (peer: string) => navigation.navigate('Dm', { peer });
  const sections: Array<{ key: string; title: string; data: Row[] }> = [
    { key: 'requests', title: t('dm.requests'), data: dms.pending().map(peer => ({ kind: 'request' as const, peer })) },
    { key: 'conversations', title: t('dm.conversations'), data: dms.conversationList().map(conversation => ({ kind: 'conversation' as const, conversation })) },
    { key: 'friends', title: t('dm.friends'), data: dms.friends().map(peer => ({ kind: 'friend' as const, peer })) },
  ].filter(section => section.data.length > 0);

  return (
    <SectionList
      style={styles.screen}
      sections={sections}
      keyExtractor={rowKey}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={styles.list}
      ListEmptyComponent={<Text style={styles.empty}>{t('dm.empty')}</Text>}
      renderSectionHeader={({ section }) => <Text style={styles.header}>{section.title.toUpperCase()}</Text>}
      renderItem={({ item }) => {
        if (item.kind === 'request') return <RequestRow dms={dms} peer={item.peer} />;
        const peer = item.kind === 'conversation' ? item.conversation.peer : item.peer.publicKey;
        const name = peerName(dms, peer);
        const online = dms.isOnline(peer);
        const conversation = item.kind === 'conversation' ? item.conversation : null;
        const lastMessage = conversation?.lastMessageConcealed ? t('chat.concealed') : conversation?.lastMessagePreview ?? '';
        const subtitle = conversation
          ? dms.isTyping(peer) ? t('dm.typing') : conversation.lastMessageAuthor === me
            ? t('dm.youSaid', { text: lastMessage }) : lastMessage
          : online ? friendPlacesText(dms.placesOf(peer)) ?? t('dm.online') : t('dm.offline');
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={conversation?.unread ? `${name}, ${t('dm.unread', { count: conversation.unread })}` : name}
            onPress={() => open(peer)}
            onLongPress={() => openPersonActions(dms, peer, name, () => open(peer))}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <PersonAvatar name={name} online={online} />
            <View style={styles.text}>
              <Text style={[styles.name, conversation?.unread ? styles.unreadName : null]} numberOfLines={1}>{name}</Text>
              <Text style={styles.meta} numberOfLines={1}>{subtitle}</Text>
            </View>
            {conversation?.unread ? <View style={styles.badge}><Text style={styles.badgeText}>{conversation.unread}</Text></View> : null}
          </Pressable>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  center: { alignItems: 'center', justifyContent: 'center' },
  list: { padding: spacing.md, flexGrow: 1 },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary, textAlign: 'center', margin: spacing.xl },
  header: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5, paddingTop: spacing.lg, paddingBottom: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, paddingHorizontal: spacing.xs, borderRadius: radius.md },
  pressed: { backgroundColor: colors.bgCardHover },
  dot: { position: 'absolute', right: -2, bottom: -2, padding: 2, borderRadius: 8, backgroundColor: colors.bgApp },
  text: { flex: 1, gap: 2 },
  name: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  unreadName: { fontFamily: fonts.bold },
  meta: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  action: { padding: spacing.sm, borderRadius: radius.full, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor },
  badge: { minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: radius.full, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontFamily: fonts.bold, fontSize: fontSize.xs, color: colors.textPrimary },
});
