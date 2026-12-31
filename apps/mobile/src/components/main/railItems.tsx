import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { DEFAULT_FOLDER_COLOR, resolveImageUrl, type RailFolderNode } from '@monky/client-core';
import { monky, type MobileSession, type SavedServer } from '../../app/monky';
import { useReducedMotion } from '../../app/motion';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { Icon } from '../ui';
import { sessionStatus } from './sessionStatus';
import type { RailHold } from './useRailDrag';

export const RAIL_WIDTH = 64;
export const RAIL_AVATAR = 44;
export const RAIL_GAP = spacing.sm;
const FOLDER_MS = 180;

/** A saved server's connection as the rail's corner dot says it: online, checking or offline. */
const DOT_COLORS = { online: colors.success, pending: colors.textMuted, offline: colors.danger } as const;

type Unread = 'mention' | 'unread' | null;

function unreadOf(session: MobileSession | undefined): Unread {
  if (session?.stores.chat.hasAnyMention()) return 'mention';
  return session?.stores.chat.hasAnyUnread() ? 'unread' : null;
}

function serverLook(server: SavedServer): { name: string; icon: string | null } {
  const session = monky.sessionFor(server);
  const details = session?.stores.server.serverDetails;
  return {
    name: details?.name || server.name,
    icon: session && details?.iconUrl ? resolveImageUrl(details.iconUrl, session.client.getHttpBaseUrl()) : null,
  };
}

/** The folder's servers that are still saved, in its order. */
export function folderServers(folder: RailFolderNode): SavedServer[] {
  return folder.children.flatMap(child => monky.findServer(child) ?? []);
}

/** A folder without a name is called after its servers. */
export function folderName(folder: RailFolderNode): string {
  return folder.name || folderServers(folder).map(server => serverLook(server).name).join(', ');
}

/** The marker on an item's top corner: an unread mention or unread messages. */
function UnreadBadge({ unread }: { unread: Unread }) {
  return unread ? <View style={[styles.badge, styles.dotBadge, unread === 'mention' && styles.mentionBadge]} /> : null;
}

/** The bar on the rail's edge: the server on screen, or a short one for unread messages. */
export function RailPill({ selected, unread = false }: { selected: boolean; unread?: boolean }) {
  return <View style={[styles.pill, selected ? styles.pillSelected : unread ? styles.pillUnread : null]} />;
}

function ServerFace({ server, size, selected = false }: { server: SavedServer; size: number; selected?: boolean }) {
  const { name, icon } = serverLook(server);
  if (icon) {
    return <Image source={{ uri: icon }} style={[StyleSheet.absoluteFill, { borderRadius: size === RAIL_AVATAR && !selected ? size / 2 : radius.xl }]} />;
  }
  return (
    <Text style={[styles.initial, size < RAIL_AVATAR && styles.miniInitial]}>{Array.from(name.trim())[0]?.toUpperCase() ?? '?'}</Text>
  );
}

export function RailServer({ server, selected, joining, hold, onPress }: {
  server: SavedServer; selected: boolean; joining: boolean; hold: RailHold; onPress: () => void;
}) {
  const session = monky.sessionFor(server);
  const status = sessionStatus(session);
  const unread = unreadOf(session);
  const inCall = !!session && monky.call?.session === session;
  return (
    <View style={[styles.item, hold.dragged && styles.dragged]}>
      <RailPill selected={selected} unread={!!unread} />
      <Pressable ref={hold.register} accessibilityRole="button" accessibilityLabel={`${serverLook(server).name}, ${status.label}`}
        accessibilityHint={t('rail.itemHint')} accessibilityState={{ selected, busy: joining }} disabled={joining}
        onPress={onPress} onLongPress={hold.onLongPress} onPressOut={hold.onPressOut}
        style={({ pressed }) => [styles.avatar, (selected || pressed) && styles.avatarSelected, pressed && styles.avatarPressed, hold.target && styles.target]}>
        <ServerFace server={server} size={RAIL_AVATAR} selected={selected} />
        {joining ? <View style={styles.joining}><ActivityIndicator color={colors.textPrimary} /></View> : null}
        <View style={[styles.statusDot, { backgroundColor: DOT_COLORS[joining ? 'pending' : status.tone] }]} />
        {inCall
          ? <View style={[styles.badge, styles.callBadge]}><Icon name="volume-up" size={11} color={colors.textPrimary} /></View>
          : <UnreadBadge unread={unread} />}
      </Pressable>
    </View>
  );
}

/** A closed folder shows its first servers; an open one, the folder in its own color. */
function FolderFace({ folder }: { folder: RailFolderNode }) {
  const color = folder.color ?? DEFAULT_FOLDER_COLOR;
  return (
    <>
      <View style={[StyleSheet.absoluteFill, styles.folderTint, { backgroundColor: translucent(color, 16) }]} />
      {folder.collapsed ? (
        <View style={styles.minis}>
          {folderServers(folder).slice(0, 4).map(server => (
            <View key={`${server.host}:${server.port}`} style={styles.mini}><ServerFace server={server} size={styles.mini.width} /></View>
          ))}
        </View>
      ) : <Icon name="folder" size={24} color={color} />}
    </>
  );
}

