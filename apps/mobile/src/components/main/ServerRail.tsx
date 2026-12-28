import { useRef } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { resolveImageUrl, serverAddressKey } from '@monky/client-core';
import { monky, type MobileSession, type SavedServer } from '../../app/monky';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { measureAnchor, type AnchorRect, type ViewHandle } from '../Menu';
import { Icon } from '../ui';
import { t } from '../../i18n';
import { sessionStatus } from './sessionStatus';

/** What the rail has chosen: Home (friends and direct messages) or one saved server, by its address key. */
export type RailSelection = 'home' | string;

const AVATAR = 44;

/** A saved server's connection as the rail's corner dot says it: online, checking or offline. */
const DOT_COLORS = { online: colors.success, pending: colors.textMuted, offline: colors.danger } as const;

/** The marker on a server's top corner: its call, an unread mention, or unread messages. */
function Badge({ session }: { session: MobileSession | undefined }) {
  if (!session) return null;
  if (monky.call?.session === session) {
    return <View style={[styles.badge, styles.callBadge]}><Icon name="volume-up" size={11} color={colors.textPrimary} /></View>;
  }
  const { chat } = session.stores;
  if (chat.hasAnyMention()) return <View style={[styles.badge, styles.dotBadge, { backgroundColor: colors.danger }]} />;
  if (chat.hasAnyUnread()) return <View style={[styles.badge, styles.dotBadge, { backgroundColor: colors.textPrimary }]} />;
  return null;
}

function ServerButton({ server, selected, joining, onPress, onMenu }: {
  server: SavedServer; selected: boolean; joining: boolean; onPress: () => void; onMenu: (anchor: AnchorRect) => void;
}) {
  const button = useRef<ViewHandle>(null);
  const session = monky.sessionFor(server);
  const status = sessionStatus(session);
  const details = session?.stores.server.serverDetails;
  const icon = session && details?.iconUrl ? resolveImageUrl(details.iconUrl, session.client.getHttpBaseUrl()) : null;
  const name = details?.name || server.name;
  const unread = !!session && (session.stores.chat.hasAnyUnread() || session.stores.chat.hasAnyMention());
  return (
    <View style={styles.item}>
      <View style={[styles.pill, selected ? styles.pillSelected : unread ? styles.pillUnread : null]} />
      <Pressable ref={button} accessibilityRole="button" accessibilityLabel={`${name}, ${status.label}`} accessibilityHint={t('home.serverMenuHint')}
        accessibilityState={{ selected, busy: joining }} onPress={onPress} onLongPress={() => measureAnchor(button.current, onMenu)} disabled={joining}
        style={({ pressed }) => [styles.avatar, (selected || pressed) && styles.avatarSelected, pressed && styles.avatarPressed]}>
        {icon ? <Image source={{ uri: icon }} style={[StyleSheet.absoluteFill, styles.icon, selected && styles.iconSelected]} />
          : <Text style={styles.initial}>{Array.from(name.trim())[0]?.toUpperCase() ?? '?'}</Text>}
        {joining ? <View style={styles.joining}><ActivityIndicator color={colors.textPrimary} /></View> : null}
        <View style={[styles.statusDot, { backgroundColor: DOT_COLORS[joining ? 'pending' : status.tone] }]} />
        <Badge session={session} />
      </Pressable>
    </View>
  );
}

/**
 * The web's server rail: Home with its badge, the official Discord (only on the computer), the
 * saved servers with their connection dot and unread markers, and the button that adds one.
 * Holding a server opens its menu.
 */
