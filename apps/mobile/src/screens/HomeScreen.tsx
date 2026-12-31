import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { findRailFolder, serverAddressKey } from '@monky/client-core';
import { monky, type SavedServer } from '../app/monky';
import { preferenceEvents } from '../app/preferences';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { reportError, reportNotice } from '../components/feedback';
import { FolderSettings } from '../components/main/FolderSettings';
import { HomePanel } from '../components/main/HomePanel';
import { RailMenu, type RailMenuTarget } from '../components/main/RailMenu';
import { ServerPanel } from '../components/main/ServerPanel';
import { ServerRail, type RailSelection } from '../components/main/ServerRail';
import { sessionStatus } from '../components/main/sessionStatus';
import { UpdateNotice } from '../components/main/UpdateNotice';
import { UserCard } from '../components/main/UserCard';
import { MediaViewer } from '../components/MediaViewer';
import { Menu, type AnchorRect } from '../components/Menu';
import { Button } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

/**
 * The app's main screen, as the web lays it out on a phone: the server rail, the chosen column
 * (Home's direct messages or a server's channels) and the card with the person and their call.
 */
export function HomeScreen({ navigation, route }: ScreenProps<'Home'>) {
  useBus(monky.bus, ['servers.changed', 'sessions.changed', 'call.changed']);
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  const dms = useDirectMessages(['changed']);
  const insets = useSafeAreaInsets();
  const [selected, setSelected] = useState<RailSelection>('home');
  const [joining, setJoining] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ target: RailMenuTarget; anchor: AnchorRect | null } | null>(null);
  const [editingFolder, setEditingFolder] = useState<string | null>(null);
  const [picture, setPicture] = useState<{ url: string; name: string } | null>(null);
  // Unread messages and friend requests waiting for an answer.
  const homeBadge = dms ? dms.unreadTotal() + dms.incomingRequests() : 0;

  // A server added or opened from a link is shown as soon as the app comes back here.
  const requested = route.params?.key;
  useEffect(() => {
    if (!requested) return;
    setSelected(requested);
    // Consumed, so the same server asked for again later is shown again.
    navigation.setParams({ key: undefined });
  }, [requested, navigation]);

  const servers = monky.servers();
  const server = selected === 'home' ? undefined : servers.find(entry => serverAddressKey(entry) === selected);
  // A removed server leaves Home in its place.
  useEffect(() => {
    if (selected !== 'home' && !server) setSelected('home');
  }, [selected, server]);
  const session = server ? monky.sessionFor(server) : undefined;
  const connected = !!session && session.client.getStatus() !== 'DISCONNECTED';

  const connect = async (target: SavedServer) => {
    const key = serverAddressKey(target);
    const existing = monky.sessionFor(target);
    if (existing && existing.client.getStatus() !== 'DISCONNECTED') return;
    setJoining(key);
    try {
      await monky.reconnect(target);
    } catch (error) {
      reportError(error, t('server.offline'));
    } finally {
      setJoining(current => (current === key ? null : current));
    }
  };
  const choose = (target: SavedServer) => {
    setSelected(serverAddressKey(target));
    void connect(target);
  };
  // The card floats over the columns; what scrolls behind it ends clear of it.
  const [cardHeight, setCardHeight] = useState(0);
  const room = cardHeight + insets.bottom;
  const closeMenu = () => setMenu(current => current && { ...current, anchor: null });
  const openCall = () => navigation.navigate('Call');

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.columns}>
        <ServerRail
          selected={selected}
          homeBadge={homeBadge}
          joining={joining}
          bottomInset={room}
          onHome={() => setSelected('home')}
          onHomeMenu={anchor => setMenu({ target: 'home', anchor })}
          onServer={choose}
          onItemMenu={(item, anchor) => setMenu({ target: { item }, anchor })}
          onDiscord={() => reportNotice({
            icon: 'desktop-windows', title: t('desktopOnly.title'),
            message: t('desktopOnly.message', { feature: t('desktopOnly.feature.discordWeb') }),
          })}
          onAdd={() => navigation.navigate('AddServer')}
        />
        <View style={styles.sidebar}>
          {selected === 'home' ? (
            <>
              <HomePanel bottomInset={room} onFriends={() => navigation.navigate('Friends')}
                onConversation={peer => navigation.navigate('Dm', { peer })} />
              <UpdateNotice bottomInset={room} onWhatsNew={version => navigation.navigate('WhatsNew', { version })} />
            </>
          ) : session && connected ? (
            <ServerPanel key={session.key} session={session} navigation={navigation} bottomInset={room} />
          ) : server ? (
            <View style={[styles.offline, { paddingBottom: room }]}>
              <Text style={styles.offlineName} numberOfLines={2}>{server.name}</Text>
              {joining === selected ? <ActivityIndicator color={colors.accentPrimary} /> : (
                <>
                  <Text style={styles.offlineText}>{sessionStatus(session).label}</Text>
                  <Button label={t('server.reconnect')} icon="refresh" onPress={() => void connect(server)} />
                </>
              )}
            </View>
          ) : null}
        </View>
      </View>
      <View pointerEvents="box-none" style={[styles.card, { bottom: insets.bottom }]}
        onLayout={event => setCardHeight(event.nativeEvent.layout.height)}>
        <UserCard session={session} onOpenCall={openCall} onProfile={() => navigation.navigate('Profile')}
          onSettings={() => navigation.navigate('Settings')} />
      </View>
      <Menu anchor={menu?.anchor ?? null} onClose={closeMenu}>
        {menu ? (
          <RailMenu target={menu.target} onTarget={target => setMenu(current => current && { ...current, target })} onClose={closeMenu}
            onJoin={choose} onFolderSettings={setEditingFolder} onPicture={setPicture} />
        ) : null}
      </Menu>
      <MediaViewer items={picture ? [{ key: picture.url, kind: 'image', mime: 'image/png', ...picture }] : []} index={picture ? 0 : null}
        onClose={() => setPicture(null)} />
      <FolderSettings folder={(editingFolder && findRailFolder(monky.rail.layout, editingFolder)) || null} onClose={() => setEditingFolder(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  columns: { flex: 1, flexDirection: 'row' },
  sidebar: { flex: 1, backgroundColor: colors.bgSidebar, borderTopLeftRadius: radius.sheet, overflow: 'hidden' },
  card: { position: 'absolute', left: 0, right: 0 },
  offline: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl },
  offlineName: { fontFamily: fonts.bold, fontSize: fontSize.heading, color: colors.textPrimary, textAlign: 'center' },
  offlineText: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center' },
});
