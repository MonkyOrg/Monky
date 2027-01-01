import { useEffect, useLayoutEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { LIMITS, MessageType, PUBLIC_AUDIENCE, Permission, nativeLiveFormCreateSchema, type ResourceAudience } from '@monky/shared';
import {
  NATIVE_FORM_DRAFT_TYPES, initialBotInputValues, nativeFormCreatePayload, nativeFormDetailsValid,
  nativeFormDraftHasChoices, nativeFormFields, nativeFormFieldsValid, newNativeFormDraftField,
  type DurationUnit, type NativeFormDraftField,
} from '@monky/client-core';
import { monky } from '../../app/monky';
import { bindSession, useLeave } from '../../app/serverAdmin';
import { BotFields, Dropdown } from '../../components/bots/BotFields';
import { AudiencePicker, isAudienceValid } from '../../components/chat/AudiencePicker';
import { DurationFields } from '../../components/community/DurationFields';
import { reportError } from '../../components/feedback';
import { Button, Card, Field, Icon, Toggle } from '../../components/ui';
import { Wizard } from '../../components/Wizard';
import { t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

/**
 * Builds a live form as the desktop's wizard: its details and duration, the
 * questions (text, number, switch, choices, rating), who sees it and a preview,
 * all checked by the same rules before it is published in the channel.
 */
export function LiveFormCreateScreen({ navigation, route }: ScreenProps<'LiveFormCreate'>) {
  const { key, channelId } = route.params;
  const session = monky.session(key);
  const leave = useLeave(navigation);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [duration, setDuration] = useState('24');
  const [unit, setUnit] = useState<DurationUnit>('hours');
  const [anonymous, setAnonymous] = useState(false);
  const [fields, setFields] = useState<NativeFormDraftField[]>(() => [newNativeFormDraftField(1)]);
  const [nextField, setNextField] = useState(2);
  const [audience, setAudience] = useState<ResourceAudience>(PUBLIC_AUDIENCE);
  const [pending, setPending] = useState(false);

  useLayoutEffect(() => { navigation.setOptions({ title: t('liveForm.create') }); });
  useEffect(() => { if (!session) leave(); }, [session, leave]);
  if (!session) return null;
  const { server } = session.stores;
  const allowed = server.hasPermission(Permission.EMIT_LIVE_ACTIONS, channelId)
    && (server.serverDetails?.protocol?.features ?? []).includes('native-live-forms');

  const change = (id: string, patch: Partial<NativeFormDraftField>) =>
    setFields(current => current.map(field => field.id === id ? { ...field, ...patch } : field));
  const setChoice = (field: NativeFormDraftField, index: number, value: string) =>
    change(field.id, { choices: field.choices.map((choice, at) => at === index ? value : choice) });

  const preview = nativeFormFields(fields);
  const publish = async () => {
    if (pending || !allowed) return;
    if (!nativeFormDetailsValid({ title, description, duration, unit }) || !nativeFormFieldsValid(fields)) {
      return reportError(null, t('liveForm.invalid'));
    }
    if (!isAudienceValid(audience)) return reportError(null, t('audience.empty'));
    const parsed = nativeLiveFormCreateSchema.safeParse(nativeFormCreatePayload({
      channelId, title, description, duration, unit, anonymous, fields, audience,
    }));
    if (!parsed.success) return reportError(null, t('liveForm.invalid'));
    const binding = bindSession(session);
    setPending(true);
    try {
      await session.client.sendRequest(MessageType.NATIVE_FORM_CREATE, parsed.data);
      if (binding.failure()) return;
      leave();
    } catch (error) {
      if (!binding.failure()) reportError(error, t('community.actionFailed'));
    } finally {
      if (!binding.failure()) setPending(false);
    }
  };

  const detailsReady = nativeFormDetailsValid({ title, description, duration, unit }) && isAudienceValid(audience);
  const fieldsReady = nativeFormFieldsValid(fields);

  return (
    <Wizard label={t('liveForm.steps')} pending={pending} onCancel={leave} onSubmit={() => void publish()}
      submitLabel={t('liveForm.publish')}
      steps={[
        {
          label: t('liveForm.step.details'), title: t('liveForm.step.details'), hint: t('liveForm.detailsHint'), ready: detailsReady,
          render: () => (
            <>
              {!allowed ? <Text style={styles.hint}>{t('chat.featureUpdateRequired')}</Text> : null}
              <Field label={t('liveForm.title')} required value={title} onChangeText={setTitle} maxLength={100}
                placeholder={t('liveForm.titlePlaceholder')} editable={!pending} />
              <Field label={t('liveForm.description')} value={description} onChangeText={setDescription} maxLength={1000} multiline
                placeholder={t('liveForm.descriptionPlaceholder')} editable={!pending} />
              <DurationFields label={t('liveForm.duration')} value={duration} onValue={setDuration} unit={unit} onUnit={setUnit} disabled={pending} />
              <Card title={t('liveForm.anonymous')} description={t('liveForm.anonymousHint')}>
                <Toggle value={anonymous} onChange={setAnonymous} label={t('liveForm.anonymous')} disabled={pending} />
              </Card>
              <AudiencePicker server={server} value={audience} onChange={setAudience} disabled={pending} />
            </>
          ),
        },
        {
          label: t('liveForm.step.fields'), title: t('liveForm.step.fields'), hint: t('liveForm.fieldsHint'), ready: fieldsReady,
          render: () => (
            <>
              {fields.map((field, index) => (
                <View key={field.id} style={styles.question}>
                  <View style={styles.questionHeader}>
                    <Text style={styles.questionTitle}>{t('liveForm.fieldNumber', { number: index + 1 })}</Text>
                    <Pressable accessibilityRole="button" accessibilityLabel={t('liveForm.removeField')} hitSlop={8}
                      accessibilityState={{ disabled: fields.length <= 1 }} disabled={fields.length <= 1 || pending}
                      onPress={() => setFields(current => current.filter(entry => entry.id !== field.id))}
                      style={fields.length <= 1 && styles.disabled}>
                      <Icon name="delete" size={20} />
                    </Pressable>
                  </View>
                  <Field label={t('liveForm.fieldLabel')} value={field.label} maxLength={100} editable={!pending}
                    placeholder={t('liveForm.fieldLabelPlaceholder')} onChangeText={label => change(field.id, { label })} />
                  <Text style={styles.label}>{t('liveForm.fieldType')}</Text>
                  <Dropdown label={t('liveForm.fieldType')} placeholder={t('liveForm.fieldType')} value={field.type} required invalid={false}
                    disabled={pending} choices={NATIVE_FORM_DRAFT_TYPES.map(type => ({ value: type, label: t(`liveForm.fieldType.${type}`) }))}
                    onValue={type => { const chosen = NATIVE_FORM_DRAFT_TYPES.find(entry => entry === type); if (chosen) change(field.id, { type: chosen }); }} />
                  {nativeFormDraftHasChoices(field.type) ? (
                    <View style={styles.choices}>
                      <Text style={styles.label}>{t('liveForm.choices')}</Text>
                      {field.choices.map((choice, at) => (
                        <View key={at} style={styles.choice}>
                          <TextInput style={[styles.input, styles.grow]} value={choice} maxLength={80} editable={!pending}
                            accessibilityLabel={t('poll.optionNumber', { number: at + 1 })} placeholder={t('poll.optionPlaceholder')}
                            placeholderTextColor={colors.textMuted} onChangeText={value => setChoice(field, at, value)} />
                          <Pressable accessibilityRole="button" accessibilityLabel={t('poll.removeOption', { number: at + 1 })} hitSlop={8}
                            accessibilityState={{ disabled: field.choices.length <= 2 }} disabled={field.choices.length <= 2 || pending}
                            onPress={() => change(field.id, { choices: field.choices.filter((_, index2) => index2 !== at) })}
                            style={field.choices.length <= 2 && styles.disabled}>
                            <Icon name="delete" size={20} />
                          </Pressable>
                        </View>
                      ))}
                      <Button label={t('poll.addOption')} icon="add" variant="ghost"
                        disabled={pending || field.choices.length >= LIMITS.MAX_BOT_FORM_CHOICES}
                        onPress={() => change(field.id, { choices: [...field.choices, ''] })} />
                    </View>
                  ) : null}
                  <Card title={t('liveForm.required')} description={t('liveForm.requiredHint')}>
                    <Toggle value={field.required} onChange={required => change(field.id, { required })} label={t('liveForm.required')} disabled={pending} />
                  </Card>
                </View>
              ))}
              <Button label={t('liveForm.addField')} icon="add" variant="secondary" disabled={pending || fields.length >= LIMITS.MAX_BOT_FORM_FIELDS}
                onPress={() => { setFields(current => [...current, newNativeFormDraftField(nextField)]); setNextField(value => value + 1); }} />
            </>
          ),
        },
        {
          label: t('liveForm.step.preview'), title: t('liveForm.step.preview'), hint: t('liveForm.previewHint'),
          ready: allowed && detailsReady && fieldsReady,
          render: () => (
            <View style={styles.preview}>
              <Text style={styles.questionTitle}>{title.trim() || t('liveForm.titlePlaceholder')}</Text>
              {description.trim() ? <Text style={styles.hint}>{description.trim()}</Text> : null}
              {anonymous ? (
                <View style={styles.choice}>
                  <Icon name="visibility-off" size={18} color={colors.textMuted} />
                  <Text style={styles.hint}>{t('liveForm.anonymousNotice')}</Text>
                </View>
              ) : null}
              <BotFields session={session} fields={preview} values={initialBotInputValues(preview)} onChange={() => undefined} disabled />
            </View>
          ),
        },
      ]} />
  );
}

const styles = StyleSheet.create({
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  label: { fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textSecondary },
  input: {
    minHeight: 44, paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderColor,
    backgroundColor: colors.bgInput, color: colors.textPrimary, fontFamily: fonts.regular, fontSize: fontSize.lg,
  },
  question: {
    gap: spacing.sm, padding: spacing.md, borderRadius: radius.xl, backgroundColor: colors.bgPanel,
  },
  questionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  questionTitle: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  choices: { gap: spacing.xs },
  choice: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  grow: { flex: 1 },
  disabled: { opacity: 0.4 },
  preview: {
    gap: spacing.sm, padding: spacing.md, borderRadius: radius.xl, backgroundColor: colors.bgPanel,
  },
});
