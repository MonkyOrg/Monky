import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { OWN_SESSIONS_REFRESH_MS, OwnIdentitySessions, type OwnDevice, type OwnDeviceList } from '@monky/client-core';
import { monky, type MobileSession } from '../app/monky';
import { confirmAction } from '../app/serverAdmin';
import { useBus } from '../app/useBus';
import { useOnScreen } from '../app/useOnScreen';
import { reportError } from '../components/feedback';
import { Badge, Button, EmptyState, Group, GroupRow, Icon } from '../components/ui';
import { getLanguage, i18nEvents, t } from '../i18n';
import { colors, fontSize, fonts, spacing } from '../theme';

/** The devices signed in with this identity on the connected servers, as the desktop lists them. */
export function DevicesScreen() {
  useBus(i18nEvents, ['language.changed']);
  useBus(monky.bus, ['identity.changed']);
  const onScreen = useOnScreen();
  const publicKey = monky.identity.kind === 'ready' ? monky.identity.identity.publicKey : null;
  const [list, setList] = useState<OwnDeviceList<MobileSession> | null>(null);
  const [reading, setReading] = useState(false);
  /** The device being signed out, from the question to the answer: the list stays still meanwhile. */
  const [changing, setChanging] = useState<string | null>(null);
  const sessions = useRef<OwnIdentitySessions<MobileSession> | null>(null);
  const busy = useRef(false);
  const asking = useRef(false);
  /** A server that keeps failing is told once, not at every read. */
  const told = useRef(false);

  const refresh = useCallback(async () => {
    const own = sessions.current;
    if (!own || busy.current || asking.current) return;
    busy.current = true;
    setReading(true);
    const read = await own.read();
    // Another list took over (the identity changed or the screen went away), and it keeps its own state.
    if (own !== sessions.current) return;
    busy.current = false;
    setReading(false);
    if (read && !asking.current) setList(read);
  }, []);

  useEffect(() => {
    if (!publicKey || !onScreen) return undefined;
    const own = new OwnIdentitySessions<MobileSession>({
      publicKey,
      servers: () => monky.allSessions(),
      failed: (action, error) => {
        if (action === 'disconnect') return reportError(error, t('identity.disconnectFailed'));
        if (told.current) return;
        told.current = true;
        reportError(error, t('identity.sessionsFailed'));
      },
    });
    sessions.current = own;
    busy.current = false;
    asking.current = false;
    void refresh();
    const timer = setInterval(() => void refresh(), OWN_SESSIONS_REFRESH_MS);
    return () => {
      clearInterval(timer);
      sessions.current = null;
      own.cancel();
      setReading(false);
      setChanging(null);
    };
  }, [publicKey, onScreen, refresh]);

  const disconnect = async (device: OwnDevice<MobileSession>) => {
    const own = sessions.current;
    if (!own || asking.current) return;
    asking.current = true;
    setChanging(device.id);
    const agreed = await confirmAction({
      title: t('identity.disconnectDevice'), message: t('identity.disconnectScope', { count: device.connections.length }),
      confirm: t('identity.disconnectDevice'), destructive: true,
    });
    if (own !== sessions.current) return;
    if (agreed) await own.disconnect(device);
    if (own !== sessions.current) return;
    asking.current = false;
    setChanging(null);
    await refresh();
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Button label={t('common.refresh')} icon="refresh" variant="secondary" disabled={reading || changing !== null} style={styles.button}
        onPress={() => { told.current = false; void refresh(); }} />
      <Text style={styles.hint}>{t('identity.sessionsScope')}</Text>
      {list ? (
        <Text style={styles.hint}>{t('identity.sessionsCoverage', { count: list.consulted, unavailable: list.unavailable })}</Text>
      ) : <ActivityIndicator color={colors.accentPrimary} accessibilityLabel={t('common.loading')} />}
      {list && !list.devices.length ? (
        <EmptyState icon="devices" text={t(list.consulted ? 'identity.noSessions' : 'identity.sessionsUnreachable')} />
      ) : null}
      {list?.devices.length ? <Group>{list.devices.map(device => (
        <GroupRow key={device.id}>
          <View style={styles.header}>
            <Icon name="devices" />
            <Text style={styles.name}>{t('identity.deviceLabel', { id: device.id.slice(0, 8) })}</Text>
            {device.current ? <Badge label={t('identity.thisDevice')} /> : null}
          </View>
          {device.connections.map(({ server, session }) => (
            <Text key={`${server.key} ${session.sessionId}`} style={styles.connection}>
              <Text style={styles.server}>{server.serverStore.serverDetails?.name ?? server.address.host}</Text>
              {`  ${t('identity.connectedSince', { time: new Date(session.connectedAt).toLocaleString(getLanguage()) })}`}
            </Text>
          ))}
          <Button label={t('identity.disconnectDevice')} icon="logout" variant="danger" busy={changing === device.id}
            disabled={changing !== null} onPress={() => void disconnect(device)} style={styles.button} />
        </GroupRow>
      ))}</Group> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xl * 2 },
  hint: { paddingHorizontal: spacing.xs, fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
  button: { alignSelf: 'flex-start' },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  name: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  connection: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  server: { fontFamily: fonts.medium, color: colors.textSecondary },
});
