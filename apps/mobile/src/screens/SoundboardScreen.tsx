import { useLayoutEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { matchesSearch, showsRecentSounds, sortFavoritesFirst } from '@monky/client-core';
import { monky } from '../app/monky';
import { preferenceEvents, preferences, updatePreferences } from '../app/preferences';
import {
  addSounds, deleteSound, isFavorite, libraryEvents, listSounds, renameProblem, renameSound, toggleFavorite, type PhoneSound,
} from '../app/soundboard/library';
import { soundboardPlayer } from '../app/soundboard/playback';
import { currentRestriction, isSending, isOwnPlayback, playSound, soundboardEvents, stopPlayback } from '../app/soundboard/soundboard';
import { useBus } from '../app/useBus';
import { reportError, reportSuccess } from '../components/feedback';
import { Sheet, SheetAction } from '../components/Sheet';
import { Button, Card, Field, Icon, IconButton, PillChoices, Section, Toggle } from '../components/ui';
import { getLanguage, i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';

const VOLUME_STEP = 10;

/** The soundboard volume, 0 to 100, in steps a finger hits; read and set as one adjustable control. */
function VolumeStepper({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const set = (next: number) => onChange(Math.max(0, Math.min(100, next)));
  return (
    <View style={styles.stepper} accessible accessibilityRole="adjustable" accessibilityLabel={t('settings.soundboardVolume')}
      accessibilityValue={{ min: 0, max: 100, now: value, text: `${value}%` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={event => set(value + (event.nativeEvent.actionName === 'increment' ? VOLUME_STEP : -VOLUME_STEP))}>
      <IconButton icon="remove" label={t('soundboard.volumeDown')} disabled={value <= 0} onPress={() => set(value - VOLUME_STEP)} />
      <Text style={styles.volume}>{value}%</Text>
      <IconButton icon="add" label={t('soundboard.volumeUp')} disabled={value >= 100} onPress={() => set(value + VOLUME_STEP)} />
    </View>
  );
}

function Notice({ tone, icon, text }: { tone: 'danger' | 'warning'; icon: 'block' | 'info-outline'; text: string }) {
  const color = tone === 'danger' ? colors.danger : colors.warning;
  return (
    <View style={[styles.notice, { borderColor: color, backgroundColor: translucent(color, 12) }]} accessibilityRole="text">
      <Icon name={icon} size={18} color={tone === 'danger' ? colors.dangerText : colors.warning} />
      <Text style={styles.noticeText}>{text}</Text>
    </View>
  );
}

/**
 * The soundboard on the phone, as on the desktop and the web version: the person's sounds (kept
 * on this phone), played to the call or as a preview out of one, the clips playing now, the
 * soundboard volume and the server's recent sounds.
 */
export function SoundboardScreen({ navigation, route }: ScreenProps<'Soundboard'>) {
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  useBus(libraryEvents, ['changed']);
  useBus(soundboardPlayer.events, ['changed']);
  useBus(soundboardEvents, ['sending']);
  useBus(monky.bus, ['call.changed', 'sessions.changed']);
  const call = monky.call;
  const serverKey = call?.session.key ?? route.params.key ?? null;
  const session = serverKey ? monky.session(serverKey) : undefined;
  useBus(session?.bus, ['server.updated', 'server.roles_updated', 'user.updated']);
  const [query, setQuery] = useState('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState<PhoneSound | null>(null);
  const [renaming, setRenaming] = useState<{ sound: PhoneSound; name: string } | null>(null);

  useLayoutEffect(() => {
    navigation.setOptions({ title: t('settings.tabSoundboard') });
  });

  const prefs = preferences();
  const sounds = listSounds();
  const shown = sortFavoritesFirst(
    sounds.filter(sound => (!favoritesOnly || isFavorite(sound)) && (!query.trim() || matchesSearch(sound.name, query))),
    sound => ({ favorite: isFavorite(sound), name: sound.name, identity: sound.fileName }),
    getLanguage(),
  );
  const restriction = currentRestriction(serverKey);
  const playing = soundboardPlayer.list();
  const recent = session && showsRecentSounds(session.stores.server.serverDetails) ? session.key : null;

  const add = async () => {
    setAdding(true);
    try {
      const result = await addSounds();
      if (result?.added) reportSuccess(t('soundboard.added', { count: result.added }));
      if (result?.skipped) reportError(null, t('soundboard.skipped', { count: result.skipped }));
    } catch {
      reportError(null, t('soundboard.fileError.io_failed'));
    } finally {
      setAdding(false);
    }
  };
  const play = (sound: PhoneSound) => {
    playSound(sound, serverKey).catch((error: unknown) => reportError(error, t('soundboard.playFailed', { name: sound.name })));
  };
  const remove = (sound: PhoneSound) => {
    setMenu(null);
    Alert.alert(t('soundboard.delete'), t('soundboard.deletePhoneConfirm', { name: sound.name }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('soundboard.delete'), style: 'destructive', onPress: () => {
          try {
            deleteSound(sound);
          } catch {
            reportError(null, t('soundboard.fileError.io_failed'));
          }
        },
      },
    ]);
  };
  const saveName = () => {
    if (!renaming) return;
    try {
      renameSound(renaming.sound, renaming.name.trim());
      setRenaming(null);
    } catch (error) {
      reportError(error, t('soundboard.fileError.io_failed'));
    }
  };

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Section icon="library-music" title={t('settings.soundboardSection')} description={t('soundboard.formatsBadge')}>
          <View style={styles.row}>
            <Button label={t('media.addSounds')} icon="upload-file" busy={adding} onPress={() => { void add(); }} style={styles.grow} />
          </View>
          <Text style={styles.hint}>
            {t('soundboard.phoneStorage')} · {t(sounds.length === 1 ? 'soundboard.soundCount.one' : 'soundboard.soundCount.other', { count: sounds.length })}
          </Text>
        </Section>

        <Section icon="volume-up" title={t('soundboard.quickSettings')}>
          <Card title={t('settings.soundboardVolume')} description={t('settings.soundboardVolumeDesc')}>
            <VolumeStepper value={prefs.soundboardVolume} onChange={soundboardVolume => updatePreferences({ soundboardVolume })} />
          </Card>
          <Card title={t('settings.soundboardMute')} description={t('settings.soundboardMuteDesc')}>
            <Toggle value={prefs.soundboardMuted} label={t('settings.soundboardMute')} onChange={soundboardMuted => updatePreferences({ soundboardMuted })} />
          </Card>
          <Card title={t('settings.soundboardLimiter')} description={t('soundboard.limiterPhone')}>
            <Toggle value={false} label={t('settings.soundboardLimiter')} disabled onChange={() => {}} />
          </Card>
        </Section>

        {restriction ? <Notice tone="danger" icon="block" text={t(restriction)} /> : null}
        {!call ? <Notice tone="warning" icon="info-outline" text={t('soundboard.localPreviewOnly')} /> : null}

        <Section icon="graphic-eq" title={t('soundboard.nowPlaying')}>
          {playing.length ? playing.map(clip => (
            <Card key={clip.userId} title={clip.soundName} description={clip.userName}>
              <IconButton icon="stop" label={`${t('soundboard.stopPlayback')}: ${clip.soundName}`} onPress={() => stopPlayback(clip.userId)}
                active={isOwnPlayback(clip.userId)} />
            </Card>
          )) : <Text style={styles.hint}>{t('soundboard.nothingPlaying')}</Text>}
        </Section>

        {recent ? (
          <Card title={t('recentSounds.title')} description={t('soundboard.recentHint')} onPress={() => navigation.navigate('RecentSounds', { key: recent })}>
            <Icon name="chevron-right" />
          </Card>
        ) : null}

        <View style={styles.list}>
          <Text style={styles.hint}>{t('soundboard.footerHintTouch')}</Text>
          <Field label={t('common.search')} placeholder={t('soundboard.searchPlaceholder')} value={query} onChangeText={setQuery}
            autoCapitalize="none" autoCorrect={false} />
          <PillChoices label={t('favorites.filterLabel')} value={favoritesOnly ? 'favorites' : 'all'}
            onChange={value => setFavoritesOnly(value === 'favorites')}
            options={[{ value: 'all', label: t('favorites.all') }, { value: 'favorites', label: t('favorites.only') }]} />
          {shown.map(sound => {
            const sendingNow = isSending(sound);
            const favorite = isFavorite(sound);
            return (
              <Pressable key={sound.fileName} accessibilityRole="button"
                accessibilityLabel={sendingNow ? `${sound.name}, ${t('soundboard.sending')}` : sound.name}
                accessibilityHint={t('soundboard.footerHintTouch')} accessibilityState={{ busy: sendingNow }}
                onPress={() => play(sound)} onLongPress={() => setMenu(sound)}
                style={({ pressed }) => [styles.sound, pressed && styles.soundPressed, sendingNow && styles.soundSending]}>
                <Icon name={sendingNow ? 'hourglass-top' : 'play-circle-outline'} size={24} color={colors.accentPrimary} />
                <View style={styles.soundText}>
                  <Text style={styles.soundName} numberOfLines={2}>{sound.name}</Text>
                  <Text style={styles.hint}>{sendingNow ? t('soundboard.sending') : `${sound.ext.slice(1).toUpperCase()} · ${Math.max(1, Math.round(sound.sizeBytes / 1024))} KB`}</Text>
                </View>
                <IconButton icon={favorite ? 'star' : 'star-border'} active={favorite}
                  label={favorite ? t('favorites.remove', { name: sound.name }) : t('favorites.add', { name: sound.name })}
                  onPress={() => toggleFavorite(sound)} />
                <IconButton icon="more-vert" label={t('soundboard.moreActions', { name: sound.name })} onPress={() => setMenu(sound)} />
              </Pressable>
            );
          })}
          {!sounds.length ? (
            <View style={styles.empty}>
              <Icon name="library-music" size={32} color={colors.textMuted} />
              <Text style={styles.emptyTitle}>{t('soundboard.emptyTitle')}</Text>
              <Text style={styles.hint}>{t('soundboard.emptyDesc')}</Text>
            </View>
          ) : !shown.length ? (
            <View style={styles.empty}>
              <Icon name="search-off" size={32} color={colors.textMuted} />
              <Text style={styles.emptyTitle}>{favoritesOnly && !query.trim() ? t('favorites.emptySoundsTitle') : t('soundboard.noSearchResultsTitle')}</Text>
              <Text style={styles.hint}>{favoritesOnly && !query.trim() ? t('favorites.emptySoundsDescription')
                : t('soundboard.noSearchResultsDesc', { query: query.trim() })}</Text>
            </View>
          ) : null}
        </View>
      </ScrollView>

      <Sheet visible={!!menu} onClose={() => setMenu(null)} title={menu?.name}>
        {menu ? (
          <>
            <SheetAction icon={isFavorite(menu) ? 'star' : 'star-border'} label={isFavorite(menu) ? t('favorites.removeShort') : t('favorites.addShort')}
              onPress={() => { toggleFavorite(menu); setMenu(null); }} />
            <SheetAction icon="edit" label={t('soundboard.rename')} onPress={() => { setRenaming({ sound: menu, name: menu.name }); setMenu(null); }} />
            <SheetAction icon="content-cut" label={t('soundboard.edit')} disabledReason={t('soundboard.editPhone')} onPress={() => {}} />
            <SheetAction icon="keyboard" label={t('soundboard.shortcut')} disabledReason={t('soundboard.shortcutsPhone')} onPress={() => {}} />
            <SheetAction icon="delete" label={t('soundboard.delete')} danger onPress={() => remove(menu)} />
          </>
        ) : null}
      </Sheet>
      <Sheet visible={!!renaming} onClose={() => setRenaming(null)} title={t('soundboard.rename')}>
        {renaming ? (
          <View style={styles.rename}>
            <Field label={t('soundboard.fileName')} hint={t('soundboard.renamePhoneHelp')} value={renaming.name} autoFocus
              invalid={!!renameProblem(renaming.sound, renaming.name.trim())}
              onChangeText={name => setRenaming({ ...renaming, name })} onSubmitEditing={saveName} />
            <View style={styles.row}>
              <Button label={t('common.cancel')} variant="secondary" onPress={() => setRenaming(null)} style={styles.grow} />
              <Button label={t('common.save')} onPress={saveName} style={styles.grow} />
            </View>
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { gap: spacing.xl, padding: spacing.lg, paddingBottom: spacing.xl * 2 },
  row: { flexDirection: 'row', gap: spacing.sm },
  list: { gap: spacing.sm },
  grow: { flex: 1 },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  volume: { minWidth: 44, textAlign: 'center', fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  notice: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1 },
  noticeText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textPrimary },
  sound: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  soundPressed: { backgroundColor: colors.bgCardHover },
  soundSending: { borderColor: colors.accentPrimary },
  soundText: { flex: 1, gap: 2 },
  soundName: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  empty: { alignItems: 'center', gap: spacing.sm, padding: spacing.xl },
  emptyTitle: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary, textAlign: 'center' },
  rename: { gap: spacing.md, paddingHorizontal: spacing.lg },
});
