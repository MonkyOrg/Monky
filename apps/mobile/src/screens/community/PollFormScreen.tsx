import { useEffect, useLayoutEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  LIMITS, MessageType, PUBLIC_AUDIENCE, Permission, ProtocolErrorCode, nativePollCreateSchema,
  nativePollEditSchema, nativePollSchema, planNativePollEdit,
  type NativePoll, type NativePollCreate, type NativePollEdit, type ResourceAudience,
} from '@monky/shared';
import {
  durationMinutes, fetchNativePoll, longestDuration, nativePollEditLosses, nativePollEditWarning, randomId,
  remainingDuration, resolveImageUrl, type DurationUnit,
} from '@monky/client-core';
import { stageCommunityImage } from '../../app/communityImages';
import { monky, type MobileSession } from '../../app/monky';
import { useLeave } from '../../app/serverAdmin';
import { AudiencePicker, editableAudience, isAudienceValid } from '../../components/chat/AudiencePicker';
import { PollCard } from '../../components/chat/PollCard';
import { DurationFields } from '../../components/community/DurationFields';
import { confirmDialog } from '../../components/Dialog';
import { EmojiPicker } from '../../components/EmojiPicker';
import { reportError } from '../../components/feedback';
import { Button, Card, Field, FieldLabel, Icon, Toggle } from '../../components/ui';
import { Wizard } from '../../components/Wizard';
import { getLanguage, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

type PollOption = NativePollCreate['options'][number] & { id?: string };
/** A kept image is its URL, a new upload its staged reference; the preview is what the form shows. */
interface PollImage { source: string; preview: string }

/** Creates a native poll in a channel, or changes an open one, in the steps of the desktop's wizard and with every option it has. */
export function PollFormScreen({ navigation, route }: ScreenProps<'PollForm'>) {
  const { key, edit, liveAction = false } = route.params;
  const session = monky.session(key);
  const leave = useLeave(navigation);
  useLayoutEffect(() => { navigation.setOptions({ title: t(edit ? 'poll.editTitle' : 'poll.create') }); });
  useEffect(() => { if (!session) leave(); }, [session, leave]);
  return session ? <PollForm session={session} channelId={route.params.channelId} edit={edit} liveAction={liveAction} leave={leave} /> : null;
}

function PollForm({ session, channelId, edit: initialEdit, liveAction: lockLiveAction, leave }: {
  session: MobileSession;
  channelId: string;
  /** The open poll being changed. */
  edit?: NativePoll;
  /** Created from the live actions, the poll is always one. */
  liveAction: boolean;
  leave: () => void;
}) {
  const { client, stores: { server } } = session;
  const features = server.serverDetails?.protocol?.features ?? [];
  const supportsVoters = features.includes('poll-voters');
  const canLive = server.hasPermission(Permission.EMIT_LIVE_ACTIONS, channelId);
  const [messageId] = useState(randomId);
  const [initialDuration] = useState(() => initialEdit
    ? remainingDuration(initialEdit.closesAt) : { duration: '24', unit: 'hours' as DurationUnit });
  const [edit, setEdit] = useState(initialEdit);
  const [question, setQuestion] = useState(initialEdit?.question ?? '');
  const [options, setOptions] = useState<PollOption[]>(() => initialEdit
    ? initialEdit.options.map(({ id, label, emoji }) => ({ id, label, emoji })) : [{ label: '', emoji: null }, { label: '', emoji: null }]);
  const [allowMultiple, setAllowMultiple] = useState(initialEdit?.allowMultiple ?? false);
  const [anonymousVotes, setAnonymousVotes] = useState(initialEdit?.anonymousVotes ?? false);
  const [images, setImages] = useState<PollImage[]>(() => (initialEdit?.imageUrls ?? [])
    .map(url => ({ source: url, preview: resolveImageUrl(url, client.getHttpBaseUrl()) ?? '' })));
  const [duration, setDuration] = useState(initialDuration.duration);
  const [unit, setUnit] = useState<DurationUnit>(initialDuration.unit);
  const [durationTouched, setDurationTouched] = useState(false);
  const [maxVoters, setMaxVoters] = useState(initialEdit?.maxVoters ? String(initialEdit.maxVoters) : '');
  const [liveAction, setLiveAction] = useState(initialEdit?.liveAction ?? lockLiveAction);
  const [audience, setAudience] = useState<ResourceAudience>(() => initialEdit ? editableAudience(initialEdit.audience) : PUBLIC_AUDIENCE);
  const [emojiFor, setEmojiFor] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState(false);

  const liveActionHint = !canLive ? t('poll.liveActionPermission')
    : server.communityEventsEnabled === false ? t('poll.liveActionsDisabled')
      : server.communityEventsEnabled === null ? t('poll.liveActionsLoading') : t('poll.showLiveActionHint');
  // An edit may always switch off a live action it already has; switching one on needs the permission.
  const canEnableLiveAction = (canLive && server.communityEventsEnabled === true) || edit?.liveAction === true;
  const minutes = () => durationMinutes(duration, unit);
  const draft = { question, allowMultiple, anonymousVotes, options, maxVoters };

  const createPayload = (): NativePollCreate => ({
    channelId,
    clientMessageId: messageId,
    question: question.trim(),
    options: options.map(option => ({ label: option.label.trim(), emoji: option.emoji })),
    allowMultiple,
    ...(supportsVoters ? { anonymousVotes } : {}),
    imageAssetRefs: images.map(image => image.source),
    ...(duration.trim() ? { durationMinutes: minutes() } : {}),
    ...(maxVoters.trim() ? { maxVoters: Number(maxVoters) } : {}),
    liveAction,
    audience,
  });
  const editPayload = (poll: NativePoll): NativePollEdit => ({
    id: poll.id,
    expectedRevision: poll.revision,
    question: question.trim(),
    options: options.map(option => ({ ...(option.id ? { id: option.id } : {}), label: option.label.trim(), emoji: option.emoji })),
    allowMultiple,
    anonymousVotes,
    images: images.map(image => image.source),
    // Untouched, the original deadline stays exactly as it was.
    ...(durationTouched ? { durationMinutes: duration.trim() ? minutes() : null } : {}),
    maxVoters: maxVoters.trim() ? Number(maxVoters) : null,
    liveAction,
    audience,
  });
  const hasDeadlineOrLimit = maxVoters.trim() !== '' || (edit && !durationTouched ? edit.closesAt !== null : duration.trim() !== '');

  const warning = (key: string) => {
    const text = edit ? nativePollEditWarning(edit, draft, key) : null;
    return text ? (
      <View style={styles.warning} accessibilityRole="alert">
        <Icon name="warning" size={16} color={colors.warning} />
        <Text style={styles.warningText}>{text}</Text>
      </View>
    ) : null;
  };

  const addImages = async () => {
    setUploading(true);
    try {
      const staged = await stageCommunityImage(session, channelId);
      if (staged) setImages(current => [...current, { source: staged.ref, preview: staged.preview }]);
    } catch (error) {
      reportError(error, t('poll.imageUploadFailed'));
    } finally {
      setUploading(false);
    }
  };

  const confirmLosses = async (losses: string[]) => !losses.length || confirmDialog({
    title: t('poll.editConfirmTitle'), message: losses.join('\n'), confirm: t('poll.saveChanges'), destructive: true, icon: 'warning',
  });

  const submit = async () => {
    if (pending || uploading) return;
    if (!isAudienceValid(audience)) {
      reportError(null, t('poll.invalid'));
      return;
    }
    if (edit) {
      const parsed = nativePollEditSchema.safeParse(editPayload(edit));
      if (!parsed.success || !hasDeadlineOrLimit) {
        reportError(null, t('poll.invalid'));
        return;
      }
      if (!await confirmLosses(nativePollEditLosses(edit, draft))) return;
      setPending(true);
      try {
        const saved = nativePollSchema.parse(await client.sendRequest(MessageType.POLL_EDIT, parsed.data, undefined, 30_000));
        session.stores.chat.updatePoll(saved);
        leave();
      } catch (error) {
        // Votes arrived or the poll changed since it was reviewed: show the current effects before saving again.
        const conflict = error instanceof Error && 'code' in error && error.code === ProtocolErrorCode.COMMUNITY_CONFLICT;
        const fresh = conflict ? await fetchNativePoll(client, edit.id).catch(() => undefined) : undefined;
        if (fresh) {
          setEdit(fresh);
          setOptions(current => current.map(option => option.id && !fresh.options.some(entry => entry.id === option.id)
            ? { label: option.label, emoji: option.emoji } : option));
        }
        reportError(fresh ? null : error, fresh ? t('poll.editChanged') : t('chat.actionFailed'));
      } finally {
        setPending(false);
      }
      return;
    }
    const parsed = nativePollCreateSchema.safeParse(createPayload());
    if (!parsed.success) {
      reportError(null, t('poll.invalid'));
      return;
    }
    setPending(true);
    try {
      await client.sendRequest(MessageType.POLL_CREATE, parsed.data, messageId, 30_000);
      leave();
    } catch (error) {
      reportError(error, t('chat.actionFailed'));
    } finally {
      setPending(false);
    }
  };

  const setOption = (index: number, change: Partial<PollOption>) =>
    setOptions(current => current.map((option, at) => at === index ? { ...option, ...change } : option));

  const labels = options.map(option => option.label.trim());
  const contentReady = question.trim().length > 0 && labels.every(label => label.length > 0)
    && new Set(labels.map(label => label.toLocaleLowerCase())).size === labels.length;
  const audienceReady = isAudienceValid(audience);
  const complete = audienceReady && (edit
    ? hasDeadlineOrLimit && nativePollEditSchema.safeParse(editPayload(edit)).success
    : nativePollCreateSchema.safeParse(createPayload()).success);

  /** The poll as it will be; answers whose votes survive an edit keep their counts. */
  const previewPoll = (): NativePoll => {
    const plan = edit ? planNativePollEdit(edit, draft) : null;
    const surviving = (id: string | undefined) => edit && plan && id && plan.resetAll === null && !plan.relabeledOptionIds.includes(id)
      ? edit.options.find(option => option.id === id) : undefined;
    return {
      id: edit?.id ?? 'preview', messageId: edit?.messageId ?? messageId, channelId, creatorUserId: edit?.creatorUserId ?? 'preview',
      question: question.trim(), allowMultiple, imageUrls: images.map(image => image.preview),
      options: options.map((option, index) => {
        const previous = surviving(option.id);
        return {
          id: option.id ?? `preview-${index}`, label: option.label, emoji: option.emoji, votes: previous?.votes ?? 0,
          ...(supportsVoters && !anonymousVotes ? { voters: previous?.voters ?? [] } : {}),
        };
      }),
      totalVotes: edit && plan?.resetAll === null ? edit.totalVotes : 0,
      myVoteOptionIds: [],
      ...(supportsVoters ? { anonymousVotes } : {}),
      allowChange: true,
      closesAt: edit && !durationTouched ? edit.closesAt : duration.trim() ? Date.now() + minutes() * 60_000 : null,
      maxVoters: maxVoters.trim() ? Number(maxVoters) : null,
      closedAt: null, liveAction, createdAt: edit?.createdAt ?? Date.now(), revision: edit?.revision ?? 0, audience,
    };
  };
  const summary = () => {
    if (!edit) return null;
    const losses = nativePollEditLosses(edit, draft);
    return (
      <View style={styles.notice} accessibilityRole={losses.length ? 'alert' : undefined}>
        <Icon name={losses.length ? 'warning' : 'check-circle'} size={18} color={losses.length ? colors.warning : colors.success} />
        <View style={styles.summary}>
          {losses.length ? <Text style={styles.summaryTitle}>{t('poll.editSummaryTitle')}</Text> : null}
          {(losses.length ? losses : [t('poll.editKeepsVotes')]).map(line => <Text key={line} style={styles.summaryText}>{line}</Text>)}
        </View>
      </View>
    );
  };

  return (
    <>
      <Wizard label={t('poll.steps')} pending={pending} busy={uploading} onCancel={leave} onSubmit={() => void submit()}
        submitLabel={t(edit ? 'poll.saveChanges' : 'poll.publish')}
        steps={[
          {
            label: t('poll.step.content'), title: t('poll.step.content'), hint: t('poll.contentHint'), ready: contentReady,
            render: () => (
              <>
              {edit ? (
                <View style={styles.notice}>
                  <Icon name="info" size={18} color={colors.accentPrimary} />
                  <Text style={styles.noticeText}>{t('poll.editRules')}</Text>
                </View>
              ) : null}
              <Field label={t('poll.question')} required value={question} onChangeText={setQuestion} maxLength={200}
                placeholder={t('poll.questionPlaceholder')} editable={!pending} />
              {warning('question')}
              <View style={styles.options}>
                <FieldLabel text={t('poll.options')} />
                {options.map((option, index) => (
                  <View key={option.id ?? `new-${index}`} style={styles.optionBlock}>
                    <View style={styles.option}>
                      <Pressable accessibilityRole="button" accessibilityLabel={option.emoji ? t('poll.replaceEmoji') : t('poll.addEmoji')}
                        onPress={() => setEmojiFor(index)} style={styles.emojiButton}>
                        {option.emoji ? <Text style={styles.emoji}>{option.emoji}</Text> : <Icon name="mood" size={20} />}
                      </Pressable>
                      <TextInput
                        style={styles.optionInput}
                        value={option.label}
                        onChangeText={label => setOption(index, { label })}
                        maxLength={80}
                        placeholder={t('poll.optionPlaceholder')}
                        placeholderTextColor={colors.textMuted}
                        selectionColor={colors.accentPrimary}
                        accessibilityLabel={t('poll.optionNumber', { number: index + 1 })}
                        editable={!pending}
                      />
                      {option.emoji ? (
                        <Pressable accessibilityRole="button" accessibilityLabel={t('poll.removeEmoji')} onPress={() => setOption(index, { emoji: null })}
                          style={styles.iconButton}><Icon name="backspace" size={18} /></Pressable>
                      ) : null}
                      <Pressable accessibilityRole="button" accessibilityLabel={t('poll.removeOption')} disabled={options.length <= 2}
                        onPress={() => setOptions(current => current.filter((_, at) => at !== index))}
                        style={[styles.iconButton, options.length <= 2 && styles.disabled]}><Icon name="delete" size={18} /></Pressable>
                    </View>
                    {warning(`option-${index}`)}
                  </View>
                ))}
              </View>
              <Button label={t('poll.addOption')} icon="add" variant="secondary" disabled={options.length >= 10 || pending}
                onPress={() => setOptions(current => [...current, { label: '', emoji: null }])} />
              <Card title={t('poll.allowMultiple')} description={t('poll.allowMultipleHint')}>
                <Toggle value={allowMultiple} onChange={setAllowMultiple} label={t('poll.allowMultiple')} disabled={pending} />
              </Card>
              {warning('single')}
              <Card title={t('poll.anonymousVotes')} description={supportsVoters ? t('poll.anonymousVotesHint') : t('chat.featureUpdateRequired')}>
                <Toggle value={anonymousVotes} onChange={setAnonymousVotes} label={t('poll.anonymousVotes')} disabled={pending || !supportsVoters} />
              </Card>
              {warning('anonymity')}
              </>
            ),
          },
          {
            label: t('poll.step.appearance'), title: t('poll.step.appearance'), hint: t('poll.appearanceHint'), ready: audienceReady,
            render: () => (
              <>
              <View style={styles.heading}>
                <View style={styles.headingText}>
                  <FieldLabel text={t('poll.images')} />
                  <Text style={styles.hint}>{t('poll.imagesHint')}</Text>
                </View>
                <Text style={styles.hint}>{images.length}/{LIMITS.MAX_LIVE_ACTION_IMAGES}</Text>
              </View>
              {images.length ? (
                <ScrollView horizontal contentContainerStyle={styles.images}>
                  {images.map((image, index) => (
                    <View key={image.source} style={styles.imageWrap}>
                      <Image source={{ uri: image.preview }} style={styles.image} />
                      <Pressable accessibilityRole="button" accessibilityLabel={t('poll.removeImage')} style={styles.imageRemove}
                        onPress={() => setImages(current => current.filter((_, at) => at !== index))}>
                        <Icon name="close" size={16} color={colors.textPrimary} />
                      </Pressable>
                    </View>
                  ))}
                </ScrollView>
              ) : null}
              <Button label={uploading ? t('poll.uploadingImage') : t('poll.addImage')} icon="add-photo-alternate" variant="secondary"
                busy={uploading} disabled={pending || images.length >= LIMITS.MAX_LIVE_ACTION_IMAGES} onPress={() => void addImages()} />
              <DurationFields label={t('poll.duration')} value={duration} onValue={value => { setDuration(value); setDurationTouched(true); }}
                unit={unit} onUnit={value => { setUnit(value); setDurationTouched(true); }} placeholder={t('poll.optional')} disabled={pending} />
              {edit ? <Text style={styles.hint}>{edit.closesAt === null ? t('poll.editDurationHintOpen') : t('poll.editDurationHint', { time: new Date(edit.closesAt).toLocaleString(getLanguage()) })}</Text> : null}
              <Field label={t('poll.maxVoters')} placeholder={t('poll.optional')} value={maxVoters} keyboardType="number-pad" maxLength={5}
                onChangeText={value => setMaxVoters(value.replace(/\D/g, ''))} editable={!pending} />
              {warning('limit')}
              <Card title={t('poll.showLiveAction')} description={liveActionHint}>
                <Toggle value={liveAction} onChange={setLiveAction} label={t('poll.showLiveAction')} disabled={pending || !canEnableLiveAction || lockLiveAction} />
              </Card>
              <AudiencePicker server={server} value={audience} onChange={setAudience} disabled={pending} />
              </>
            ),
          },
          {
            label: t('poll.step.preview'), title: t('poll.step.preview'), hint: t('poll.previewHint'), ready: complete,
            render: () => (
              <>
                {summary()}
                <PollCard poll={previewPoll()} canVote={false} page baseUrl={client.getHttpBaseUrl()}
                  formatTime={value => new Date(value).toLocaleString(getLanguage(), { dateStyle: 'short', timeStyle: 'short' })}
                  onVote={() => undefined} onViewVoters={() => undefined} />
              </>
            ),
          },
        ]} />
      <EmojiPicker visible={emojiFor !== null} title={t('poll.addEmoji')} onClose={() => setEmojiFor(null)}
        onPick={emoji => { if (emojiFor !== null) setOption(emojiFor, { emoji }); setEmojiFor(null); }} />
    </>
  );
}

const styles = StyleSheet.create({
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  heading: { flexDirection: 'row', gap: spacing.md },
  headingText: { flex: 1, gap: spacing.xs },
  options: { gap: spacing.sm },
  notice: { flexDirection: 'row', gap: spacing.sm, padding: spacing.md, borderRadius: radius.xl, backgroundColor: colors.bgPanel },
  summary: { flex: 1, gap: spacing.xs },
  summaryTitle: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.textPrimary },
  summaryText: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  noticeText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  warning: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  warningText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.warning },
  optionBlock: { gap: spacing.xs },
  option: {
    flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: spacing.xs,
    borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor, backgroundColor: colors.bgInput,
  },
  emojiButton: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: fontSize.display },
  optionInput: {
    flex: 1, minHeight: 44, paddingHorizontal: spacing.xs, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg,
  },
  iconButton: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.4 },
  images: { gap: spacing.sm },
  imageWrap: { width: 120, height: 80 },
  image: { width: 120, height: 80, borderRadius: radius.md, backgroundColor: colors.bgCard },
  imageRemove: {
    position: 'absolute', top: 4, right: 4, width: 28, height: 28, borderRadius: radius.full,
    backgroundColor: colors.bgPanel, alignItems: 'center', justifyContent: 'center',
  },
});
