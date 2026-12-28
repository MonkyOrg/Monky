import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from 'react-native';
import {
  BoundRequests, canManageIdentityBans, listedBanKey, listedBanStatus, readIdentityBans, unbanRequest,
  type IdentityBanScope, type ListedIdentityBan,
} from '@monky/client-core';
import { monky } from '../../app/monky';
import { bindSession, confirmAction, useLeave } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { reportError } from '../../components/feedback';
import { Badge, Button, ChoiceCards, EmptyState, Icon } from '../../components/ui';
import { getLanguage, i18nEvents, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

/** One fact of a ban, as the audit log writes them: the name of the fact, then its value. */
function Detail({ label, value }: { label: string; value: string }) {
  return (
    <Text style={styles.detail}>
      <Text style={styles.detailLabel}>{label}: </Text>{value}
    </Text>
  );
}

/**
 * The server's identity bans, as the desktop's list: the ones in force or, on
 * servers that keep it, the whole history with who banned and who lifted each.
 * The list reads itself again after an unban and when the scope changes.
 */
export function IdentityBansScreen({ navigation, route }: ScreenProps<'IdentityBans'>) {
  const session = monky.session(route.params.key);
  useBus(session?.bus, ['server.updated', 'server.roles_updated']);
  useBus(session?.events, ['network.status']);
  useBus(i18nEvents, ['language.changed']);
  const leave = useLeave(navigation);
  const [scope, setScope] = useState<IdentityBanScope>('active');
  const [rows, setRows] = useState<ListedIdentityBan[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const loads = useRef(0);
  const server = session?.stores.server;
  const allowed = !!server && session?.client.getStatus() === 'CONNECTED' && canManageIdentityBans(server);
  const history = server?.serverDetails?.protocol?.features.includes('identity-ban-history') === true;
  // Losing the permission or the connection closes the list, as the desktop's dialog.
  useEffect(() => { if (!allowed) leave(); }, [allowed, leave]);

  /** Reads the first page, or the page before `before` to add below the list. */
  const load = useCallback((before: number | null) => {
    if (!session) return;
    const load = ++loads.current;
    const binding = bindSession(session);
    const requests = new BoundRequests(session.client);
    setBusy(true);
    setFailed(false);
    readIdentityBans((...message) => requests.send(id => session.client.sendRequest(...message, id)),
      { history, scope, before }).then(page => {
      if (load !== loads.current || binding.failure()) return;
      setRows(current => before !== null ? [...current, ...page.rows] : page.rows);
      setCursor(page.nextCursor);
      setLoaded(true);
    }, (error: unknown) => {
      if (load !== loads.current || binding.failure()) return;
      setFailed(true);
      reportError(error, t('serverAdmin.bansLoadFailed'));
    }).finally(() => { if (load === loads.current) setBusy(false); });
  }, [session, history, scope]);
  // A new scope starts the list again; leaving drops whatever is still on its way.
  useEffect(() => {
    setRows([]);
    setCursor(null);
    setLoaded(false);
    load(null);
    return () => { loads.current += 1; };
  }, [load]);

  if (!session || !allowed) return null;
  const time = (value: number) => new Date(value).toLocaleString(getLanguage());
  const moderator = (person: { nickname: string } | null | undefined) => person?.nickname ?? t('identity.banUnknownModerator');
  const unban = async (row: ListedIdentityBan) => {
    if (busy) return;
    const confirmed = await confirmAction({
      title: t('identity.unban'), message: t('identity.unbanConfirmNamed', { name: row.ban.nickname }), confirm: t('identity.unban'), destructive: true,
    });
    if (!confirmed) return;
    const binding = bindSession(session);
    setBusy(true);
    try {
      await session.client.sendRequest(...unbanRequest(row));
    } catch (error) {
      if (binding.failure()) {
        setBusy(false);
        return;
      }
      reportError(error, t('serverAdmin.unbanFailed'));
    }
    // After an unban, or a refusal that may mean the list is stale, it is read again.
    if (!binding.failure()) load(null);
  };

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={rows}
      keyExtractor={listedBanKey}
      ListHeaderComponent={(
        <View style={styles.header}>
          <Text style={styles.hint}>{t('identity.banHistoryHint')}</Text>
          <ChoiceCards value={scope} onChange={setScope} options={[
            { value: 'active', label: t('identity.bansActive'), description: t('identity.bansActiveDescription'), icon: 'gavel' },
            { value: 'all', label: t('identity.bansHistory'), icon: 'history', disabled: !history || busy,
              description: history ? t('identity.bansHistoryDescription') : t('identity.banHistoryRequiresUpdate') },
          ]} />
        </View>
      )}
      ListEmptyComponent={busy ? <ActivityIndicator style={styles.loading} color={colors.accentPrimary} />
        : failed ? <Button label={t('common.retry')} icon="refresh" variant="secondary" onPress={() => load(null)} />
          : loaded ? <EmptyState icon={scope === 'active' ? 'gavel' : 'history'} text={t(scope === 'active' ? 'identity.noBans' : 'identity.noBanHistory')} />
            : undefined}
      ListFooterComponent={cursor !== null ? (
        <Button label={t('identity.bansLoadMore')} variant="secondary" busy={busy} onPress={() => load(cursor)} />
      ) : undefined}
      renderItem={({ item: row }) => {
        const status = listedBanStatus(row);
        const active = status === 'active';
        const { ban, history: entry } = row;
        return (
          <View style={styles.record}>
            <Icon name="gavel" color={active ? colors.accentPrimary : colors.textMuted} />
            <View style={styles.recordBody}>
              <View style={styles.recordHeader}>
                <Text style={styles.name} numberOfLines={1}>{ban.nickname}</Text>
                <Badge label={t(`identity.banStatus.${status}`)} tone={active ? 'danger' : 'neutral'} />
              </View>
              <Text style={styles.detail}>{ban.expiresAt === null ? t('identity.banPermanent') : t('identity.banUntil', { time: time(ban.expiresAt) })}</Text>
              <Detail label={t('identity.banCreatedAt')} value={time(ban.createdAt)} />
              <Detail label={t('identity.banCreatedBy')} value={moderator(entry?.createdBy)} />
              {entry && entry.endedAt !== null ? (
                <>
                  <Detail label={t('identity.banEndedAt')} value={time(entry.endedAt)} />
                  <Detail label={t('identity.banEndedBy')} value={moderator(entry.endedBy)} />
                </>
              ) : null}
              <Detail label={t('identity.banReason')} value={ban.reason} />
              <Text style={styles.note}>{t(ban.showReason ? 'identity.banReasonVisible' : 'identity.banReasonHidden')}</Text>
              {active ? (
                <Button label={t('identity.unban')} variant="secondary" icon="lock-open" disabled={busy} style={styles.unban}
                  onPress={() => void unban(row)} />
              ) : null}
            </View>
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.xl * 2 },
  header: { gap: spacing.md, paddingBottom: spacing.sm },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  loading: { margin: spacing.xl },
  record: {
    flexDirection: 'row', gap: spacing.md, padding: spacing.md, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  recordBody: { flex: 1, gap: 4 },
  recordHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  name: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  detail: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  detailLabel: { fontFamily: fonts.semibold },
  note: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  unban: { alignSelf: 'flex-start', marginTop: spacing.xs },
});
