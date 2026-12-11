import { useLayoutEffect, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { monky, type MobileSession, type SavedServer } from '../app/monky';
import { useBus } from '../app/useBus';
import { useDirectMessages } from '../app/useDirectMessages';
import { CallBar } from '../components/CallBar';
import { reportError } from '../components/feedback';
import { Button, Icon, StatusDot } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

/** What the server list says about a connection, and the tone of its dot. */
export function sessionStatus(session: MobileSession | undefined): { label: string; tone: 'online' | 'pending' | 'offline' } {
  switch (session?.client.getStatus()) {
    case 'CONNECTED': return { label: t('status.connected'), tone: 'online' };
    case 'CONNECTING': return { label: t('status.connecting'), tone: 'pending' };
    case 'RECONNECTING': return { label: t('status.reconnecting'), tone: 'pending' };
    default: return { label: t('status.offline'), tone: 'offline' };
  }
}

export function HomeScreen({ navigation }: ScreenProps<'Home'>) {
  useBus(monky.bus, ['servers.changed', 'sessions.changed']);
  useBus(i18nEvents, ['language.changed']);
  const dms = useDirectMessages(['changed']);
  const [joining, setJoining] = useState<string | null>(null);
  // Unread messages and friend requests waiting for an answer.
  const waiting = dms ? dms.unreadTotal() + dms.incomingRequests() : 0;

  useLayoutEffect(() => {
    navigation.setOptions({
      title: t('home.title'),
      headerRight: () => (
        <View style={styles.headerActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={waiting ? `${t('dm.title')}, ${t('dm.unread', { count: waiting })}` : t('dm.title')}
            hitSlop={12}
            onPress={() => navigation.navigate('Friends')}
          >
            <Icon name="forum" size={22} color={colors.textSecondary} />
            {waiting ? <View style={styles.badge}><Text style={styles.badgeText}>{waiting > 99 ? '99+' : waiting}</Text></View> : null}
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t('home.settings')} hitSlop={12} onPress={() => navigation.navigate('Settings')}>
            <Icon name="settings" size={22} color={colors.textSecondary} />
          </Pressable>
        </View>
      ),
    });
  });

  const open = async (server: SavedServer) => {
    const existing = monky.sessionFor(server);
    if (existing && existing.client.getStatus() !== 'DISCONNECTED') {
      navigation.navigate('Server', { key: existing.key });
      return;
    }
    setJoining(server.host + server.port);
    try {
      const session = await monky.reconnect(server);
      navigation.navigate('Server', { key: session.key });
    } catch (error) {
      reportError(error, t('server.offline'));
    } finally {
      setJoining(null);
    }
  };

  const remove = (server: SavedServer) => {
    Alert.alert(t('home.removeTitle'), t('home.removeConfirm', { name: server.name }), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.remove'), style: 'destructive', onPress: () => monky.removeServer(server) },
    ]);
  };

  const servers = monky.servers();
  return (
    <View style={styles.screen}>
      <FlatList
        data={servers}
        keyExtractor={server => `${server.host}:${server.port}`}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Text style={styles.empty}>{t('home.empty')}</Text>}
        renderItem={({ item }) => {
          const status = sessionStatus(monky.sessionFor(item));
          const busy = joining === item.host + item.port;
          return (
            <View style={styles.server}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${item.name}, ${status.label}`}
                onPress={() => void open(item)}
                disabled={busy}
                style={({ pressed }) => [styles.serverOpen, pressed && styles.serverPressed]}
              >
                <View style={styles.serverIcon}><Text style={styles.serverLetter}>{Array.from(item.name)[0]?.toUpperCase() ?? '?'}</Text></View>
                <View style={styles.serverText}>
                  <Text style={styles.serverName} numberOfLines={1}>{item.name}</Text>
                  <View style={styles.serverStatus}>
                    <StatusDot tone={busy ? 'pending' : status.tone} />
                    <Text style={styles.serverMeta} numberOfLines={1}>{busy ? t('status.connecting') : status.label} · {item.host}:{item.port}</Text>
                  </View>
                </View>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('home.removeServer', { name: item.name })}
                hitSlop={8}
                onPress={() => remove(item)}
                style={({ pressed }) => [styles.serverRemove, pressed && styles.serverPressed]}
              >
                <Icon name="delete-outline" />
              </Pressable>
            </View>
          );
        }}
      />
      <CallBar onOpen={() => navigation.navigate('Call')} onSoundboard={key => navigation.navigate('Soundboard', { key })} />
      <View style={styles.footer}>
        <Button label={t('home.add')} icon="add" onPress={() => navigation.navigate('AddServer')} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  list: { padding: spacing.lg, gap: spacing.sm, flexGrow: 1 },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textSecondary, textAlign: 'center', marginTop: spacing.xl },
  server: {
    flexDirection: 'row', alignItems: 'center', overflow: 'hidden',
    borderRadius: radius.lg, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  serverOpen: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md },
  serverRemove: { alignSelf: 'stretch', justifyContent: 'center', paddingHorizontal: spacing.md },
  serverPressed: { backgroundColor: colors.bgCardHover },
  serverIcon: { width: 44, height: 44, borderRadius: radius.lg, backgroundColor: colors.bgActive, alignItems: 'center', justifyContent: 'center' },
  serverLetter: { fontFamily: fonts.semibold, fontSize: fontSize.heading, color: colors.textPrimary },
  serverText: { flex: 1, gap: 2 },
  serverName: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  serverStatus: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  serverMeta: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  footer: { padding: spacing.lg, borderTopWidth: 1, borderTopColor: colors.borderColor, backgroundColor: colors.bgSidebar },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  badge: {
    position: 'absolute', top: -6, right: -10, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: radius.full,
    backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center',
  },
  badgeText: { fontFamily: fonts.bold, fontSize: fontSize.xs, color: colors.textPrimary },
});
