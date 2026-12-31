import { useState } from 'react';
import { FlatList, Image, Pressable, StyleSheet, Text, useWindowDimensions } from 'react-native';
import { StickerError, addStickers, listStickers, removeSticker, type PhoneSticker } from '../app/stickers';
import { confirmAction } from '../app/serverAdmin';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { reportError } from './feedback';
import { Button, EmptyState, SearchField } from './ui';

const CELL = 88;

/** The stickers kept on this phone: a tap sends one and holding it offers to remove it; without `onPick` (the settings) the tap offers it. */
export function StickerGrid({ onPick, disabledReason }: { onPick?: (sticker: PhoneSticker) => void; disabledReason?: string }) {
  const { width } = useWindowDimensions();
  const [stickers, setStickers] = useState(listStickers);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const columns = Math.max(3, Math.floor((width - spacing.lg * 2) / CELL));
  const wanted = query.trim().toLowerCase();
  const found = wanted ? stickers.filter(sticker => sticker.name.toLowerCase().includes(wanted)) : stickers;

  const add = async () => {
    setAdding(true);
    try {
      await addStickers();
    } catch (error) {
      reportError(error instanceof StickerError ? error : null, t('stickers.addFailed'));
    } finally {
      setStickers(listStickers());
      setAdding(false);
    }
  };

  const remove = async (sticker: PhoneSticker) => {
    if (!await confirmAction({ title: t('stickers.remove'), message: t('stickers.removeConfirm', { name: sticker.name }), confirm: t('common.remove'), destructive: true })) return;
    removeSticker(sticker);
    setStickers(listStickers());
  };

  return (
    <>
      <SearchField label={t('emojiPicker.searchStickers')} value={query} onChangeText={setQuery} style={styles.search} />
      <FlatList
        key={columns}
        data={found}
        numColumns={columns}
        keyExtractor={sticker => sticker.name}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.grid}
        ListHeaderComponent={disabledReason || found.length ? <Text style={styles.hint}>{disabledReason ?? t(onPick ? 'stickers.hint' : 'stickers.manageHint')}</Text> : undefined}
        ListEmptyComponent={wanted
          ? <EmptyState icon="search-off" text={t('emojiPicker.noResults')} />
          : <EmptyState icon="sticky-note-2" title={t('stickers.emptyTitle')} text={t('stickers.emptyText')} />}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" accessibilityLabel={item.name} accessibilityState={{ disabled: !!disabledReason }}
            accessibilityActions={[{ name: 'longpress', label: t('stickers.remove') }]} onAccessibilityAction={() => void remove(item)}
            onPress={() => disabledReason ? reportError(null, disabledReason) : onPick ? onPick(item) : void remove(item)} onLongPress={() => void remove(item)}
            style={({ pressed }) => [styles.cell, pressed && styles.pressed]}>
            <Image source={{ uri: item.uri }} style={[styles.image, !!disabledReason && styles.disabled]} resizeMode="contain" />
          </Pressable>
        )}
      />
      <Button label={t('media.addStickers')} icon="add-photo-alternate" variant="secondary" busy={adding} onPress={() => void add()} style={styles.add} />
    </>
  );
}

const styles = StyleSheet.create({
  search: { marginHorizontal: spacing.lg },
  grid: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary, paddingHorizontal: spacing.xs, paddingBottom: spacing.sm },
  cell: { width: CELL, height: CELL, padding: spacing.xs, borderRadius: radius.md },
  pressed: { backgroundColor: colors.bgCardHover },
  image: { width: '100%', height: '100%' },
  disabled: { opacity: 0.4 },
  add: { marginHorizontal: spacing.lg, marginBottom: spacing.lg },
});
