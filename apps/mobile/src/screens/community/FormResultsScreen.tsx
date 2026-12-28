import { useEffect, useLayoutEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MessageType, nativeLiveFormResultsSchema } from '@monky/shared';
import {
  answerGroups, answerLabel, answerShares, answeredResponses, resolveImageUrl, resultsCsv, type FormResponse,
} from '@monky/client-core';
import { useCommunity } from '../../app/community';
import { monky } from '../../app/monky';
import { bindSession, useLeave } from '../../app/serverAdmin';
import { reportError } from '../../components/feedback';
import { Avatar, Button, Icon, PillChoices } from '../../components/ui';
import { getLanguage, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { shareTextFile } from '../../platform/remoteFiles';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';

type Tab = 'summary' | 'question' | 'individual';
/** Free-text answers shown at first, and added each time "more" is pressed, as the desktop. */
const TEXT_ANSWERS_BATCH = 20;

function Stepper({ label, index, total, onMove }: { label: string; index: number; total: number; onMove: (index: number) => void }) {
  return (
    <View style={styles.stepper}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('community.previous')} accessibilityState={{ disabled: index <= 0 }}
        disabled={index <= 0} hitSlop={8} onPress={() => onMove(index - 1)} style={index <= 0 && styles.disabled}>
        <Icon name="chevron-left" size={26} />
      </Pressable>
      <Text style={styles.position} accessibilityLiveRegion="polite">{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t('community.next')} accessibilityState={{ disabled: index >= total - 1 }}
        disabled={index >= total - 1} hitSlop={8} onPress={() => onMove(index + 1)} style={index >= total - 1 && styles.disabled}>
        <Icon name="chevron-right" size={26} />
      </Pressable>
    </View>
  );
}

