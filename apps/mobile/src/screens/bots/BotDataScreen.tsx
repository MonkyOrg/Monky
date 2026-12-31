import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { BotDeviceStorageEntry } from '@monky/shared';
import { formatBytes } from '@monky/client-core';
import { botStorage, onBotStorageChanged } from '../../app/miniapps/storage';
import { confirmAction } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { BotStorageUsageView } from '../../components/bots/BotStorageSettings';
import { reportError, reportSuccess } from '../../components/feedback';
import { Button, EmptyState, Icon } from '../../components/ui';
import { i18nEvents, t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

const DECISIONS = {
  ask: 'botStorage.localDecision.ask',
  always: 'botStorage.localDecision.always',
  never: 'botStorage.localDecision.never',
} as const;

const entryName = ({ scope }: BotDeviceStorageEntry) => t('botStorage.localEntry', { bot: scope.botName, server: scope.serverName });

/**
 * What miniapps stored on this phone, of every server and bot, including those
 * the person no longer uses: the desktop's list of bot data on this computer.
 */
export function BotDataScreen() {
  useBus(i18nEvents, ['language.changed']);
  const [entries, setEntries] = useState<BotDeviceStorageEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const reading = useRef(0);

  const load = useCallback(async () => {
    const request = ++reading.current;
    try {
      const next = await botStorage().list();
      if (request !== reading.current) return;
      setEntries(next);
      setFailed(false);
    } catch {
      if (request === reading.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const off = onBotStorageChanged(() => { void load(); });
    return () => {
      reading.current++;
      off();
    };
  }, [load]);

  const remove = async (entry: BotDeviceStorageEntry) => {
    const agreed = await confirmAction({
      title: t('botStorage.localRemoveTitle'),
      message: t('botStorage.localRemoveConfirm', {
        bot: entry.scope.botName, server: entry.scope.serverName, size: formatBytes(entry.usage.usedBytes),
      }),
      confirm: t('botStorage.localRemove'), destructive: true,
    });
    if (!agreed) return;
    setRemoving(entry.id);
    try {
      await botStorage().forget(entry.id);
      reportSuccess(t('botStorage.localRemoved'));
    } catch {
      reportError(null, t('botStorage.localRemoveFailed'));
    }
    setRemoving(null);
    await load();
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.hint}>{t('botStorage.localDescription')}</Text>
      {failed ? (
        <>
          <Text style={styles.hint}>{t('botStorage.localLoadFailed')}</Text>
          <Button label={t('common.refresh')} icon="refresh" variant="secondary" onPress={() => void load()} />
        </>
      ) : null}
      {!entries && !failed ? <ActivityIndicator color={colors.accentPrimary} accessibilityLabel={t('botStorage.loading')} /> : null}
      {entries && !entries.length && !failed ? <EmptyState icon="smart-toy" text={t('botStorage.localEmpty')} /> : null}
      {entries?.map(entry => (
        <View key={entry.id} style={styles.entry}>
          <View style={styles.header}>
            <Icon name="smart-toy" color={colors.accentPrimary} />
            <Text style={styles.name}>{entryName(entry)}</Text>
          </View>
          <Text style={styles.meta}>{t(DECISIONS[entry.decision])} · {new URL(entry.scope.serverUrl).host}</Text>
          <BotStorageUsageView usage={entry.usage} />
          <Button label={t('botStorage.localRemove')} accessibilityLabel={`${t('botStorage.localRemove')}: ${entryName(entry)}`} icon="delete" variant="danger"
            busy={removing === entry.id} disabled={removing !== null} onPress={() => void remove(entry)} />
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xl * 2 },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  entry: {
    gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgCard,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  name: { flex: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  meta: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
});
