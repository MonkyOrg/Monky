import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { SERVER_AUDIT_CATEGORIES, SERVER_AUDIT_LIMITS, type ServerAuditCategory, type ServerAuditEntry } from '@monky/shared';
import {
  AUDIT_CATEGORY_LABELS, RequestTimeoutError, SERVER_AUDIT_FAILURE_KEYS, ServerAuditError, ServerAuditSource, endsServerAudit,
  formatAuditEntry, formatAuditTime, isAbortError, type AuditIcon, type ServerAuditQuery,
} from '@monky/client-core';
import { monky } from '../../app/monky';
import { useLeave } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { reportError } from '../../components/feedback';
import { Button, Field, Icon, PillChoices, type IconName } from '../../components/ui';
import { i18nEvents, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

const ICONS: Record<AuditIcon, IconName> = {
  channels: 'tag', roles: 'shield', members: 'group', voice: 'graphic-eq', server: 'dns',
  community: 'event', bots: 'smart-toy', messages: 'gavel', history: 'history',
};
const SEARCH_DEBOUNCE_MS = 300;
type AuditFilter = ServerAuditCategory | 'all';

function AuditEntry({ entry }: { entry: ServerAuditEntry }) {
  const formatted = formatAuditEntry(entry);
  const related = formatted.related.map(item => `${item.label}: ${item.name}`).join(' · ');
  return (
    <View style={styles.entry}>
      <Icon name={ICONS[formatted.icon]} color={colors.accentPrimary} />
      <View style={styles.entryBody}>
        <Text style={styles.summary}>
          {formatted.summary.map((part, index) => <Text key={index} style={part.strong ? styles.strong : undefined}>{part.text}</Text>)}
        </Text>
        {related ? <Text style={styles.detail}>{related}</Text> : null}
        {formatted.changes.map((change, index) => (
          <Text key={index} style={styles.detail}>
            <Text style={styles.field}>{change.label}: </Text>
            {change.changedOnly ? t('serverAudit.changed')
              : change.before !== undefined ? `${change.before} → ${change.after ?? '—'}` : change.after ?? '—'}
          </Text>
        ))}
        <Text style={styles.time}>{formatAuditTime(entry.createdAt)}</Text>
      </View>
    </View>
  );
}

/**
 * The server's audit log, as the desktop's: what was done, by whom and when,
 * filtered by kind or searched, with older pages on request and new entries
 * appearing on top while it is open.
 */
export function ServerAuditScreen({ navigation, route }: ScreenProps<'ServerAudit'>) {
  const session = monky.session(route.params.key);
  useBus(i18nEvents, ['language.changed']);
  useBus(session?.bus, ['server.updated', 'server.roles_updated']);
  useBus(session?.events, ['network.status']);
  const leave = useLeave(navigation);
  const [source] = useState(() => session ? new ServerAuditSource(session.client, session.stores.server, () => monky.session(session.key) === session) : null);
  const [filter, setFilter] = useState<AuditFilter>('all');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<ServerAuditEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const view = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const entriesRef = useRef<ServerAuditEntry[]>([]);
  entriesRef.current = entries;

  const ended = useRef(false);
  /** Each failure is told once; one that ends the log closes it. */
  const report = useCallback((error: unknown) => {
    if (isAbortError(error) || ended.current) return;
    const message = error instanceof ServerAuditError ? t(SERVER_AUDIT_FAILURE_KEYS[error.reason])
      : error instanceof RequestTimeoutError ? t('serverAudit.timeout')
        : t('serverAudit.loadFailed', { error: error instanceof Error ? error.message : t('protocolError.internalError') });
    reportError(null, message);
    if (!endsServerAudit(error)) return;
    ended.current = true;
    leave();
  }, [leave]);

  /** Reads queue behind each other, so a refresh never interleaves with "load more"; a failed read never blocks the next. */
  const enqueue = useCallback((task: () => Promise<void>) => {
    const result = queue.current.then(task, task);
    queue.current = result.catch(() => undefined);
    return result;
  }, []);

  const filters = useCallback((): ServerAuditQuery => ({
    ...(filter !== 'all' ? { category: filter } : {}),
    ...(query ? { query } : {}),
  }), [filter, query]);

  // A new filter or search starts over and keeps the list fresh while it is open.
  useEffect(() => {
    if (!source) return undefined;
    const current = ++view.current;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = () => {
      timer = setTimeout(() => {
        void enqueue(async () => {
          if (current !== view.current) return;
          const newest = entriesRef.current[0];
          try {
            const page = await source.read(newest ? { ...filters(), after: newest.id } : filters());
            if (current !== view.current) return;
            if (newest && page.hasMore) {
              // More arrived than one page holds: start over rather than leave a gap.
              const fresh = await source.read(filters());
              if (current !== view.current) return;
              setEntries(fresh.entries);
              setHasMore(fresh.hasMore);
            } else if (page.entries.length) {
              setEntries(previous => newest ? [...page.entries, ...previous] : page.entries);
              if (!newest) setHasMore(page.hasMore);
            }
            poll();
          } catch (error) {
            if (current !== view.current) return;
            if (endsServerAudit(error)) report(error);
            else poll();
          }
        });
      }, SERVER_AUDIT_LIMITS.POLL_INTERVAL_MS);
    };
    setEntries([]);
    setHasMore(false);
    setLoading(true);
    void enqueue(async () => {
      if (current !== view.current) return;
      try {
        const page = await source.read(filters());
        if (current !== view.current) return;
        setEntries(page.entries);
        setHasMore(page.hasMore);
        poll();
      } catch (error) {
        if (current === view.current) report(error);
      } finally {
        if (current === view.current) setLoading(false);
      }
    });
    return () => {
      view.current += 1;
      if (timer) clearTimeout(timer);
    };
  }, [source, filters, enqueue, report]);

  // The search applies once the person stops typing.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => () => source?.dispose(), [source]);
  // Losing access or the connection ends the log, as on the desktop.
  useEffect(() => {
    if (!source) return;
    try {
      source.assertCurrent();
    } catch (error) {
      report(error);
    }
  });

  if (!session || !source) return null;
  const loadMore = () => {
    const oldest = entries.at(-1);
    if (loadingMore || loading || !hasMore || !oldest) return;
    const current = view.current;
    setLoadingMore(true);
    void enqueue(async () => {
      try {
        const page = await source.read({ ...filters(), before: oldest.id });
        if (current !== view.current) return;
        setEntries(previous => [...previous, ...page.entries]);
        setHasMore(page.hasMore);
      } catch (error) {
        if (current === view.current) report(error);
      } finally {
        if (current === view.current) setLoadingMore(false);
      }
    });
  };

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={entries}
      keyExtractor={entry => String(entry.id)}
      keyboardShouldPersistTaps="handled"
      onEndReached={loadMore}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={(
        <View style={styles.header}>
          <Text style={styles.detail}>
            {t('serverAudit.subtitle', { server: session.stores.server.serverDetails?.name ?? '', days: SERVER_AUDIT_LIMITS.RETENTION_DAYS })}
          </Text>
          <PillChoices label={t('serverAudit.filterLabel')} value={filter} onChange={setFilter}
            options={[{ value: 'all', label: t('serverAudit.category.all') },
              ...SERVER_AUDIT_CATEGORIES.map(category => ({ value: category, label: t(AUDIT_CATEGORY_LABELS[category]) }))]} />
          <Field label={t('serverAudit.searchLabel')} value={search} onChangeText={setSearch} placeholder={t('serverAudit.searchPlaceholder')}
            maxLength={SERVER_AUDIT_LIMITS.MAX_QUERY_LENGTH} autoCorrect={false} />
        </View>
      )}
      ListEmptyComponent={!loading ? (
        <Text style={styles.empty}>{t(query || filter !== 'all' ? 'serverAudit.noMatches' : 'serverAudit.empty')}</Text>
      ) : <Text style={styles.empty}>{t('serverAudit.loadingMore')}</Text>}
      ListFooterComponent={hasMore ? (
        <Button label={t('serverAudit.loadMore')} variant="secondary" busy={loadingMore} onPress={loadMore} />
      ) : entries.length ? <Text style={styles.empty}>{t('serverAudit.reachedEnd')}</Text> : undefined}
      renderItem={({ item }) => <AuditEntry entry={item} />}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xl * 2 },
  header: { gap: spacing.md, paddingBottom: spacing.sm },
  entry: { flexDirection: 'row', gap: spacing.md, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor },
  entryBody: { flex: 1, gap: 4 },
  summary: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textPrimary },
  strong: { fontFamily: fonts.semibold },
  detail: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  field: { fontFamily: fonts.semibold, color: colors.textSecondary },
  time: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center', padding: spacing.lg },
});