/** A form's responses, for who may manage it: a summary per question, the answers to one question, or one response at a time. */
export function FormResultsScreen({ navigation, route }: ScreenProps<'FormResults'>) {
  const { key, formId } = route.params;
  const session = monky.session(key);
  const snapshot = useCommunity(session);
  const leave = useLeave(navigation);
  const form = snapshot?.nativeForms.find(entry => entry.id === formId);
  const [responses, setResponses] = useState<FormResponse[] | null>(null);
  const [tab, setTab] = useState<Tab>('summary');
  const [question, setQuestion] = useState(0);
  const [response, setResponse] = useState(0);
  const [shownText, setShownText] = useState<Record<string, number>>({});
  const [openGroup, setOpenGroup] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const responseCount = form?.responseCount;

  useLayoutEffect(() => {
    navigation.setOptions({ title: form ? t('liveForm.resultsTitle', { title: form.form.title }) : t('liveForm.kind') });
  });
  useEffect(() => {
    if (!session || (snapshot && !form)) leave();
  }, [session, snapshot, form, leave]);
  // Loaded when opened and again when more answers arrive, every page of them.
  useEffect(() => {
    if (!session || responseCount === undefined) return undefined;
    let alive = true;
    void (async () => {
      try {
        const all: FormResponse[] = [];
        let cursor: string | null = null;
        do {
          const result = nativeLiveFormResultsSchema.parse(await session.client.sendRequest<unknown>(MessageType.NATIVE_FORM_RESULTS,
            { id: formId, ...(cursor ? { cursor } : {}), limit: 50 }));
          all.push(...result.responses);
          cursor = result.nextCursor;
        } while (cursor && alive);
        if (alive) setResponses(all);
      } catch (error) {
        if (alive) reportError(error, t('community.actionFailed'));
      }
    })();
    return () => { alive = false; };
  }, [session, formId, responseCount]);

  if (!session || !form) return null;
  if (!responses) return <View style={styles.screen}><ActivityIndicator style={styles.loading} color={colors.accentPrimary} /></View>;
  if (!responses.length) {
    return (
      <View style={[styles.screen, styles.center]}>
        <Icon name="inbox" size={40} color={colors.textMuted} />
        <Text style={styles.emptyTitle}>{t('liveForm.noResponses')}</Text>
        <Text style={styles.empty}>{t('liveForm.noResponsesHint')}</Text>
      </View>
    );
  }
  const fields = form.form.fields;
  const questionIndex = Math.min(question, fields.length - 1);
  const responseIndex = Math.min(response, responses.length - 1);
  const dates = new Intl.DateTimeFormat(getLanguage(), { dateStyle: 'short', timeStyle: 'short' });
  const responseLabel = (index: number) => responses[index]?.user?.nickname ?? t('liveForm.anonymousResponse', { number: index + 1 });

  const exportCsv = async () => {
    if (exporting) return;
    const binding = bindSession(session);
    setExporting(true);
    try {
      const name = form.form.title.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || 'form';
      // The share sheet is the outcome: Android does not say whether the file was saved or the sheet dismissed.
      await shareTextFile(resultsCsv(form, responses), `${name}.csv`, 'text/csv');
    } catch (error) {
      if (!binding.failure()) reportError(error, t('liveForm.exportCsvFailed'));
    } finally {
      if (!binding.failure()) setExporting(false);
    }
  };

  const aggregate = (index: number, withText: boolean) => {
    const field = fields[index];
    if (!field) return null;
    const answered = answeredResponses(responses, field);
    const stats = answerShares(responses, field);
    if (!stats && !withText) return null;
    const shown = shownText[field.name] ?? TEXT_ANSWERS_BATCH;
    return (
      <View key={field.name} style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>{field.label}</Text>
          <Text style={styles.count}>{t('liveForm.answerCount', { count: answered.length })}</Text>
        </View>
        {stats ? stats.map((item, at) => (
          <View key={`${at}:${item.label}`} style={styles.bar} accessible accessibilityLabel={`${item.label}: ${item.count} (${item.percentage}%)`}>
            <View style={styles.barText}>
              <Text style={styles.answer}>{item.label}</Text>
              <Text style={styles.count}>{`${item.count} (${item.percentage}%)`}</Text>
            </View>
            <View style={styles.track}><View style={[styles.fill, { width: `${item.share}%` }]} /></View>
          </View>
        )) : (
          <>
            {answered.slice(0, shown).map((entry, at) => (
              <View key={at} style={styles.text}>
                <Text style={styles.answer}>{answerLabel(form, field.name, entry.response.values[field.name])}</Text>
                {entry.user ? <Text style={styles.count}>{entry.user.nickname}</Text> : null}
              </View>
            ))}
            {answered.length > shown ? (
              <Button label={t('liveForm.moreTextAnswers', { count: answered.length - shown })} variant="ghost"
                onPress={() => setShownText(current => ({ ...current, [field.name]: shown + TEXT_ANSWERS_BATCH }))} />
            ) : null}
          </>
        )}
      </View>
    );
  };

  const questionField = fields[questionIndex];
  const groups = questionField ? answerGroups(form, responses, questionField) : [];
  const entry = responses[responseIndex];

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.toolbar}>
        <Text style={styles.total}>{t('liveForm.responsesCount', { count: responses.length })}</Text>
        <Button label={t('liveForm.exportCsv')} icon="download" variant="secondary" busy={exporting} onPress={() => void exportCsv()} />
      </View>
      <PillChoices label={t('liveForm.resultsTitle', { title: form.form.title })} value={tab} onChange={setTab} options={[
        { value: 'summary', label: t('liveForm.resultsSummary') },
        { value: 'question', label: t('liveForm.resultsQuestion') },
        { value: 'individual', label: t('liveForm.resultsIndividual') },
      ]} />
      {tab === 'summary' ? fields.map((_, index) => aggregate(index, true)) : null}
      {tab === 'question' && questionField ? (
        <>
          <Stepper label={t('liveForm.questionPosition', { current: questionIndex + 1, total: fields.length })}
            index={questionIndex} total={fields.length} onMove={index => { setQuestion(index); setOpenGroup(null); }} />
          {aggregate(questionIndex, false)}
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={styles.cardTitle}>{answerShares(responses, questionField) ? t('liveForm.answers') : questionField.label}</Text>
              <Text style={styles.count}>{t('liveForm.answerCount', { count: responses.length })}</Text>
            </View>
            {groups.map((group, index) => (
              <View key={`${index}:${group.label}`}>
                <Pressable accessibilityRole="button" accessibilityLabel={`${group.label}, ${group.responseIndices.length}`}
                  accessibilityState={group.responseIndices.length > 1 ? { expanded: openGroup === index } : undefined}
                  onPress={() => {
                    if (group.responseIndices.length > 1) { setOpenGroup(current => current === index ? null : index); return; }
                    setResponse(group.responseIndices[0] ?? 0);
                    setTab('individual');
                  }}
                  style={({ pressed }) => [styles.group, pressed && styles.pressed]}>
                  <Text style={[styles.answer, styles.grow]}>{group.label}</Text>
                  <Text style={styles.groupCount}>{group.responseIndices.length}</Text>
                  <Icon name={group.responseIndices.length > 1 ? (openGroup === index ? 'expand-less' : 'expand-more') : 'arrow-forward'} size={18} />
                </Pressable>
                {openGroup === index ? group.responseIndices.map(at => (
                  <Pressable key={at} accessibilityRole="button" accessibilityLabel={responseLabel(at)}
                    onPress={() => { setResponse(at); setTab('individual'); }}
                    style={({ pressed }) => [styles.groupMember, pressed && styles.pressed]}>
                    <Text style={styles.answer}>{responseLabel(at)}</Text>
                  </Pressable>
                )) : null}
              </View>
            ))}
          </View>
        </>
      ) : null}
      {tab === 'individual' && entry ? (
        <>
          <Stepper label={t('liveForm.responsePosition', { current: responseIndex + 1, total: responses.length })}
            index={responseIndex} total={responses.length} onMove={setResponse} />
          <View style={styles.person}>
            {entry.user ? (
              <Avatar name={entry.user.nickname} uri={resolveImageUrl(entry.user.avatarUrl, session.client.getHttpBaseUrl())} size={40} />
            ) : <Icon name="visibility-off" size={28} color={colors.textMuted} />}
            <View style={styles.grow}>
              <Text style={styles.cardTitle}>{responseLabel(responseIndex)}</Text>
              <Text style={styles.count}>{entry.user && 'updatedAt' in entry.response ? dates.format(entry.response.updatedAt)
                : t('liveForm.anonymousNotice')}</Text>
            </View>
          </View>
          {fields.map(field => (
            <View key={field.name} style={styles.card}>
              <Text style={styles.cardTitle}>{field.label}</Text>
              <Text style={styles.answer}>{answerLabel(form, field.name, entry.response.values[field.name])}</Text>
            </View>
          ))}
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  loading: { marginTop: spacing.xl },
  center: { alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.xl },
  emptyTitle: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary, textAlign: 'center' },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center' },
  content: { padding: spacing.lg, gap: spacing.md },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  total: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  card: {
    gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgCard,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  cardTitle: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  count: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  bar: { gap: 4 },
  barText: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  answer: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textPrimary },
  track: { height: 8, borderRadius: radius.full, backgroundColor: colors.bgInput, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: radius.full, backgroundColor: colors.accentPrimary },
  text: { gap: 2, paddingVertical: spacing.xs, borderBottomWidth: 1, borderBottomColor: colors.borderColor },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  position: { fontFamily: fonts.medium, fontSize: fontSize.md, color: colors.textSecondary },
  disabled: { opacity: 0.4 },
  group: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.xs, borderRadius: radius.sm },
  groupCount: {
    fontFamily: fonts.bold, fontSize: fontSize.sm, color: colors.textPrimary, paddingHorizontal: spacing.sm, borderRadius: radius.full,
    backgroundColor: translucent(colors.accentPrimary, 20),
  },
  groupMember: { minHeight: 40, justifyContent: 'center', paddingLeft: spacing.xl, borderRadius: radius.sm },
  pressed: { backgroundColor: colors.bgCardHover },
  person: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  grow: { flex: 1 },
});
