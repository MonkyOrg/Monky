import { useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { EMOJI_CATALOG, EMOJI_GROUP_ICONS, searchEmojis, type EmojiGroupId } from '@monky/client-core';
import { useReducedMotion } from '../app/motion';
import { recentEmojis } from '../app/recentEmojis';
import type { PhoneSticker } from '../app/stickers';
import { t, type TranslationKey } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { Sheet } from './Sheet';
import { StickerGrid } from './StickerGrid';
import { Icon, PillChoices, SearchField } from './ui';

type GroupId = EmojiGroupId | 'recent';
type Row =
  | { kind: 'header'; key: string; group: GroupId }
  | { kind: 'emojis'; key: string; emojis: ReadonlyArray<readonly [string, string]> }
  | { kind: 'empty'; key: string; text: string };

const GROUP_LABELS: Record<GroupId, TranslationKey> = {
  recent: 'emojiPicker.group.recent',
  smileys: 'emojiPicker.group.smileys',
  people: 'emojiPicker.group.people',
  nature: 'emojiPicker.group.nature',
  food: 'emojiPicker.group.food',
  travel: 'emojiPicker.group.travel',
  activities: 'emojiPicker.group.activities',
  objects: 'emojiPicker.group.objects',
  symbols: 'emojiPicker.group.symbols',
  flags: 'emojiPicker.group.flags',
};

const CELL = 44;
const HEADER = 32;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += size) rows.push(items.slice(index, index + size));
  return rows;
}

/** The desktop's emoji picker on the phone: recent first, categories, and search in the catalog's own terms. */
export function EmojiPicker({ visible, onClose, onPick, title, stickers }: {
  visible: boolean;
  onClose: () => void;
  onPick: (emoji: string) => void;
  title?: string;
  /** Where the person's stickers can also be sent, a second tab with them. */
  stickers?: { onPick: (sticker: PhoneSticker) => void; disabledReason?: string };
}) {
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  const list = useRef<FlatList<Row>>(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'emojis' | 'stickers'>('emojis');
  const columns = Math.max(6, Math.floor((width - spacing.lg * 2) / CELL));

  const rows = useMemo<Row[]>(() => {
    if (!visible) return [];
    if (query.trim()) {
      const found = searchEmojis(query).map(([char, name]) => [char, name] as const);
      return found.length
        ? chunk(found, columns).map((emojis, index) => ({ kind: 'emojis', key: `search-${index}`, emojis }))
        : [{ kind: 'empty', key: 'none', text: t('emojiPicker.noResults') }];
    }
    const recent = recentEmojis.get().map(char => [char, char] as const);
    const result: Row[] = [{ kind: 'header', key: 'h-recent', group: 'recent' }];
    if (recent.length) result.push(...chunk(recent, columns).map((emojis, index): Row => ({ kind: 'emojis', key: `recent-${index}`, emojis })));
    else result.push({ kind: 'empty', key: 'no-recent', text: t('emojiPicker.noRecent') });
    for (const group of EMOJI_CATALOG) {
      result.push({ kind: 'header', key: `h-${group.id}`, group: group.id });
      result.push(...chunk(group.emojis.map(([char, name]) => [char, name] as const), columns)
        .map((emojis, index): Row => ({ kind: 'emojis', key: `${group.id}-${index}`, emojis })));
    }
    return result;
  }, [visible, query, columns]);

  const offsets = useMemo(() => {
    const result: number[] = [];
    let offset = 0;
    for (const row of rows) {
      result.push(offset);
      offset += row.kind === 'header' ? HEADER : CELL;
    }
    return result;
  }, [rows]);

  const pick = (emoji: string) => {
    recentEmojis.select(emoji);
    onPick(emoji);
  };

  const jump = (group: GroupId) => {
    const index = rows.findIndex(row => row.kind === 'header' && row.group === group);
    if (index >= 0) list.current?.scrollToIndex({ index, animated: !reduced });
  };

  const close = () => {
    setQuery('');
    onClose();
  };

  return (
    <Sheet visible={visible} onClose={close} title={title ?? t('chat.addReaction')} fill>
      {stickers ? (
        <View style={styles.kinds}>
          <PillChoices value={tab} onChange={setTab} label={title ?? t('chat.addReaction')}
            options={[{ value: 'emojis', label: t('emojiPicker.tabEmojis') }, { value: 'stickers', label: t('emojiPicker.tabStickers') }]} />
        </View>
      ) : null}
      {stickers && tab === 'stickers' ? <StickerGrid {...stickers} /> : (
        <>
          <SearchField label={t('emojiPicker.searchEmojis')} value={query} onChangeText={setQuery} style={styles.search} />
          {!query.trim() ? (
            <View style={styles.tabs} accessibilityRole="tablist">
              {(['recent', ...EMOJI_CATALOG.map(group => group.id)] as GroupId[]).map(group => (
                <Pressable key={group} accessibilityRole="tab" accessibilityLabel={t(GROUP_LABELS[group])} onPress={() => jump(group)}
                  style={({ pressed }) => [styles.tab, pressed && styles.cellPressed]}>
                  {group === 'recent' ? <Icon name="schedule" size={18} /> : <Text style={styles.tabEmoji}>{EMOJI_GROUP_ICONS[group]}</Text>}
                </Pressable>
              ))}
            </View>
          ) : null}
          <FlatList
            ref={list}
            data={rows}
            keyExtractor={row => row.key}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.grid}
            initialNumToRender={14}
            getItemLayout={(_, index) => ({ length: rows[index]?.kind === 'header' ? HEADER : CELL, offset: offsets[index] ?? 0, index })}
            renderItem={({ item }) => item.kind === 'header' ? (
              <Text style={styles.header} accessibilityRole="header">{t(GROUP_LABELS[item.group])}</Text>
            ) : item.kind === 'empty' ? (
              <Text style={styles.empty}>{item.text}</Text>
            ) : (
              <View style={styles.row}>
                {item.emojis.map(([char, name]) => (
                  <Pressable key={char} accessibilityRole="button" accessibilityLabel={name} onPress={() => pick(char)}
                    style={({ pressed }) => [styles.cell, pressed && styles.cellPressed]}>
                    <Text style={styles.emoji}>{char}</Text>
                  </Pressable>
                ))}
              </View>
            )}
          />
        </>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  kinds: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  search: { marginHorizontal: spacing.lg },
  tabs: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  tab: { width: 32, height: 32, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  tabEmoji: { fontSize: 18 },
  grid: { paddingHorizontal: spacing.lg, paddingBottom: spacing.lg },
  header: { height: HEADER, textAlignVertical: 'center', paddingTop: spacing.sm, fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'uppercase' },
  empty: { height: CELL, textAlignVertical: 'center', fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted },
  row: { flexDirection: 'row', height: CELL },
  cell: { width: CELL, height: CELL, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  cellPressed: { backgroundColor: colors.bgCardHover },
  emoji: { fontSize: 26 },
});
