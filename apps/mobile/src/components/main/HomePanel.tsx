import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { resolveImageUrl } from '@monky/client-core';
import { useDirectMessages } from '../../app/useDirectMessages';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { openPersonActions, peerName } from '../friendActions';
import { Avatar, Icon, StatusDot } from '../ui';
import { t } from '../../i18n';

/**
 * Home's column, as the web draws it on a phone: the "Direct messages" heading, the way to the
 * friends page and the open conversations, each with its unread count and a button that closes it.
 */
export function HomePanel({ onFriends, onConversation }: { onFriends: () => void; onConversation: (peer: string) => void }) {
  const dms = useDirectMessages(['changed', 'presence', 'typing']);
  const requests = dms?.incomingRequests() ?? 0;
  const me = dms?.snapshot.me?.publicKey;
  const conversations = dms && !dms.loading ? dms.conversationList() : [];

  return (
    <FlatList
      style={styles.panel}
      contentContainerStyle={styles.content}
      data={conversations}
      keyExtractor={conversation => conversation.peer}
      ListHeaderComponent={(
        <View>
          <Text style={styles.heading} accessibilityRole="header">{t('home.directMessages')}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={requests ? `${t('home.friendsTitle')}, ${requests}` : t('home.friendsTitle')}
            onPress={onFriends} style={({ pressed }) => [styles.friends, pressed && styles.pressed]}>
            <Icon name="people-outline" size={20} color={colors.textPrimary} />
            <Text style={styles.friendsText}>{t('home.friendsTitle')}</Text>
            {requests ? <View style={styles.count}><Text style={styles.countText}>{requests > 99 ? '99+' : requests}</Text></View> : null}
          </Pressable>
          <Text style={styles.label}>{t('home.directMessages').toUpperCase()}</Text>
          {!dms || dms.loading ? <ActivityIndicator style={styles.loading} color={colors.accentPrimary} /> : null}
        </View>
      )}
      ListEmptyComponent={dms && !dms.loading ? <Text style={styles.empty}>{t('home.dmEmpty')}</Text> : undefined}
      renderItem={({ item: conversation }) => {
        if (!dms) return null;
        const { peer } = conversation;
        const name = peerName(dms, peer);
        const online = dms.isOnline(peer);
        const lastMessage = conversation.lastMessageConcealed ? t('chat.concealed') : conversation.lastMessagePreview;
        const preview = dms.isTyping(peer) ? t('dm.typing')
          : conversation.lastMessageAuthor === me ? t('dm.youSaid', { text: lastMessage }) : lastMessage;
        const avatar = resolveImageUrl(dms.peer(peer)?.avatar ?? null, '');
        return (
          <View style={styles.row}>
            <Pressable accessibilityRole="button"
              accessibilityLabel={conversation.unread ? `${name}, ${t('dm.unread', { count: conversation.unread })}` : name}
              onPress={() => onConversation(peer)} onLongPress={() => openPersonActions(dms, peer, name, () => onConversation(peer))}
              style={({ pressed }) => [styles.open, pressed && styles.pressed]}>
              <View>
                <Avatar name={name} uri={avatar} size={44} />
                <View style={styles.dot}><StatusDot tone={online ? 'online' : 'offline'} /></View>
              </View>
              <View style={styles.text}>
                <Text style={[styles.name, conversation.unread ? styles.unread : null]} numberOfLines={1}>{name}</Text>
                {preview ? <Text style={styles.preview} numberOfLines={1}>{preview}</Text> : null}
              </View>
              {conversation.unread ? (
                <View style={styles.count}><Text style={styles.countText}>{conversation.unread > 99 ? '99+' : conversation.unread}</Text></View>
              ) : null}
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`${t('home.closeConversation')}: ${name}`}
              onPress={() => dms.hide(peer)} style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
              <Icon name="close" size={18} color={colors.textMuted} />
            </Pressable>
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  panel: { flex: 1 },
  content: { paddingHorizontal: spacing.sm, paddingBottom: spacing.md },
  heading: {
    fontFamily: fonts.bold, fontSize: fontSize.hero, color: colors.textPrimary,
    paddingTop: 22, paddingBottom: spacing.lg, paddingHorizontal: spacing.sm,
  },
  friends: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44, paddingHorizontal: spacing.md,
    borderRadius: radius.lg, backgroundColor: colors.bgCard,
  },
  friendsText: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.title, color: colors.textPrimary },
  label: {
    fontFamily: fonts.bold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5,
    paddingTop: spacing.xl, paddingBottom: spacing.xs, paddingHorizontal: spacing.sm,
  },
  loading: { marginTop: spacing.lg },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted, padding: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center' },
  open: {
    flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 72, paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm, borderRadius: radius.lg,
  },
  pressed: { backgroundColor: colors.bgCardHover },
  dot: { position: 'absolute', right: -2, bottom: -2, padding: 2, borderRadius: radius.full, backgroundColor: colors.bgSidebar },
  text: { flex: 1, gap: 2 },
  name: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textSecondary },
  unread: { color: colors.textPrimary },
  preview: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted },
  count: {
    minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: radius.full, backgroundColor: colors.danger,
    alignItems: 'center', justifyContent: 'center',
  },
  countText: { fontFamily: fonts.bold, fontSize: fontSize.xs, color: colors.textPrimary },
  close: { width: 44, height: 44, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
});
