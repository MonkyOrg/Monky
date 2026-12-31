import * as Clipboard from 'expo-clipboard';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from 'react-native';
import { LOG_LEVELS, type ServerMonitorLogLine } from '@monky/shared';
import {
  RemoteServerMonitorSource, ServerMonitorFeed, addMonitorEntries, filterMonitorEntries, formatUptime, isAbortError,
  monitorEntriesText, serverMonitorFailureText, type MonitorLevelFilter, type MonitorStats,
} from '@monky/client-core';
import { monky } from '../../app/monky';
import { useLeave } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { useOnScreen } from '../../app/useOnScreen';
import { reportError, reportSuccess } from '../../components/feedback';
import { Button, PillChoices, SearchField } from '../../components/ui';
import { getLanguage, i18nEvents, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

type MonitorLine = ServerMonitorLogLine & { id: number };

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString(getLanguage());
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={styles.statLabel} numberOfLines={1}>{label}</Text>
    </View>
  );
}

/**
 * The server's monitor, as the desktop's: how it is doing and what it logs, with
 * the newest line on top. It only asks the server while the person sees it.
 */
export function ServerMonitorScreen({ navigation, route }: ScreenProps<'ServerMonitor'>) {
  const session = monky.session(route.params.key);
  useBus(i18nEvents, ['language.changed']);
  useBus(session?.bus, ['server.updated', 'server.roles_updated']);
  useBus(session?.events, ['network.status']);
  const leave = useLeave(navigation);
  const onScreen = useOnScreen();
  const [stats, setStats] = useState<MonitorStats | null>(null);
  const [entries, setEntries] = useState<MonitorLine[]>([]);
  const [dropped, setDropped] = useState(0);
  const [level, setLevel] = useState<MonitorLevelFilter>('ALL');
  const [search, setSearch] = useState('');
  const feed = useRef<ServerMonitorFeed | null>(null);

  useEffect(() => {
    if (!session) return undefined;
    let nextId = 0;
    const source = new RemoteServerMonitorSource(session.client, session.stores.server, () => monky.session(session.key) === session);
    const opened = new ServerMonitorFeed(source, update => {
      const lines = update.entries.map(entry => ({ ...entry, id: nextId++ }));
      setStats(update.stats);
      setDropped(count => count + update.dropped);
      if (lines.length || update.replaceLogs) {
        setEntries(previous => addMonitorEntries(previous, { entries: lines, replaceLogs: update.replaceLogs }));
      }
    }, error => {
      // A monitor that stopped shows nothing current, so it closes and says why.
      if (!isAbortError(error)) reportError(null, serverMonitorFailureText(error));
      leave();
    });
    feed.current = opened;
    void opened.start();
    return () => {
      feed.current = null;
      opened.stop();
    };
  }, [session, leave]);
  useEffect(() => {
    if (onScreen) feed.current?.resume();
    else feed.current?.pause();
  }, [onScreen, session]);
  // Losing the permission or the connection ends the monitor at once, without waiting for the next read.
  useEffect(() => { feed.current?.revalidate(); });

  const visible = useMemo(() => filterMonitorEntries(entries, level, search).reverse(), [entries, level, search]);
  if (!session) return null;
  const copy = () => {
    Clipboard.setStringAsync(monitorEntriesText([...visible].reverse()))
      .then(() => reportSuccess(t('serverMonitor.copied')), (error: unknown) => reportError(error, t('serverMonitor.copyFailed')));
  };

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={visible}
      keyExtractor={entry => String(entry.id)}
      keyboardShouldPersistTaps="handled"
      // New lines on top do not push away the ones being read.
      maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
      ListHeaderComponent={(
        <View style={styles.header}>
          <Text style={styles.source}>{t('serverMonitor.remoteSource', { server: session.stores.server.serverDetails?.name ?? '' })}</Text>
          <Text style={styles.hint}>{t('serverMonitor.remotePrivacy')}</Text>
          <View style={styles.stats}>
            <Stat label={t('serverMonitor.uptime')} value={stats ? formatUptime(stats.uptimeMs) : '—'} />
            <Stat label={t('serverMonitor.online')} value={stats ? String(stats.onlineUsers) : '—'} />
            <Stat label={t('serverMonitor.members')}
              value={stats ? (stats.maxUsers > 0 ? `${stats.members}/${stats.maxUsers}` : String(stats.members)) : '—'} />
            <Stat label={t('serverMonitor.channels')} value={stats ? String(stats.channels) : '—'} />
            <Stat label={t('serverMonitor.messages')} value={stats ? String(stats.messages) : '—'} />
            <Stat label={t('serverMonitor.port')} value={stats ? String(stats.port) : '—'} />
          </View>
          <PillChoices label={t('serverMonitor.levelLabel')} value={level} onChange={setLevel}
            options={[{ value: 'ALL', label: t('serverMonitor.levelAll') }, ...LOG_LEVELS.map(value => ({ value, label: value }))]} />
          <SearchField label={t('serverMonitor.searchPlaceholder')} value={search} onChangeText={setSearch} />
          <View style={styles.actions}>
            <Button label={t('serverMonitor.copy')} icon="content-copy" variant="secondary" style={styles.action}
              disabled={!visible.length} onPress={copy} />
            <Button label={t('serverMonitor.clear')} accessibilityLabel={t('serverMonitor.clearView')} icon="delete-sweep" variant="secondary"
              style={styles.action} disabled={!entries.length} onPress={() => setEntries([])} />
          </View>
          <Text style={styles.hint}>{t('serverMonitor.clearHint')}</Text>
          {stats ? <Text style={styles.hint}>{t('serverMonitor.entryCount', { shown: visible.length, total: entries.length })}</Text> : null}
          {dropped ? <Text style={styles.hint}>{t('serverMonitor.dropped', { count: dropped })}</Text> : null}
        </View>
      )}
      ListEmptyComponent={stats
        ? <Text style={styles.empty}>{t(entries.length ? 'serverMonitor.noMatches' : 'serverMonitor.empty')}</Text>
        : <ActivityIndicator style={styles.loading} color={colors.accentPrimary} accessibilityLabel={t('serverMonitor.loading')} />}
      renderItem={({ item }) => (
        <View style={styles.line} accessible>
          <View style={styles.lineHeader}>
            <Text style={[styles.category, item.level === 'WARN' && styles.warning, item.level === 'ERROR' && styles.error]}>{item.category}</Text>
            <Text style={styles.time}>{formatTime(item.timestamp)}</Text>
          </View>
          <Text style={styles.message} selectable>{item.message}</Text>
        </View>
      )}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xl * 2 },
  header: { gap: spacing.md, paddingBottom: spacing.sm },
  source: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  stat: {
    flexGrow: 1, flexBasis: '30%', alignItems: 'center', gap: 2, padding: spacing.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  statValue: { fontFamily: fonts.bold, fontSize: fontSize.title, color: colors.textPrimary },
  statLabel: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  actions: { flexDirection: 'row', gap: spacing.sm },
  action: { flex: 1 },
  line: { gap: 2, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard },
  lineHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  category: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.accentPrimary },
  warning: { color: colors.warning },
  error: { color: colors.danger },
  time: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  message: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center', padding: spacing.lg },
  loading: { padding: spacing.lg },
});
