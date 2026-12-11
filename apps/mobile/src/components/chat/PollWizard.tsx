import * as ImagePicker from 'expo-image-picker';
import { useEffect, useMemo, useState } from 'react';
import { Alert, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  LIMITS, MessageType, PUBLIC_AUDIENCE, Permission, ProtocolErrorCode, communityImageUploadResultSchema, nativePollCreateSchema,
  nativePollEditSchema, nativePollSchema, type NativePoll, type NativePollCreate, type NativePollEdit, type ResourceAudience,
} from '@monky/shared';
import {
  DURATION_UNITS, durationMinutes, fetchNativePoll, longestDuration, nativePollEditLosses, nativePollEditWarning, randomId,
  remainingDuration, resolveImageUrl, type DurationUnit,
} from '@monky/client-core';
import type { MobileSession } from '../../app/monky';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { EmojiPicker } from '../EmojiPicker';
import { reportError } from '../feedback';
import { Sheet } from '../Sheet';
import { Button, Card, ChoiceCards, Field, Icon, Toggle } from '../ui';
import { AudiencePicker, editableAudience, isAudienceValid } from './AudiencePicker';

type PollOption = NativePollCreate['options'][number] & { id?: string };
/** A kept image is its URL, a new upload its staged reference; the preview is what the form shows. */
interface PollImage { source: string; preview: string }

