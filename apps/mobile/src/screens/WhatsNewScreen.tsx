import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from 'react-native';
import {
  ReleaseHistory, parseClientReleaseNotes, releaseNoteGroups, type ClientNoteGroup, type ClientReleaseNotes, type PastRelease,
} from '@monky/client-core';
import { fetchReleaseHistory, fetchVersionReleaseNotes } from '@monky/shared';
import { installedVersion } from '../app/appUpdates';
import { useBus } from '../app/useBus';
import { reportError } from '../components/feedback';
import { openDownloadPage } from '../components/main/UpdateNotice';
import { Button, EmptyState, Icon, type IconName } from '../components/ui';
import { getLanguage, i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

const GROUP_ICONS: Record<ClientNoteGroup, IconName> = { novidades: 'auto-awesome', correcoes: 'healing', outros: 'tune' };

function NoteGroups({ notes }: { notes: ClientReleaseNotes }) {
  return releaseNoteGroups(notes).map(({ group, label, items }) => (
    <View key={group} style={styles.group}>
      <View style={styles.groupHeader}>
        <Icon name={GROUP_ICONS[group]} size={18} color={colors.accentPrimary} />
        <Text style={styles.groupTitle}>{label}</Text>
      </View>
      {items.map((item, index) => (
        <View key={index} style={styles.item}>
          <Text style={styles.bullet} accessibilityElementsHidden importantForAccessibility="no">{'\u2022'}</Text>
          <Text style={styles.text}>{item}</Text>
        </View>
      ))}
    </View>
  ));
}

function PastReleaseCard({ release }: { release: PastRelease }) {
  const told = release.notes.kind === 'curated' || release.notes.kind === 'legacy';
  return (
    <View style={styles.release}>
      <View style={styles.releaseHeader}>
        <Text style={styles.releaseTitle} accessibilityRole="header">{t('changelog.versionHeading', { version: release.version })}</Text>
        {release.publishedAt ? (
          <Text style={styles.date}>{new Intl.DateTimeFormat(getLanguage(), { dateStyle: 'medium' }).format(new Date(release.publishedAt))}</Text>
        ) : null}
      </View>
      {told ? <NoteGroups notes={release.notes} /> : <Text style={styles.hint}>{t('changelog.historyNoHighlights')}</Text>}
    </View>
  );
}

/** What a version brought and, scrolling down, what came before it: the desktop's "Novidades". */
export function WhatsNewScreen({ route }: ScreenProps<'WhatsNew'>) {
  useBus(i18nEvents, ['language.changed']);
  const version = route.params?.version ?? installedVersion;
  const [attempt, setAttempt] = useState(0);
  const [notes, setNotes] = useState<ClientReleaseNotes | 'loading' | 'failed'>('loading');
  const [releases, setReleases] = useState<PastRelease[]>([]);
  const [state, setState] = useState<ReleaseHistory['state']>('idle');
  const history = useRef<ReleaseHistory | null>(null);

  const loadMore = useCallback(async () => {
    const current = history.current;
    if (!current || current.state === 'loading' || current.state === 'done') return;
    try {
      let fresh: PastRelease[] = [];
      // A page may hold only versions already listed: the list would not grow, and scrolling would never ask again.
      do {
        const loading = current.loadMore();
        setState(current.state);
        fresh = await loading;
        if (current !== history.current) return;
      } while (!fresh.length && current.state === 'idle');
      setReleases([...current.releases]);
    } catch (error) {
      if (current !== history.current) return;
      console.warn('[WhatsNew] Could not load release history', error);
      reportError(null, t('changelog.historyFailed'));
    }
    setState(current.state);
  }, []);

  useEffect(() => {
    let open = true;
    setNotes('loading');
    setReleases([]);
    setState('idle');
    void fetchVersionReleaseNotes(version).then(result => {
      if (!open) return;
      if (!result.ok || !result.version) {
        console.warn('[WhatsNew] Could not load release notes', result.error);
        setNotes('failed');
        return;
      }
      setNotes(parseClientReleaseNotes(result.body ?? ''));
      history.current = new ReleaseHistory(result.version, (page, before) => fetchReleaseHistory(version, page, before));
      void loadMore();
    });
    return () => {
      open = false;
      history.current = null;
    };
  }, [version, attempt, loadMore]);

  const problem = notes === 'failed' ? t('changelog.loadFailed')
    : notes !== 'loading' && notes.kind === 'invalid' ? t('changelog.invalid')
      : notes !== 'loading' && notes.kind === 'empty' ? t('changelog.noHighlights') : null;

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={releases}
      keyExtractor={release => release.version}
      onEndReached={() => { if (state === 'idle') void loadMore(); }}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={(
        <View style={styles.current}>
          <Text style={styles.title} accessibilityRole="header">{t('changelog.versionHeading', { version })}</Text>
          {notes === 'loading' ? <ActivityIndicator color={colors.accentPrimary} accessibilityLabel={t('changelog.loading')} />
            : problem || notes === 'failed' ? <EmptyState icon={notes === 'failed' ? 'cloud-off' : 'auto-awesome'} text={problem ?? ''} />
              : (
                <>
                  <Text style={styles.hint}>{t(notes.kind === 'legacy' ? 'changelog.legacyIntro' : 'changelog.intro')}</Text>
                  <NoteGroups notes={notes} />
                </>
              )}
          {notes === 'failed' ? <Button label={t('changelog.retry')} icon="refresh" onPress={() => setAttempt(value => value + 1)} /> : null}
          <Button label={t('changelog.viewOnGithub')} icon="open-in-new" variant="secondary"
            onPress={() => openDownloadPage(`https://github.com/MonkyOrg/Monky/releases/tag/${encodeURIComponent(`v${version}`)}`)} />
          {releases.length ? <Text style={styles.older} accessibilityRole="header">{t('changelog.olderVersions')}</Text> : null}
        </View>
      )}
      renderItem={({ item }) => <PastReleaseCard release={item} />}
      ListFooterComponent={state === 'loading' ? <ActivityIndicator color={colors.accentPrimary} accessibilityLabel={t('changelog.historyLoading')} />
        : state === 'error' ? <Button label={t('changelog.retry')} icon="refresh" variant="secondary" onPress={() => void loadMore()} />
          : state === 'done' && releases.length ? <Text style={styles.end}>{t('changelog.historyEnd')}</Text> : undefined}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xl * 2 },
  current: { gap: spacing.md },
  title: { fontFamily: fonts.bold, fontSize: fontSize.heading, color: colors.textPrimary },
  older: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary, marginTop: spacing.sm },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  group: { gap: spacing.xs },
  groupHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  groupTitle: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  item: { flexDirection: 'row', gap: spacing.sm },
  bullet: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted },
  text: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  release: {
    gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  releaseHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.sm },
  releaseTitle: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  date: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  end: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center', padding: spacing.md },
});
