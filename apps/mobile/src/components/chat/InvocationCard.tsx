import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { getCommandPresentation, type BotFormValues } from '@monky/shared';
import {
  cancelBotInvocation, invocationStatusText, isInvocationWaiting, resolveImageUrl, submitBotForm, visibleInvocationForms,
  type BotInvocation,
} from '@monky/client-core';
import { botLocaleFor, commandVoiceProblem } from '../../app/bots';
import type { MobileSession } from '../../app/monky';
import { t } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';
import { BotFields } from '../bots/BotFields';
import { reportError } from '../feedback';
import { Avatar, Button } from '../ui';
import { PrivateCue } from './CommandPicker';

/**
 * A command this person started, in the conversation where it runs: the steps
 * the bot asks to fill in, the wait for its answer, how it ended, and a way to
 * cancel it. Only this person sees it, as on the desktop.
 */
export function InvocationCard({ session, invocation, canSend, onChanged }: {
  session: MobileSession;
  invocation: BotInvocation;
  canSend: boolean;
  /** A value typed into one of its forms: the feed draws it again. */
  onChanged: () => void;
}) {
  const { client, stores: { chat } } = session;
  const active = invocation.status === 'active';
  const voiceProblem = active ? commandVoiceProblem(session, invocation) : undefined;
  const forms = visibleInvocationForms(invocation);
  const known = chat.getCommands().find(entry => entry.botId === invocation.botId && entry.name === invocation.commandName);
  const presentation = getCommandPresentation(known ?? { name: invocation.commandName }, botLocaleFor(session, invocation.botId)).displayName;

  const submit = async (interactionId: string) => {
    const failure = await submitBotForm(client, chat, invocation.invocationId, interactionId);
    if (failure) reportError(null, failure.message);
  };
  const cancel = async () => {
    const failure = await cancelBotInvocation(client, chat, invocation.invocationId);
    if (failure) reportError(null, failure);
  };

  return (
    <View style={styles.card} accessibilityLabel={`${invocation.botName} /${presentation}`}>
      <View style={styles.header}>
        <Avatar name={invocation.botName} uri={resolveImageUrl(invocation.botAvatarUrl, client.getHttpBaseUrl())} size={28} />
        <Text style={styles.bot} numberOfLines={1}>{invocation.botName}</Text>
        <Text style={styles.badge}>{t('botChat.badge')}</Text>
        <PrivateCue />
      </View>
      {invocation.commandName ? <Text style={styles.command}>/{presentation}</Text> : null}
      {forms.map(state => {
        const editable = active && !invocation.cancelPending && state.status === 'editing' && canSend && !voiceProblem;
        const field = state.form.fields[0];
        const buttonsOnly = state.form.fields.length === 1 && field?.type === 'select' && field.presentation === 'buttons';
        return (
          <View key={state.interactionId} style={styles.form}>
            <Text style={styles.formTitle}>{state.form.title}</Text>
            {state.form.description ? <Text style={styles.description}>{state.form.description}</Text> : null}
            <BotFields session={session} fields={state.form.fields} values={state.values} disabled={!editable}
              imageChannelId={invocation.channelId}
              onChange={(values: BotFormValues) => {
                chat.setFormValues(invocation.invocationId, state.interactionId, values);
                onChanged();
                // A single row of buttons answers with the button itself, as on the desktop.
                if (buttonsOnly && editable && field && values[field.name] !== undefined) void submit(state.interactionId);
              }} />
            {state.status === 'closed' || !active ? <Text style={styles.status}>{t('botChat.stepClosed')}</Text>
              : buttonsOnly ? state.status === 'submitting' ? <Status label={t('botChat.submitting')} /> : null
                : (
                  <Button label={state.status === 'submitting' ? t('botChat.submitting') : state.form.submitLabel ?? t('botChat.submit')}
                    busy={state.status === 'submitting'} disabled={!editable} onPress={() => void submit(state.interactionId)} />
                )}
          </View>
        );
      })}
      {voiceProblem ? <Text style={[styles.status, styles.error]}>{voiceProblem}</Text> : null}
      {isInvocationWaiting(invocation) ? <Status label={t('botChat.waiting')} /> : null}
      {invocation.status !== 'active' && !invocation.soundDownload ? (
        <Text style={styles.status} accessibilityLiveRegion="polite">{invocationStatusText(invocation.status)}</Text>
      ) : null}
      {active ? (
        <Button label={invocation.cancelPending ? t('botChat.cancelling') : t('botChat.cancelInvocation')} variant="secondary"
          busy={invocation.cancelPending} onPress={() => void cancel()} />
      ) : null}
    </View>
  );
}

function Status({ label }: { label: string }) {
  return (
    <View style={styles.waiting} accessibilityLiveRegion="polite">
      <ActivityIndicator size="small" color={colors.accentPrimary} />
      <Text style={styles.status}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm, marginHorizontal: spacing.lg, marginVertical: spacing.xs, padding: spacing.md, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  bot: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  badge: {
    fontFamily: fonts.bold, fontSize: 9, color: colors.textPrimary, backgroundColor: colors.accentPrimary,
    paddingHorizontal: 4, borderRadius: radius.sm, overflow: 'hidden',
  },
  command: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.accentPrimary },
  form: { gap: spacing.sm, paddingTop: spacing.xs },
  formTitle: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  description: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  status: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  error: { color: colors.dangerText },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