/** Creates a native poll in a channel, or changes an open one, with every option the desktop has. */
export function PollWizard({ session, channelId, edit: initialEdit, visible, onClose }: {
  session: MobileSession;
  channelId: string;
  /** Opens the form prefilled to change this open poll. */
  edit?: NativePoll;
  visible: boolean;
  onClose: () => void;
}) {
  const { client, stores: { server } } = session;
  const features = server.serverDetails?.protocol?.features ?? [];
  const supportsVoters = features.includes('poll-voters');
  const canLive = server.hasPermission(Permission.EMIT_LIVE_ACTIONS, channelId);
  const [edit, setEdit] = useState(initialEdit);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<PollOption[]>([]);
  const [allowMultiple, setAllowMultiple] = useState(false);
  const [anonymousVotes, setAnonymousVotes] = useState(false);
  const [images, setImages] = useState<PollImage[]>([]);
  const [duration, setDuration] = useState('24');
  const [unit, setUnit] = useState<DurationUnit>('hours');
  const [durationTouched, setDurationTouched] = useState(false);
  const [maxVoters, setMaxVoters] = useState('');
  const [liveAction, setLiveAction] = useState(false);
  const [audience, setAudience] = useState<ResourceAudience>(PUBLIC_AUDIENCE);
  const [emojiFor, setEmojiFor] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState(false);
  const messageId = useMemo(() => randomId(), [visible]);

  useEffect(() => {
    if (!visible) return;
    const base = initialEdit;
    const initialDuration = base ? remainingDuration(base.closesAt) : { duration: '24', unit: 'hours' as DurationUnit };
    setEdit(base);
    setQuestion(base?.question ?? '');
    setOptions(base ? base.options.map(({ id, label, emoji }) => ({ id, label, emoji })) : [{ label: '', emoji: null }, { label: '', emoji: null }]);
    setAllowMultiple(base?.allowMultiple ?? false);
    setAnonymousVotes(base?.anonymousVotes ?? false);
    setImages(base ? base.imageUrls.map(url => ({ source: url, preview: resolveImageUrl(url, client.getHttpBaseUrl()) ?? '' })) : []);
    setDuration(initialDuration.duration);
    setUnit(initialDuration.unit);
    setDurationTouched(false);
    setMaxVoters(base?.maxVoters ? String(base.maxVoters) : '');
    setLiveAction(base?.liveAction ?? false);
    setAudience(base ? editableAudience(base.audience) : PUBLIC_AUDIENCE);
    setPending(false);
  }, [visible, initialEdit, client]);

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
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      reportError(null, t('media.photosDenied'));
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'], allowsEditing: true, base64: true, quality: 0.85,
    });
    const asset = picked.canceled ? undefined : picked.assets[0];
    if (!asset?.base64) return;
    setUploading(true);
    try {
      const response = communityImageUploadResultSchema.parse(await client.sendRequest<unknown>(MessageType.COMMUNITY_IMAGE_UPLOAD, {
        channelId, imageData: `data:${asset.mimeType ?? 'image/jpeg'};base64,${asset.base64}`,
      }));
      setImages(current => [...current, { source: response.ref, preview: resolveImageUrl(response.url, client.getHttpBaseUrl()) ?? '' }]);
    } catch (error) {
      reportError(error, t('poll.imageUploadFailed'));
    } finally {
      setUploading(false);
    }
  };

  const confirmLosses = (losses: string[]) => new Promise<boolean>(resolve => {
    if (!losses.length) {
      resolve(true);
      return;
    }
    Alert.alert(t('poll.editConfirmTitle'), losses.join('\n'), [
      { text: t('common.cancel'), style: 'cancel', onPress: () => resolve(false) },
      { text: t('poll.saveChanges'), style: 'destructive', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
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
        onClose();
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
      onClose();
    } catch (error) {
      reportError(error, t('chat.actionFailed'));
    } finally {
      setPending(false);
    }
  };

  const setOption = (index: number, change: Partial<PollOption>) =>
    setOptions(current => current.map((option, at) => at === index ? { ...option, ...change } : option));

  return (
    <Sheet visible={visible} onClose={onClose} title={t(edit ? 'poll.editTitle' : 'poll.create')} fill>
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        {edit ? (
          <View style={styles.notice}>
            <Icon name="info" size={18} color={colors.accentPrimary} />
            <Text style={styles.noticeText}>{t('poll.editRules')}</Text>
          </View>
        ) : <Text style={styles.hint}>{t('poll.createHint')}</Text>}
        <Field label={t('poll.question')} value={question} onChangeText={setQuestion} maxLength={200}
          placeholder={t('poll.questionPlaceholder')} editable={!pending} />
        {warning('question')}
        <Text style={styles.label}>{t('poll.options')}</Text>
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
                style={[styles.iconButton, options.length <= 2 && styles.disabled]}><Icon name="close" size={18} /></Pressable>
            </View>
            {warning(`option-${index}`)}
          </View>
        ))}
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

        <Text style={styles.label}>{t('poll.images')}</Text>
        <Text style={styles.hint}>{t('poll.imagesHint')} {images.length}/{LIMITS.MAX_LIVE_ACTION_IMAGES}</Text>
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
        ) : <Text style={styles.hint}>{t('poll.noImages')}</Text>}
        <Button label={uploading ? t('poll.uploadingImage') : t('poll.addImage')} icon="add-photo-alternate" variant="secondary"
          busy={uploading} disabled={pending || images.length >= LIMITS.MAX_LIVE_ACTION_IMAGES} onPress={() => void addImages()} />

        <Text style={styles.label}>{t('poll.duration')} · {t('poll.optional')}</Text>
        {edit ? <Text style={styles.hint}>{edit.closesAt === null ? t('poll.editDurationHintOpen') : t('poll.editDurationHint', { time: new Date(edit.closesAt).toLocaleString() })}</Text> : null}
        <View style={styles.durationRow}>
          <TextInput
            style={[styles.optionInput, styles.number]}
            value={duration}
            onChangeText={value => { setDuration(value.replace(/\D/g, '')); setDurationTouched(true); }}
            keyboardType="number-pad"
            maxLength={5}
            accessibilityLabel={t('poll.duration')}
            placeholderTextColor={colors.textMuted}
            placeholder={String(longestDuration(unit))}
            editable={!pending}
          />
        </View>
        <ChoiceCards value={unit} onChange={value => { setUnit(value); setDurationTouched(true); }}
          options={DURATION_UNITS.map(value => ({ value, label: t(`poll.${value}`) }))} />
        <Field label={`${t('poll.maxVoters')} · ${t('poll.optional')}`} value={maxVoters} keyboardType="number-pad" maxLength={5}
          onChangeText={value => setMaxVoters(value.replace(/\D/g, ''))} editable={!pending} />
        {warning('limit')}
        <Card title={t('poll.showLiveAction')} description={liveActionHint}>
          <Toggle value={liveAction} onChange={setLiveAction} label={t('poll.showLiveAction')} disabled={pending || !canEnableLiveAction} />
        </Card>
        <AudiencePicker server={server} value={audience} onChange={setAudience} disabled={pending} />
        <Button label={t(edit ? 'poll.saveChanges' : 'poll.publish')} icon={edit ? 'save' : 'send'} busy={pending}
          disabled={uploading} onPress={() => void submit()} />
      </ScrollView>
      <EmojiPicker visible={emojiFor !== null} title={t('poll.addEmoji')} onClose={() => setEmojiFor(null)}
        onPick={emoji => { if (emojiFor !== null) setOption(emojiFor, { emoji }); setEmojiFor(null); }} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary, textTransform: 'uppercase' },
  notice: { flexDirection: 'row', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.bgCard },
  noticeText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  warning: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  warningText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.warning },
  optionBlock: { gap: spacing.xs },
  option: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  emojiButton: {
    width: 44, height: 44, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bgInput,
  },
  emoji: { fontSize: fontSize.display },
  optionInput: {
    flex: 1, minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgInput, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg,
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
  durationRow: { flexDirection: 'row' },
  number: { flex: 0, width: 120 },
});
