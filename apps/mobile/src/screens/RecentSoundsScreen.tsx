import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, View } from 'react-native';
import {
  LIMITS, MessageType, recentSoundDownloadSchema, recentSoundEntrySchema, recentSoundsListSchema,
  type RecentSoundDownload, type RecentSoundsList,
} from '@monky/shared';
import { formatBytes } from '@monky/client-core';
import { monky } from '../app/monky';
import { saveSound } from '../app/soundboard/library';
import { soundboardPlayer } from '../app/soundboard/playback';
import { RECENT_PREVIEW } from '../app/soundboard/soundboard';
import { useBus } from '../app/useBus';
import { reportError, reportSuccess } from '../components/feedback';
import { Button, Icon, IconButton } from '../components/ui';
import { getLanguage, i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../theme';

type Loaded = { state: 'loading' } | { state: 'failed'; message: string } | { state: 'ready'; list: RecentSoundsList };

/**
 * The server's recent sounds (recent-sounds), as the desktop's "Áudios recentes": each sound
 * played lately on the server, once, to hear here and keep among the phone's own sounds.
 */
export function RecentSoundsScreen({ navigation, route }: ScreenProps<'RecentSounds'>) {
  const { key } = route.params;
  const session = monky.session(key);
  useBus(i18nEvents, ['language.changed']);
  useBus(soundboardPlayer.events, ['changed']);
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [previewing, setPreviewing] = useState<string | null>(null);
  const mounted = useRef(true);
  /** Bumped by every preview asked for: a sound that arrives after another was asked is not played. */
  const previewRequest = useRef(0);
  const sounds = useRef(new Map<string, Promise<RecentSoundDownload>>());

  useLayoutEffect(() => {
    navigation.setOptions({ title: t('recentSounds.title') });
  });

  const load = useCallback(async () => {
    if (!session) return;
    setLoaded({ state: 'loading' });
    try {
      const list = recentSoundsListSchema.parse(await session.client.sendRequest<unknown>(MessageType.RECENT_SOUNDS_LIST, {}));
      if (mounted.current) setLoaded({ state: 'ready', list });
    } catch (error) {
      if (mounted.current) setLoaded({ state: 'failed', message: error instanceof Error && error.message ? error.message : t('recentSounds.loadFailed') });
    }
  }, [session]);

  useEffect(() => {
    mounted.current = true;
    void load();
    // A sound played on the server while the list is open joins it at the top.
    const stopAdded = session?.events.on(`message.${MessageType.RECENT_SOUND_ADDED}`, (payload: unknown) => {
      const entry = recentSoundEntrySchema.safeParse(payload);
      if (!entry.success) return;
      setLoaded(current => current.state !== 'ready' || !current.list.enabled ? current : {
        state: 'ready',
        list: { ...current.list, items: [entry.data, ...current.list.items.filter(item => item.id !== entry.data.id)].slice(0, current.list.limit) },
      });
    });
    return () => {
      mounted.current = false;
      stopAdded?.();
      soundboardPlayer.stop(RECENT_PREVIEW);
    };
  }, [load, session]);

  // The preview ended on its own.
  const playingPreview = soundboardPlayer.isPlaying(RECENT_PREVIEW);
  useEffect(() => {
    if (!playingPreview) setPreviewing(null);
  }, [playingPreview]);

  if (!session) return null;

  const sound = (id: string): Promise<RecentSoundDownload> => {
    const cached = sounds.current.get(id);
    if (cached) return cached;
    const pending = session.client.sendRequest<unknown>(MessageType.RECENT_SOUND_DOWNLOAD, { id }, undefined, LIMITS.RECENT_SOUND_DOWNLOAD_TIMEOUT_MS)
      .then(value => recentSoundDownloadSchema.parse(value))
      .catch((error: unknown) => {
        sounds.current.delete(id);
        throw error;
      });
    sounds.current.set(id, pending);
    return pending;
  };
  const withBusy = async (id: string, run: () => Promise<void>) => {
    setBusy(current => new Set(current).add(id));
    try {
      await run();
    } finally {
      if (mounted.current) setBusy(current => { const next = new Set(current); next.delete(id); return next; });
    }
  };
  const preview = (id: string) => {
    const request = ++previewRequest.current;
    if (previewing === id) {
      soundboardPlayer.stop(RECENT_PREVIEW);
      return;
    }
    void withBusy(id, async () => {
      try {
        const data = await sound(id);
        if (!mounted.current || request !== previewRequest.current) return;
        soundboardPlayer.playBytes({ userId: RECENT_PREVIEW, userName: t('common.you'), soundName: data.soundName, base64: data.audioBase64, mimeType: data.mimeType });
        setPreviewing(id);
      } catch (error) {
        if (mounted.current) reportError(error, t('recentSounds.previewFailed'));
      }
    });
  };
  const keep = (id: string) => {
    void withBusy(id, async () => {
      try {
        const data = await sound(id);
        if (!mounted.current) return;
        reportSuccess(t('recentSounds.savedPhone', { name: saveSound(data.soundName, data.mimeType, data.audioBase64) }));
      } catch (error) {
        if (mounted.current) reportError(error, t('recentSounds.downloadFailed'));
      }
    });
  };

  if (loaded.state === 'loading') return <View style={styles.center}><ActivityIndicator color={colors.accentPrimary} /></View>;
  if (loaded.state === 'failed') {
    return (
      <View style={styles.center}>
        <Text style={styles.empty} accessibilityRole="alert">{loaded.message}</Text>
        <Button label={t('common.retry')} icon="refresh" variant="secondary" onPress={() => { void load(); }} />
      </View>
    );
  }
  const { list } = loaded;
  if (!list.enabled) {
    return (
      <View style={styles.center}>
        <Icon name="history-toggle-off" size={32} color={colors.textMuted} />
        <Text style={styles.empty}>{t('recentSounds.disabled')}</Text>
      </View>
    );
  }
  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={list.items}
      keyExtractor={item => item.id}
      ListHeaderComponent={(
        <View style={styles.header}>
          <View style={styles.overview}>
            <Icon name="history" size={22} color={colors.accentPrimary} />
            <View style={styles.grow}>
              <Text style={styles.title}>{t('recentSounds.aboutTitle')}</Text>
              <Text style={styles.text}>{t('recentSounds.about')}</Text>
            </View>
          </View>
          <View style={styles.heading}>
            <Text style={styles.title}>{t('recentSounds.history')}</Text>
            <Text style={styles.text}>{t('recentSounds.capacity', { count: list.items.length, limit: list.limit })}</Text>
          </View>
        </View>
      )}
      ListEmptyComponent={(
        <View style={styles.center}>
          <Icon name="music-off" size={32} color={colors.textMuted} />
          <Text style={styles.empty}>{t('recentSounds.empty')}</Text>
        </View>
      )}
      renderItem={({ item }) => {
        const loading = busy.has(item.id);
        const active = previewing === item.id;
        return (
          <View style={[styles.item, active && styles.itemPlaying]}>
            <IconButton icon={active ? 'stop' : 'play-arrow'} busy={loading && !active} active={active}
              label={active ? t('soundboard.stopPlayback') : t('recentSounds.previewNamed', { name: item.soundName })}
              onPress={() => preview(item.id)} />
            <View style={styles.grow}>
              <Text style={styles.name} numberOfLines={2}>{item.soundName}</Text>
              <Text style={styles.text}>{t('recentSounds.playedBy', { user: item.userName })}</Text>
              <Text style={styles.text}>{new Date(item.playedAt).toLocaleString(getLanguage())} · {formatBytes(item.sizeBytes)}</Text>
            </View>
            <IconButton icon="download" label={t('recentSounds.downloadNamed', { name: item.soundName })} disabled={loading}
              onPress={() => keep(item.id)} />
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { gap: spacing.sm, padding: spacing.lg, paddingBottom: spacing.xl * 2 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl, backgroundColor: colors.bgApp },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center' },
  header: { gap: spacing.md, marginBottom: spacing.sm },
  overview: {
    flexDirection: 'row', gap: spacing.md, padding: spacing.md, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  grow: { flex: 1, gap: 2 },
  title: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  text: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  item: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  itemPlaying: { borderColor: colors.accentPrimary },
  name: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
});