/** Slides the folder's servers in and out below it, or swaps at once with reduced motion. */
function FolderServers({ open, count, children }: { open: boolean; count: number; children: ReactNode }) {
  const reduced = useReducedMotion();
  const progress = useRef(new Animated.Value(open ? 1 : 0)).current;
  const [shown, setShown] = useState(open);
  const [moving, setMoving] = useState(false);
  useLayoutEffect(() => {
    if (open) setShown(true);
    setMoving(true);
    const animation = Animated.timing(progress, { toValue: open ? 1 : 0, duration: reduced ? 0 : FOLDER_MS, useNativeDriver: false });
    animation.start(({ finished }) => {
      if (!finished) return;
      setMoving(false);
      setShown(open);
    });
    return () => animation.stop();
  }, [open, reduced, progress]);
  if (!shown) return null;
  const height = progress.interpolate({ inputRange: [0, 1], outputRange: [0, count * (RAIL_AVATAR + RAIL_GAP)] });
  return <Animated.View style={moving ? { height, overflow: 'hidden' } : null}>{children}</Animated.View>;
}

/** A folder: its button, with what is unread inside while closed, and its servers below while open. */
export function RailFolder({ folder, holdsSelected, hold, onPress, children }: {
  folder: RailFolderNode; holdsSelected: boolean; hold: RailHold; onPress: () => void; children: ReactNode;
}) {
  const found = folderServers(folder).map(server => unreadOf(monky.sessionFor(server)));
  const unread: Unread = !folder.collapsed ? null : found.includes('mention') ? 'mention' : found.includes('unread') ? 'unread' : null;
  const name = folderName(folder);
  const state = unread && t(unread === 'mention' ? 'serverRail.folderMentionTooltip' : 'serverRail.folderUnreadTooltip');
  return (
    <View style={hold.dragged && styles.dragged}>
      {folder.collapsed ? null : (
        <View style={[styles.shell, { backgroundColor: translucent(folder.color ?? DEFAULT_FOLDER_COLOR, 22) }]} />
      )}
      <View style={styles.item}>
        <RailPill selected={folder.collapsed && holdsSelected} unread={!!unread} />
        <Pressable ref={hold.register} accessibilityRole="button" accessibilityLabel={state ? `${name}, ${state}` : name}
          accessibilityHint={t('rail.itemHint')} accessibilityState={{ expanded: !folder.collapsed }}
          onPress={onPress} onLongPress={hold.onLongPress} onPressOut={hold.onPressOut}
          style={({ pressed }) => [styles.avatar, styles.avatarSelected, pressed && styles.folderPressed, hold.target && styles.target]}>
          <FolderFace folder={folder} />
          <UnreadBadge unread={unread} />
        </Pressable>
      </View>
      <FolderServers open={!folder.collapsed} count={folder.children.length}>{children}</FolderServers>
    </View>
  );
}

/** What follows the finger while an item is dragged. */
export function RailGhost({ item }: { item: SavedServer | RailFolderNode }) {
  return (
    <View style={[styles.avatar, styles.avatarSelected, styles.ghost]}>
      {'children' in item ? <FolderFace folder={item} /> : <ServerFace server={item} size={RAIL_AVATAR} selected />}
    </View>
  );
}

const styles = StyleSheet.create({
  item: { width: RAIL_WIDTH, alignItems: 'center', justifyContent: 'center' },
  dragged: { opacity: 0.35 },
  pill: {
    position: 'absolute', left: 0, width: 4, height: 0, borderTopRightRadius: radius.sm, borderBottomRightRadius: radius.sm,
    backgroundColor: colors.textPrimary,
  },
  pillSelected: { height: 40 },
  pillUnread: { height: 8 },
  avatar: {
    width: RAIL_AVATAR, height: RAIL_AVATAR, borderRadius: RAIL_AVATAR / 2, backgroundColor: colors.bgCard,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarSelected: { borderRadius: radius.xl },
  avatarPressed: { backgroundColor: colors.accentPrimary },
  target: { borderWidth: 2, borderColor: colors.accentPrimary },
  ghost: { borderWidth: 2, borderColor: colors.accentPrimary, elevation: 8 },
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
  dotBadge: { width: 12, height: 12, backgroundColor: colors.textPrimary },
  mentionBadge: { backgroundColor: colors.danger },
  folderTint: { borderRadius: radius.xl },
  folderPressed: { backgroundColor: colors.bgCardHover },
  minis: { width: 40, flexDirection: 'row', flexWrap: 'wrap', gap: 2 },
  mini: {
    width: 19, height: 19, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.bgPanel,
    alignItems: 'center', justifyContent: 'center',
  },
  miniInitial: { fontSize: fontSize.tiny },
  shell: { position: 'absolute', top: 0, bottom: 0, left: spacing.sm, right: spacing.sm, borderRadius: radius.xl },
});