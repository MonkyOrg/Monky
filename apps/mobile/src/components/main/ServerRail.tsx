import { useRef } from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { findRailFolder, serverAddressKey, toggleRailFolder, type RailItem, type RailNode } from '@monky/client-core';
import { monky, type SavedServer } from '../../app/monky';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { measureAnchor, type AnchorRect, type ViewHandle } from '../Menu';
import { Icon } from '../ui';
import { RAIL_AVATAR, RAIL_GAP, RAIL_WIDTH, RailFolder, RailGhost, RailPill, RailServer } from './railItems';
import { useRailDrag } from './useRailDrag';

/** What the rail has chosen: Home (friends and direct messages) or one saved server, by its address key. */
export type RailSelection = 'home' | string;

/**
 * The web's server rail: Home with its badge, the official Discord (only on the computer), the
 * saved servers and their folders with their markers, and the button that adds one. Holding a
 * server or a folder opens its menu; holding and dragging moves it.
 */
export function ServerRail({ selected, homeBadge, joining, bottomInset, onHome, onHomeMenu, onServer, onItemMenu, onDiscord, onAdd }: {
  selected: RailSelection;
  homeBadge: number;
  joining: string | null;
  /** What the floating card covers at the end of the rail. */
  bottomInset: number;
  onHome: () => void;
  onHomeMenu: (anchor: AnchorRect) => void;
  onServer: (server: SavedServer) => void;
  onItemMenu: (item: RailItem, anchor: AnchorRect) => void;
  onDiscord: () => void;
  onAdd: () => void;
}) {
  const homeButton = useRef<ViewHandle>(null);
  const drag = useRailDrag({ locked: joining !== null, onMenu: onItemMenu, bottomInset });
  const home = selected === 'home';
  const layout = monky.rail.layout;

  const renderNode = (node: RailNode, index: number, folderId: string | null) => {
    if (node.type === 'folder') {
      return (
        <RailFolder key={node.id} folder={node} holdsSelected={node.children.some(child => serverAddressKey(child) === selected)}
          hold={drag.hold({ item: { folderId: node.id }, folderId: null, index })}
          onPress={() => monky.rail.update(before => toggleRailFolder(before, node.id))}>
          {node.children.map((child, childIndex) => (
            <View key={serverAddressKey(child)} style={styles.child}>{renderNode(child, childIndex, node.id)}</View>
          ))}
        </RailFolder>
      );
    }
    const server = monky.findServer(node);
    if (!server) return null;
    const key = serverAddressKey(server);
    return (
      <RailServer key={key} server={server} selected={selected === key} joining={joining === key}
        hold={drag.hold({ item: { server: { host: server.host, port: server.port } }, folderId, index })} onPress={() => onServer(server)} />
    );
  };

  const dragged = !drag.dragged ? undefined
    : 'folderId' in drag.dragged ? findRailFolder(layout, drag.dragged.folderId) : monky.findServer(drag.dragged.server);

  return (
    <View ref={drag.container} collapsable={false} style={styles.rail} {...drag.panHandlers}>
      <ScrollView ref={drag.scroller} contentContainerStyle={[styles.content, { paddingBottom: bottomInset + spacing.md }]} showsVerticalScrollIndicator={false}
        scrollEnabled={drag.scrollEnabled} scrollEventThrottle={16} onScroll={event => drag.onScroll(event.nativeEvent.contentOffset.y)}
        onContentSizeChange={(_width, height) => drag.onContentHeight(height)}>
        <View style={styles.item}>
          <RailPill selected={home} />
          <Pressable ref={homeButton} accessibilityRole="button"
            accessibilityLabel={homeBadge ? `${t('main.homeTitle')}, ${homeBadge}` : t('main.homeTitle')} accessibilityHint={t('rail.homeHint')}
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
        {layout.map((node, index) => renderNode(node, index, null))}
        <Pressable accessibilityRole="button" accessibilityLabel={t('addServer.title')} onPress={onAdd}
          style={({ pressed }) => [styles.add, pressed && styles.addPressed]}>
          {({ pressed }) => <Icon name="add" size={24} color={pressed ? colors.textPrimary : colors.accentPrimary} />}
        </Pressable>
        {drag.line === null ? null : <View style={[styles.line, { top: drag.line - styles.line.height / 2 }]} />}
      </ScrollView>
      {dragged ? (
        <Animated.View pointerEvents="none" style={[styles.ghost, { transform: [{ translateY: Animated.subtract(drag.position, RAIL_AVATAR / 2) }] }]}>
          <RailGhost item={dragged} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  rail: { width: RAIL_WIDTH, backgroundColor: colors.bgApp },
  content: { alignItems: 'center', gap: RAIL_GAP, paddingVertical: spacing.md },
  item: { width: RAIL_WIDTH, alignItems: 'center', justifyContent: 'center' },
  child: { paddingTop: RAIL_GAP },
  avatar: {
    width: RAIL_AVATAR, height: RAIL_AVATAR, borderRadius: RAIL_AVATAR / 2, backgroundColor: colors.bgCard,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarPressed: { backgroundColor: colors.accentPrimary },
  homeSelected: { borderRadius: radius.xl, backgroundColor: colors.accentPrimary },
  locked: { opacity: 0.6 },
  count: {
    position: 'absolute', top: -5, right: -5, minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: radius.full,
    borderWidth: 2, borderColor: colors.bgApp, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center',
  },
  countText: { fontFamily: fonts.bold, fontSize: fontSize.tiny, color: colors.textPrimary },
  divider: { width: 32, height: 2, borderRadius: radius.sm, backgroundColor: colors.borderColor },
  add: {
    width: RAIL_AVATAR, height: RAIL_AVATAR, borderRadius: RAIL_AVATAR / 2, borderWidth: 1, borderStyle: 'dashed',
    borderColor: translucent(colors.accentPrimary, 55), backgroundColor: translucent(colors.accentPrimary, 10),
    alignItems: 'center', justifyContent: 'center',
  },
  addPressed: { backgroundColor: colors.accentPrimary, borderRadius: radius.lg },
  line: { position: 'absolute', left: spacing.sm, right: spacing.sm, height: 2, borderRadius: radius.sm, backgroundColor: colors.accentPrimary },
  ghost: { position: 'absolute', top: 0, left: 0, right: 0, alignItems: 'center' },
});
