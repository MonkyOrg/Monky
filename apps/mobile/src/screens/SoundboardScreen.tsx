import { useLayoutEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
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
import { SettingsHint } from '../components/SettingsPage';
import { Slider } from '../components/Slider';
import { SoundboardLimiterPanel } from '../components/SoundboardLimiterPanel';
import { Button, Card, EmptyState, Field, Group, GroupRow, Icon, IconButton, PillChoices, SearchField, Section, Toggle, groupedRow } from '../components/ui';
import { getLanguage, i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { confirmDialog } from '../components/Dialog';

function Notice({ tone, icon, text }: { tone: 'danger' | 'warning'; icon: 'block' | 'info'; text: string }) {
  const color = tone === 'danger' ? colors.danger : colors.warning;
  return (
    <View style={[styles.notice, { borderColor: color, backgroundColor: translucent(color, 12) }]} accessibilityRole="text">
      <Icon name={icon} size={18} color={tone === 'danger' ? colors.dangerText : colors.warning} />
      <Text style={styles.noticeText}>{text}</Text>
    </View>
  );
}

/** How loud everyone's sounds play here: name and percentage over the slider, as on the web version. */
const SoundboardVolume = groupedRow(function SoundboardVolume({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <GroupRow style={styles.volume}>
      <View style={styles.volumeHeader}>
        <Text style={styles.volumeLabel}>{t('settings.soundboardVolume')}</Text>
        <Text style={styles.volumeValue}>{value}%</Text>
      </View>
      <View style={styles.volumeSlider}>
        <Slider value={value} max={100} step={5} label={t('settings.soundboardVolume')} text={`${value}%`}
          onChange={onChange} />
      </View>
      <Text style={styles.hint}>{t('settings.soundboardVolumeDesc')}</Text>
    </GroupRow>
  );
});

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
  const remove = async (sound: PhoneSound) => {
    setMenu(null);
    if (!await confirmDialog({ title: t('soundboard.delete'), message: t('soundboard.deletePhoneConfirm', { name: sound.name }), confirm: t('soundboard.delete'), destructive: true })) return;
    try {
      deleteSound(sound);
    } catch {
      reportError(null, t('soundboard.fileError.io_failed'));
    }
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
        <Section title={t('settings.soundboardSection')} description={t('soundboard.formatsBadge')}>
          <Button label={t('media.addSounds')} icon="upload-file" variant="secondary" busy={adding} onPress={() => { void add(); }} />
          <SettingsHint>
            {t('soundboard.phoneStorage')} · {t(sounds.length === 1 ? 'soundboard.soundCount.one' : 'soundboard.soundCount.other', { count: sounds.length })}
          </SettingsHint>
        </Section>

        <Section title={t('soundboard.quickSettings')}>
          <SoundboardVolume value={prefs.soundboardVolume} onChange={soundboardVolume => updatePreferences({ soundboardVolume })} />
          <Card title={t('settings.soundboardMute')} description={t('settings.soundboardMuteDesc')}>
            <Toggle value={prefs.soundboardMuted} label={t('settings.soundboardMute')} onChange={soundboardMuted => updatePreferences({ soundboardMuted })} />
          </Card>
          <SoundboardLimiterPanel enabled={prefs.soundboardLimiterEnabled} limit={prefs.soundboardLoudnessLimit} />
        </Section>

        {restriction ? <Notice tone="danger" icon="block" text={t(restriction)} /> : null}
        {!call ? <Notice tone="warning" icon="info" text={t('soundboard.localPreviewOnly')} /> : null}

        <Section title={t('soundboard.nowPlaying')}>
          {playing.length ? playing.map(clip => (
            <Card key={clip.userId} title={clip.soundName} description={clip.userName}>
              <IconButton icon="stop" label={`${t('soundboard.stopPlayback')}: ${clip.soundName}`} onPress={() => stopPlayback(clip.userId)}
                active={isOwnPlayback(clip.userId)} />
            </Card>
          )) : <SettingsHint>{t('soundboard.nothingPlaying')}</SettingsHint>}
        </Section>

        {recent ? (
          <Card title={t('recentSounds.title')} description={t('soundboard.recentHint')} onPress={() => navigation.navigate('RecentSounds', { key: recent })}>
            <Icon name="chevron-right" color={colors.textMuted} />
          </Card>
        ) : null}

        <View style={styles.list}>
          <SettingsHint>{t('soundboard.footerHintTouch')}</SettingsHint>
          <SearchField label={t('soundboard.searchPlaceholder')} value={query} onChangeText={setQuery} />
          <PillChoices label={t('favorites.filterLabel')} value={favoritesOnly ? 'favorites' : 'all'}
            onChange={value => setFavoritesOnly(value === 'favorites')}
            options={[{ value: 'all', label: t('favorites.all') }, { value: 'favorites', label: t('favorites.only') }]} />
          {shown.length ? <Group>{shown.map(sound => {
            const sendingNow = isSending(sound);
            const favorite = isFavorite(sound);
            return (
              <GroupRow key={sound.fileName} style={styles.soundRow}>
                <Pressable accessibilityRole="button"
                  accessibilityLabel={sendingNow ? `${sound.name}, ${t('soundboard.sending')}` : sound.name}
                  accessibilityHint={t('soundboard.footerHintTouch')} accessibilityState={{ busy: sendingNow }}
                  onPress={() => play(sound)} onLongPress={() => setMenu(sound)}
                  style={({ pressed }) => [styles.sound, pressed && styles.soundPressed, sendingNow && styles.soundSending]}>
                  <Icon name={sendingNow ? 'hourglass-top' : 'play-circle'} size={24} color={colors.accentPrimary} />
                  <View style={styles.soundText}>
                    <Text style={styles.soundName} numberOfLines={2}>{sound.name}</Text>
                    <Text style={styles.hint}>{sendingNow ? t('soundboard.sending') : `${sound.ext.slice(1).toUpperCase()} · ${Math.max(1, Math.round(sound.sizeBytes / 1024))} KB`}</Text>
                  </View>
                  <IconButton icon={favorite ? 'star' : 'star-border'} active={favorite}
                    label={favorite ? t('favorites.remove', { name: sound.name }) : t('favorites.add', { name: sound.name })}
                    onPress={() => toggleFavorite(sound)} />
                  <IconButton icon="more-vert" label={t('soundboard.moreActions', { name: sound.name })} onPress={() => setMenu(sound)} />
                </Pressable>
              </GroupRow>
            );
          })}</Group> : null}
          {!sounds.length ? <EmptyState icon="library-music" title={t('soundboard.emptyTitle')} text={t('soundboard.emptyDesc')} />
            : !shown.length ? (
              <EmptyState icon="search-off"
                title={favoritesOnly && !query.trim() ? t('favorites.emptySoundsTitle') : t('soundboard.noSearchResultsTitle')}
                text={favoritesOnly && !query.trim() ? t('favorites.emptySoundsDescription') : t('soundboard.noSearchResultsDesc', { query: query.trim() })} />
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
  content: { gap: spacing.xl, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xl * 2 },
  row: { flexDirection: 'row', gap: spacing.sm },
  list: { gap: spacing.sm },
  grow: { flex: 1 },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, lineHeight: 17, color: colors.textSecondary },
  notice: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1 },
  noticeText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textPrimary },
  volume: { gap: 0 },
  volumeHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  volumeLabel: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  volumeValue: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textSecondary },
  volumeSlider: { flexDirection: 'row', paddingHorizontal: spacing.sm },
  soundRow: { gap: 0, paddingHorizontal: 0, paddingVertical: 0 },
  sound: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm, paddingLeft: spacing.row, paddingRight: spacing.sm },
  soundPressed: { backgroundColor: colors.bgCardHover },
  soundSending: { backgroundColor: translucent(colors.accentPrimary, 12) },
  soundText: { flex: 1, gap: 2 },
  soundName: { fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  rename: { gap: spacing.md, paddingHorizontal: spacing.lg },
});
