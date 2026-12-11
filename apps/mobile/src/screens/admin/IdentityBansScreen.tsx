import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import {
  BoundRequests, canManageIdentityBans, listedBanKey, listedBanStatus, readIdentityBans, unbanRequest,
  type IdentityBanScope, type ListedIdentityBan,
} from '@monky/client-core';
import { monky } from '../../app/monky';
import { bindSession, confirmAction, useLeave } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { reportError } from '../../components/feedback';
import { Button, ChoiceCards } from '../../components/ui';
import { getLanguage, i18nEvents, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';

/**
 * The server's identity bans, as the desktop's list: the ones in force or, on
 * servers that keep it, the whole history with who banned and who lifted each.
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
    readIdentityBans((...message) => requests.send(id => session.client.sendRequest(...message, id)),
      { history, scope, before }).then(page => {
      if (load !== loads.current || binding.failure()) return;
      setRows(current => before !== null ? [...current, ...page.rows] : page.rows);
      setCursor(page.nextCursor);
      setLoaded(true);
    }, (error: unknown) => {
      if (load === loads.current && !binding.failure()) reportError(error, t('identity.banFailed'));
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
      if (!binding.failure()) load(null);
    } catch (error) {
      if (!binding.failure()) reportError(error, t('identity.banFailed'));
      setBusy(false);
    }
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
          <Button label={t('common.refresh')} icon="refresh" variant="secondary" busy={busy} onPress={() => load(null)} />
        </View>
      )}
      ListEmptyComponent={loaded ? <Text style={styles.hint}>{t(scope === 'active' ? 'identity.noBans' : 'identity.noBanHistory')}</Text> : undefined}
      ListFooterComponent={cursor !== null ? (
        <Button label={t('identity.bansLoadMore')} variant="secondary" busy={busy} onPress={() => load(cursor)} />
      ) : undefined}
      renderItem={({ item: row }) => {
        const status = listedBanStatus(row);
        const { ban, history: entry } = row;
        return (
          <View style={styles.record}>
            <View style={styles.recordHeader}>
              <Text style={styles.name} numberOfLines={1}>{ban.nickname}</Text>
              <Text style={[styles.status, status === 'active' && styles.statusActive]}>{t(`identity.banStatus.${status}`)}</Text>
            </View>
            <Text style={styles.detail}>{ban.expiresAt === null ? t('identity.banPermanent') : t('identity.banUntil', { time: time(ban.expiresAt) })}</Text>
            <Text style={styles.detail}>{t('identity.banCreatedAt')}: {time(ban.createdAt)}</Text>
            <Text style={styles.detail}>{t('identity.banCreatedBy')}: {entry?.createdBy?.nickname ?? t('identity.banUnknownModerator')}</Text>
            {entry && entry.endedAt !== null ? (
              <>
                <Text style={styles.detail}>{t('identity.banEndedAt')}: {time(entry.endedAt)}</Text>
                <Text style={styles.detail}>{t('identity.banEndedBy')}: {entry.endedBy?.nickname ?? t('identity.banUnknownModerator')}</Text>
              </>
            ) : null}
            <Text style={styles.reasonLabel}>{t('identity.banReason')}</Text>
            <Text style={styles.reason}>{ban.reason}</Text>
            <Text style={styles.detail}>{t(ban.showReason ? 'identity.banReasonVisible' : 'identity.banReasonHidden')}</Text>
            {status === 'active' ? (
              <Button label={t('identity.unban')} variant="secondary" icon="lock-open" disabled={busy} onPress={() => void unban(row)} />
            ) : null}
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xl * 2 },
  header: { gap: spacing.md, paddingBottom: spacing.sm },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  record: { gap: 4, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard },
  recordHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  name: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  status: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textSecondary, backgroundColor: colors.bgActive,
    borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden',
  },
  statusActive: { color: colors.dangerText, backgroundColor: translucent(colors.danger, 15) },
  detail: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  reasonLabel: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textPrimary, marginTop: spacing.xs },
  reason: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textPrimary },
});