export function ServerRail({ selected, homeBadge, joining, onHome, onHomeMenu, onServer, onServerMenu, onDiscord, onAdd }: {
  selected: RailSelection;
  homeBadge: number;
  joining: string | null;
  onHome: () => void;
  onHomeMenu: (anchor: AnchorRect) => void;
  onServer: (server: SavedServer) => void;
  onServerMenu: (server: SavedServer, anchor: AnchorRect) => void;
  onDiscord: () => void;
  onAdd: () => void;
}) {
  const homeButton = useRef<ViewHandle>(null);
  const home = selected === 'home';
  return (
    <ScrollView style={styles.rail} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={styles.item}>
        <View style={[styles.pill, home && styles.pillSelected]} />
        <Pressable ref={homeButton} accessibilityRole="button"
          accessibilityLabel={homeBadge ? `${t('main.homeTitle')}, ${homeBadge}` : t('main.homeTitle')}
          accessibilityState={{ selected: home }} onPress={onHome} onLongPress={() => measureAnchor(homeButton.current, onHomeMenu)}
          style={({ pressed }) => [styles.avatar, home && styles.homeSelected, pressed && !home && styles.avatarPressed]}>
          <Icon name="home" size={24} color={home ? colors.textPrimary : colors.textSecondary} />
          {homeBadge ? <View style={styles.count}><Text style={styles.countText}>{homeBadge > 99 ? '99+' : homeBadge}</Text></View> : null}
        </Pressable>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={`${t('desktopOnly.feature.discordWeb')}, ${t('desktopOnly.tooltip')}`}
        accessibilityState={{ disabled: true }} onPress={onDiscord} style={({ pressed }) => [styles.avatar, styles.locked, pressed && styles.avatarPressed]}>
        <Icon name="discord" size={24} color={colors.accentPrimary} />
      </Pressable>
      <View style={styles.divider} />
      {monky.servers().map(server => {
        const key = serverAddressKey(server);
        return (
          <ServerButton key={key} server={server} selected={selected === key} joining={joining === key}
            onPress={() => onServer(server)} onMenu={anchor => onServerMenu(server, anchor)} />
        );
      })}
      <Pressable accessibilityRole="button" accessibilityLabel={t('addServer.title')} onPress={onAdd}
        style={({ pressed }) => [styles.add, pressed && styles.addPressed]}>
        {({ pressed }) => <Icon name="add" size={24} color={pressed ? colors.textPrimary : colors.accentPrimary} />}
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  rail: { width: 64, flexGrow: 0, backgroundColor: colors.bgApp },
  content: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.md },
  item: { width: 64, alignItems: 'center', justifyContent: 'center' },
  pill: {
    position: 'absolute', left: 0, width: 4, height: 0, borderTopRightRadius: radius.sm, borderBottomRightRadius: radius.sm,
    backgroundColor: colors.textPrimary,
  },
  pillSelected: { height: 40 },
  pillUnread: { height: 8 },
  avatar: {
    width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, backgroundColor: colors.bgCard,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarSelected: { borderRadius: radius.xl },
  avatarPressed: { backgroundColor: colors.accentPrimary },
  homeSelected: { borderRadius: radius.xl, backgroundColor: colors.accentPrimary },
  locked: { opacity: 0.6 },
  icon: { borderRadius: AVATAR / 2 },
  iconSelected: { borderRadius: radius.xl },
  initial: { fontFamily: fonts.bold, fontSize: fontSize.title, color: colors.textPrimary },
  joining: {
    ...StyleSheet.absoluteFill, borderRadius: radius.xl, alignItems: 'center', justifyContent: 'center',
    backgroundColor: translucent(colors.bgApp, 60),
  },
  statusDot: {
    position: 'absolute', right: -1, bottom: -1, width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: colors.bgApp,
  },
  badge: {
    position: 'absolute', top: -3, right: -3, borderRadius: radius.full, borderWidth: 2, borderColor: colors.bgApp,
    alignItems: 'center', justifyContent: 'center',
  },
  callBadge: { width: 18, height: 18, backgroundColor: colors.success },
  dotBadge: { width: 12, height: 12 },
  count: {
    position: 'absolute', top: -5, right: -5, minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: radius.full,
    borderWidth: 2, borderColor: colors.bgApp, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center',
  },
  countText: { fontFamily: fonts.bold, fontSize: fontSize.tiny, color: colors.textPrimary },
  divider: { width: 32, height: 2, borderRadius: radius.sm, backgroundColor: colors.borderColor },
  add: {
    width: AVATAR, height: AVATAR, borderRadius: AVATAR / 2, borderWidth: 1, borderStyle: 'dashed',
    borderColor: translucent(colors.accentPrimary, 55), backgroundColor: translucent(colors.accentPrimary, 10),
    alignItems: 'center', justifyContent: 'center',
  },
  addPressed: { backgroundColor: colors.accentPrimary, borderRadius: radius.lg },
});
