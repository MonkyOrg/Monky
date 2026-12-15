import { useLayoutEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  MessageType, Permission, getMessageText, messageSearchSchema,
  type ChatMessage, type MessageSearchPayload, type MessageSearchResultPayload,
} from '@monky/shared';
import { resolveImageUrl, serverMentionMatcher } from '@monky/client-core';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { formatDateTime } from '../components/chat/ChannelMessage';
import { reportError } from '../components/feedback';
import { Markdown } from '../components/Markdown';
import { Sheet } from '../components/Sheet';
import { Avatar, Button, Icon, PillChoices } from '../components/ui';
import { getLanguage, i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';

type ContentKind = 'image' | 'video' | 'audio' | 'file' | 'link';
type Picker = 'authorIds' | 'channelIds' | 'mentionsUserIds' | null;
const CONTENT: readonly ContentKind[] = ['image', 'video', 'audio', 'file', 'link'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A UTC calendar date as typed (YYYY-MM-DD) to the start of that day, or undefined when it is not one. */
function utcDay(value: string): number | undefined {
  if (!DATE.test(value)) return undefined;
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** The desktop's server-wide message search: words, who, where, what it contains, when, and in which order. */
export function SearchScreen({ navigation, route }: ScreenProps<'Search'>) {
  const { key } = route.params;
  const session = monky.session(key);
  useBus(session?.bus, ['server.updated', 'server.roles_updated']);
  useBus(i18nEvents, ['language.changed']);
  const [query, setQuery] = useState('');
  const [authorIds, setAuthorIds] = useState<string[]>([]);
  const [channelIds, setChannelIds] = useState<string[]>(route.params.channelId ? [route.params.channelId] : []);
  const [mentionsUserIds, setMentions] = useState<string[]>([]);
  const [contains, setContains] = useState<ContentKind[]>([]);
  const [authorType, setAuthorType] = useState<'any' | 'human' | 'bot'>('any');
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');
  const [dateMode, setDateMode] = useState<'any' | 'on' | 'before' | 'after' | 'range'>('any');
  const [date, setDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [picker, setPicker] = useState<Picker>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [results, setResults] = useState<ChatMessage[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);

  useLayoutEffect(() => { navigation.setOptions({ title: t('messageSearch.title') }); });
  if (!session) return null;
  const { server } = session.stores;
  const baseUrl = session.client.getHttpBaseUrl();
  const channels = (server.serverDetails?.channels ?? []).filter(channel =>
    (channel.type === 'TEXT' || channel.type === 'VOICE') && server.hasPermission(Permission.READ_MESSAGES, channel.id));
  const members = [...server.knownMembers.values()].sort((a, b) => a.nickname.localeCompare(b.nickname));
  const mentions = serverMentionMatcher(server);

  const payload = (next?: string): MessageSearchPayload | null => {
    const first = dateMode === 'any' ? undefined : utcDay(date);
    const last = dateMode === 'range' ? utcDay(endDate) : first;
    if (dateMode !== 'any' && (first === undefined || last === undefined || last < first)) {
      reportError(null, t('messageSearch.invalidDate'));
      return null;
    }
    // The same day boundaries as the desktop: "after" a day starts when it ends, a range includes both ends.
    const dates = first === undefined || last === undefined ? {}
      : dateMode === 'on' ? { on: date }
        : dateMode === 'before' ? { before: first }
          : dateMode === 'after' ? { after: first + 86_400_000 - 1 }
            : { after: Math.max(0, first - 1), before: last + 86_400_000 };
    return {
      query, authorIds, channelIds, mentionsUserIds, contains, sort,
      ...(authorType !== 'any' ? { authorType } : {}),
      ...dates,
      ...(next ? { cursor: next } : {}),
    };
  };

  const search = async (more = false) => {
    const request = payload(more ? cursor : undefined);
    if (!request || busy) return;
    const parsed = messageSearchSchema.safeParse(request);
    if (!parsed.success) {
      reportError(null, t('messageSearch.invalidDate'));
      return;
    }
    setBusy(true);
    try {
      const result = await session.client.sendRequest<MessageSearchResultPayload>(MessageType.CHAT_SEARCH, request);
      setResults(current => more ? [...current, ...result.messages] : result.messages);
      setTotal(result.total);
      setCursor(result.nextCursor);
    } catch (error) {
      reportError(error, t('messageSearch.error'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = <T extends string>(list: T[], value: T, set: (next: T[]) => void) =>
    set(list.includes(value) ? list.filter(entry => entry !== value) : [...list, value]);

  const pickerItems = picker === 'channelIds'
    ? channels.map(channel => ({ id: channel.id, label: channel.name, icon: channel.type === 'VOICE' ? 'volume-up' as const : 'tag' as const }))
    : members.map(member => ({ id: member.id, label: member.nickname, avatar: member.avatarUrl }));
  const pickerValue = picker === 'authorIds' ? authorIds : picker === 'channelIds' ? channelIds : mentionsUserIds;
  const setPickerValue = picker === 'authorIds' ? setAuthorIds : picker === 'channelIds' ? setChannelIds : setMentions;
  const names = (ids: string[], from: 'members' | 'channels') => ids.map(id => from === 'channels'
    ? server.getChannel(id)?.name ?? id : server.knownMembers.get(id)?.nickname ?? id).join(', ');

  const chip = (label: string, value: string, onPress: () => void, active: boolean) => (
    <Pressable key={label} accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} onPress={onPress}
      style={({ pressed }) => [styles.chip, active && styles.chipActive, pressed && styles.pressed]}>
      <Text style={styles.chipLabel}>{label}</Text>
      <Text style={styles.chipValue} numberOfLines={1}>{value}</Text>
    </Pressable>
  );

  return (
    <View style={styles.screen}>
      <FlatList
        data={results}
        keyExtractor={message => message.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        ListHeaderComponent={(
          <View style={styles.form}>
            <View style={styles.search}>
              <Icon name="search" size={20} color={colors.textMuted} />
              <TextInput style={styles.searchInput} value={query} onChangeText={setQuery} placeholder={t('messageSearch.placeholder')}
                placeholderTextColor={colors.textMuted} selectionColor={colors.accentPrimary} returnKeyType="search"
                onSubmitEditing={() => void search()} accessibilityLabel={t('messageSearch.query')} />
            </View>
            <Text style={styles.hint}>{t('messageSearch.hint')}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {chip(t('messageSearch.from'), authorIds.length ? names(authorIds, 'members') : t('messageSearch.any'), () => setPicker('authorIds'), authorIds.length > 0)}
              {chip(t('messageSearch.in'), channelIds.length ? names(channelIds, 'channels') : t('messageSearch.any'), () => setPicker('channelIds'), channelIds.length > 0)}
              {chip(t('messageSearch.mentions'), mentionsUserIds.length ? names(mentionsUserIds, 'members') : t('messageSearch.any'), () => setPicker('mentionsUserIds'), mentionsUserIds.length > 0)}
            </ScrollView>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: advanced }} accessibilityLabel={t('messageSearch.advanced')}
              onPress={() => setAdvanced(open => !open)} style={({ pressed }) => [styles.advanced, pressed && styles.pressed]}>
              <Icon name="tune" size={20} color={colors.accentPrimary} />
              <Text style={styles.advancedText}>{t('messageSearch.advanced')}</Text>
              <Icon name={advanced ? 'expand-less' : 'expand-more'} size={22} />
            </Pressable>
            {advanced ? (<>
            <Text style={styles.label}>{t('messageSearch.contains')}</Text>
            <View style={styles.toggles}>
              {CONTENT.map(kind => {
                const on = contains.includes(kind);
                return (
                  <Pressable key={kind} accessibilityRole="switch" accessibilityState={{ checked: on }} accessibilityLabel={t(`messageSearch.${kind}`)}
                    onPress={() => toggle(contains, kind, setContains)} style={[styles.toggle, on && styles.chipActive]}>
                    <Text style={styles.chipValue}>{t(`messageSearch.${kind}`)}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.label}>{t('messageSearch.authorType')}</Text>
            <PillChoices label={t('messageSearch.authorType')} value={authorType} onChange={setAuthorType} options={[
              { value: 'any', label: t('messageSearch.any') }, { value: 'human', label: t('messageSearch.human') }, { value: 'bot', label: t('messageSearch.bot') },
            ]} />
            <Text style={styles.label}>{t('messageSearch.date')}</Text>
            <PillChoices label={t('messageSearch.date')} value={dateMode} onChange={setDateMode} options={[
              { value: 'any', label: t('messageSearch.any') }, { value: 'on', label: t('messageSearch.on') },
              { value: 'before', label: t('messageSearch.before') }, { value: 'after', label: t('messageSearch.after') },
              { value: 'range', label: t('messageSearch.range') },
            ]} />
            {dateMode !== 'any' ? (
              <TextInput style={styles.dateInput} value={date} onChangeText={setDate} placeholder="2026-12-31" maxLength={10}
                placeholderTextColor={colors.textMuted} keyboardType="numbers-and-punctuation" accessibilityLabel={t('messageSearch.start')} />
            ) : null}
            {dateMode === 'range' ? (
              <TextInput style={styles.dateInput} value={endDate} onChangeText={setEndDate} placeholder="2026-12-31" maxLength={10}
                placeholderTextColor={colors.textMuted} keyboardType="numbers-and-punctuation" accessibilityLabel={t('messageSearch.end')} />
            ) : null}
            <Text style={styles.label}>{t('messageSearch.order')}</Text>
            <PillChoices label={t('messageSearch.order')} value={sort} onChange={setSort} options={[
              { value: 'newest', label: t('messageSearch.newest') }, { value: 'oldest', label: t('messageSearch.oldest') },
            ]} />
            </>) : null}
            <View style={styles.buttons}>
              <Button label={t('messageSearch.search')} icon="search" busy={busy && !results.length} onPress={() => void search()} style={styles.flex} />
              <Button label={t('messageSearch.reset')} variant="secondary" style={styles.flex} onPress={() => {
                setQuery(''); setAuthorIds([]); setChannelIds([]); setMentions([]); setContains([]); setAuthorType('any');
                setSort('newest'); setDateMode('any'); setDate(''); setEndDate(''); setResults([]); setTotal(null); setCursor(undefined);
              }} />
            </View>
            {total !== null ? (
              <Text style={styles.total} accessibilityLiveRegion="polite">
                {total === 1 ? t('messageSearch.resultOne') : t('messageSearch.resultMany', { count: total })}
              </Text>
            ) : <Text style={styles.hint}>{t('messageSearch.ready')}</Text>}
          </View>
        )}
        ListEmptyComponent={total === 0 ? <Text style={styles.empty}>{t('messageSearch.empty')}</Text> : undefined}
        renderItem={({ item }) => {
          const channel = server.getChannel(item.channelId);
          const author = server.knownMembers.get(item.userId);
          return (
            <Pressable accessibilityRole="button" accessibilityLabel={`${t('messageSearch.jump')}: ${author?.nickname ?? item.userNickname}`}
              onPress={() => navigation.navigate('Chat', { key, channelId: item.channelId, messageId: item.id })}
              style={({ pressed }) => [styles.result, pressed && styles.pressed]}>
              <Avatar name={author?.nickname ?? item.userNickname} uri={resolveImageUrl(author?.avatarUrl ?? item.userAvatarUrl, baseUrl)} size={32} />
              <View style={styles.resultBody}>
                <Text style={styles.resultHead} numberOfLines={1}>
                  {author?.nickname ?? item.userNickname}<Text style={styles.resultMeta}>  #{channel?.name ?? '?'} · {formatDateTime(item.createdAt)}</Text>
                </Text>
                <Markdown text={getMessageText(item, getLanguage()) || (item.attachments?.length ? t('messageSearch.attachments') : '')}
                  interactive={false} mentions={mentions} currentNickname={server.currentUser?.nickname} />
              </View>
            </Pressable>
          );
        }}
        ListFooterComponent={cursor && results.length < (total ?? 0) ? (
          <View style={styles.more}>
            {busy ? <ActivityIndicator color={colors.accentPrimary} /> : (
              <Button label={t('messageSearch.next')} variant="secondary" onPress={() => void search(true)} />
            )}
          </View>
        ) : undefined}
      />
      <Sheet visible={picker !== null} onClose={() => { setPicker(null); setPickerQuery(''); }} fill
        title={picker === 'channelIds' ? t('messageSearch.chooseChannels') : t('messageSearch.chooseUsers')}>
        <View style={[styles.search, styles.pickerSearch]}>
          <Icon name="search" size={18} color={colors.textMuted} />
          <TextInput style={styles.searchInput} value={pickerQuery} onChangeText={setPickerQuery} placeholder={t('messageSearch.filterOptions')}
            placeholderTextColor={colors.textMuted} accessibilityLabel={t('messageSearch.filterOptions')} />
        </View>
        <FlatList
          data={pickerItems.filter(item => item.label.toLowerCase().includes(pickerQuery.trim().toLowerCase())).slice(0, 200)}
          keyExtractor={item => item.id}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={<Text style={styles.empty}>{t('messageSearch.noOptions')}</Text>}
          renderItem={({ item }) => {
            const on = pickerValue.includes(item.id);
            return (
              <Pressable accessibilityRole="switch" accessibilityState={{ checked: on }} accessibilityLabel={item.label}
                onPress={() => toggle(pickerValue, item.id, setPickerValue)} style={({ pressed }) => [styles.pickerRow, pressed && styles.pressed]}>
                {'icon' in item ? <Icon name={item.icon} size={20} /> : <Avatar name={item.label} uri={resolveImageUrl(item.avatar, baseUrl)} size={28} />}
                <Text style={styles.pickerLabel} numberOfLines={1}>{item.label}</Text>
                <Icon name={on ? 'check-circle' : 'radio-button-unchecked'} size={22} color={on ? colors.accentPrimary : colors.textMuted} />
              </Pressable>
            );
          }}
        />
        <View style={styles.pickerFooter}>
          <Button label={t('messageSearch.apply')} onPress={() => { setPicker(null); setPickerQuery(''); }} />
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { paddingBottom: spacing.xl },
  form: { gap: spacing.sm, padding: spacing.lg },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgInput,
  },
  pickerSearch: { marginHorizontal: spacing.lg, marginBottom: spacing.sm },
  searchInput: { flex: 1, minHeight: 44, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'uppercase', marginTop: spacing.xs },
  chips: { gap: spacing.sm },
  chip: {
    maxWidth: 220, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.md,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  chipActive: { borderColor: colors.accentPrimary, backgroundColor: translucent(colors.accentPrimary, 15) },
  chipLabel: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textSecondary },
  chipValue: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textPrimary },
  toggles: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  toggle: {
    paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radius.full,
    borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  dateInput: {
    minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgInput, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg,
  },
  buttons: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  flex: { flex: 1 },
  advanced: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.xs, borderRadius: radius.md },
  advancedText: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  total: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textSecondary },
  empty: { margin: spacing.lg, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textMuted, textAlign: 'center' },
  result: { flexDirection: 'row', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  resultBody: { flex: 1, gap: 2 },
  resultHead: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  resultMeta: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  pressed: { backgroundColor: colors.bgCardHover },
  more: { padding: spacing.lg },
  pickerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 48, paddingHorizontal: spacing.lg },
  pickerLabel: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
  pickerFooter: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
});
