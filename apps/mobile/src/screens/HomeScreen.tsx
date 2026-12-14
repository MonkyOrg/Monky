import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { chatSoundChoices, markSessionRead, serverAddressKey, type ChatSoundMode } from '@monky/client-core';
import { monky, type SavedServer } from '../app/monky';
import { chatSoundOverride, preferenceEvents, setChatSoundOverride } from '../app/preferences';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { reportError, reportNotice } from '../components/feedback';
import { HomePanel } from '../components/main/HomePanel';
import { ServerPanel } from '../components/main/ServerPanel';
import { ServerRail, type RailSelection } from '../components/main/ServerRail';
import { sessionStatus } from '../components/main/sessionStatus';
import { UserCard } from '../components/main/UserCard';
import { Menu, MenuDivider, MenuItem, type AnchorRect } from '../components/Menu';
import { Button, type IconName } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

const CHAT_SOUND_ICONS: Record<ChatSoundMode, IconName> = {
  inherit: 'settings-backup-restore', all: 'notifications-active', mentions: 'alternate-email', none: 'notifications-off',
};

type RailMenu = { kind: 'home' } | { kind: 'server'; server: SavedServer; sub?: 'notifications' };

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
  const [menu, setMenu] = useState<{ target: RailMenu; anchor: AnchorRect | null } | null>(null);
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
  const closeMenu = () => setMenu(current => current && { ...current, anchor: null });
  const remove = (target: SavedServer) => {
    closeMenu();
    Alert.alert(t('home.removeTitle'), t('home.removeConfirm', { name: target.name }), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.remove'), style: 'destructive', onPress: () => monky.removeServer(target) },
    ]);
  };
  const openCall = () => navigation.navigate('Call');

  const renderMenu = (target: RailMenu) => {
    if (target.kind === 'home') {
      return (
        <MenuItem icon="mark-chat-read" label={t('serverRail.markAllDmsRead')}
          disabledReason={dms?.unreadTotal() ? undefined : t('server.allRead')}
          onPress={() => { closeMenu(); void dms?.markAllRead(); }} />
      );
    }
    const live = monky.sessionFor(target.server);
    const online = !!live && live.client.getStatus() !== 'DISCONNECTED';
    const serverId = live?.stores.server.serverDetails?.id;
    if (target.sub === 'notifications' && serverId) {
      return (
        <>
          <MenuItem icon="arrow-back" label={t('serverRail.notifications')} onPress={() => setMenu(current => current && {
            ...current, target: { kind: 'server', server: target.server },
          })} />
          <MenuDivider />
          {chatSoundChoices('server').map(choice => (
            <MenuItem key={choice.mode} icon={CHAT_SOUND_ICONS[choice.mode]} label={choice.label}
              selected={chatSoundOverride('server', serverId) === choice.mode}
              onPress={() => { setChatSoundOverride('server', serverId, choice.mode); closeMenu(); }} />
          ))}
        </>
      );
    }
    const muted = !!serverId && chatSoundOverride('server', serverId) === 'none';
    const offlineReason = t('server.offline');
    return (
      <>
        <MenuItem icon="login" label={t('connection.join')} disabledReason={online ? t('status.connected') : undefined}
          onPress={() => { closeMenu(); choose(target.server); }} />
        <MenuItem icon="mark-chat-read" label={t('serverRail.markServerRead')}
          disabledReason={!live ? offlineReason : live.stores.chat.hasAnyUnread() || live.stores.chat.hasAnyMention() ? undefined : t('server.allRead')}
          onPress={() => { closeMenu(); if (live) markSessionRead({ chat: live.stores.chat, client: live.client }); }} />
        <MenuItem icon={muted ? 'notifications-active' : 'notifications-off'} label={t(muted ? 'serverRail.unmute' : 'serverRail.mute')}
          disabledReason={serverId ? undefined : offlineReason}
          onPress={() => { closeMenu(); if (serverId) setChatSoundOverride('server', serverId, muted ? 'inherit' : 'none'); }} />
        <MenuItem icon="notifications" label={t('serverRail.notifications')} submenu disabledReason={serverId ? undefined : offlineReason}
          onPress={() => setMenu(current => current && { ...current, target: { kind: 'server', server: target.server, sub: 'notifications' } })} />
        <MenuDivider />
        <MenuItem icon="logout" label={t('server.leave')} disabledReason={online ? undefined : offlineReason}
          onPress={() => { closeMenu(); monky.disconnect(serverAddressKey(target.server)); }} />
        <MenuItem icon="close" danger label={t('connection.removeFromSaved')} onPress={() => remove(target.server)} />
      </>
    );
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.columns}>
        <ServerRail
          selected={selected}
          homeBadge={homeBadge}
          joining={joining}
          onHome={() => setSelected('home')}
          onHomeMenu={anchor => setMenu({ target: { kind: 'home' }, anchor })}
          onServer={choose}
          onServerMenu={(target, anchor) => setMenu({ target: { kind: 'server', server: target }, anchor })}
          onDiscord={() => reportNotice({
            icon: 'desktop-windows', title: t('desktopOnly.title'),
            message: t('desktopOnly.message', { feature: t('desktopOnly.feature.discordWeb') }),
          })}
          onAdd={() => navigation.navigate('AddServer')}
        />
        <View style={styles.sidebar}>
          {selected === 'home' ? (
            <HomePanel onFriends={() => navigation.navigate('Friends')} onConversation={peer => navigation.navigate('Dm', { peer })} />
          ) : session && connected ? (
            <ServerPanel key={session.key} session={session} navigation={navigation} />
          ) : server ? (
            <View style={styles.offline}>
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
      <UserCard session={session} onOpenCall={openCall} onProfile={() => navigation.navigate('Profile')}
        onSettings={() => navigation.navigate('Settings')} />
      <Menu anchor={menu?.anchor ?? null} onClose={closeMenu}>{menu ? renderMenu(menu.target) : null}</Menu>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  columns: { flex: 1, flexDirection: 'row' },
  sidebar: { flex: 1, backgroundColor: colors.bgSidebar, borderTopLeftRadius: radius.sheet, overflow: 'hidden' },
  offline: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl },
  offlineName: { fontFamily: fonts.bold, fontSize: fontSize.heading, color: colors.textPrimary, textAlign: 'center' },
  offlineText: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center' },
});
