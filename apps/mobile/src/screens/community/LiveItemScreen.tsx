import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  MessageType, Permission, botSelectorPublicSchema, nativeLiveFormSchema, survivingNativePollSelection, validateBotFormValues,
  validateNativeLiveFormValues, type BotFormValues, type BotSelectorPublic, type LiveAction, type NativeLiveForm, type NativePoll,
} from '@monky/shared';
import {
  botInputError, canManageLiveItem, convertBotInputValues, initialBotInputValues, nativePollSelectionBlocker,
  nativePollVoterProfile, nextNativePollSelection, resolveImageUrl, submitNativePollVote,
} from '@monky/client-core';
import { useCommunity } from '../../app/community';
import { monky, type MobileSession } from '../../app/monky';
import { bindSession, useLeave } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { BotFields } from '../../components/bots/BotFields';
import { SelectorControls } from '../../components/chat/BotSelectors';
import { PollCard, PollVotersSheet } from '../../components/chat/PollCard';
import { PrivateBadge } from '../../components/community/EventCard';
import { reportError, reportSuccess } from '../../components/feedback';
import { ImageCarousel } from '../../components/ImageCarousel';
import { MediaViewer } from '../../components/MediaViewer';
import { Button } from '../../components/ui';
import { getLanguage, t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, spacing } from '../../theme';
import { confirmCloseLiveItem } from './CommunityScreen';

const formatTime = (value: number) => new Intl.DateTimeFormat(getLanguage(), { dateStyle: 'short', timeStyle: 'short' }).format(value);

function Header({ title, description, priv }: { title: string; description?: string; priv: boolean }) {
  return (
    <View style={styles.header}>
      <View style={styles.titleRow}>
        <Text style={styles.title} accessibilityRole="header">{title}</Text>
        {priv ? <PrivateBadge /> : null}
      </View>
      {description ? <Text style={styles.description}>{description}</Text> : null}
    </View>
  );
}

function Images({ session, urls, title, presentation }: {
  session: MobileSession; urls: readonly string[]; title: string; presentation?: LiveAction['imagePresentation'];
}) {
  const [viewing, setViewing] = useState<number | null>(null);
  const resolved = urls.map(url => resolveImageUrl(url, session.client.getHttpBaseUrl())).filter((url): url is string => !!url);
  if (!resolved.length) return null;
  return (
    <>
      <ImageCarousel urls={resolved} label={title} presentation={presentation} onOpen={setViewing} />
      {viewing !== null ? (
        <MediaViewer items={resolved.map((url, index) => ({ key: `${index}:${url}`, kind: 'image', url, name: title, mime: 'image/*' }))}
          index={viewing} onClose={() => setViewing(null)} />
      ) : null}
    </>
  );
}

/** A poll shown as a live action: vote, see who voted, follow the results. */
function PollItem({ session, poll: current }: { session: MobileSession; poll: NativePoll }) {
  const [sent, setSent] = useState<NativePoll | null>(null);
  const [pending, setPending] = useState<string[] | undefined>(undefined);
  const [voters, setVoters] = useState<{ optionId?: string } | null>(null);
  const known = useRef<string[] | null>(current.myVoteOptionIds);
  const { server } = session.stores;
  const latest = sent && sent.revision >= current.revision ? sent : current;
  // Snapshots go to everyone and leave out this person's vote: the one known survives them.
  const poll = latest.myVoteOptionIds === null && known.current !== null
    ? { ...latest, myVoteOptionIds: survivingNativePollSelection(latest, known.current) }
    : latest;
  known.current = poll.myVoteOptionIds;
  const features = server.serverDetails?.protocol?.features;
  const vote = (optionId: string) => {
    if (pending) return;
    const optionIds = nextNativePollSelection(poll, optionId);
    const blocker = nativePollSelectionBlocker(optionIds, features);
    if (blocker) return reportError(null, blocker);
    const binding = bindSession(session);
    setPending(optionIds);
    submitNativePollVote(session.client, poll.id, optionIds)
      .then(updated => { if (!binding.failure()) setSent(updated); },
        (error: unknown) => { if (!binding.failure()) reportError(error, t('poll.voteFailed')); })
      .finally(() => { if (!binding.failure()) setPending(undefined); });
  };
  const profile = nativePollVoterProfile(server.knownMembers);
  return (
    <>
      <PollCard poll={poll} canVote={server.hasPermission(Permission.SEND_MESSAGES, poll.channelId)} pending={pending}
        baseUrl={session.client.getHttpBaseUrl()} formatTime={formatTime} profile={profile}
        onVote={vote} onViewVoters={optionId => setVoters({ optionId })} />
      <PollVotersSheet client={session.client} poll={voters ? poll : null} optionId={voters?.optionId} profile={profile}
        baseUrl={session.client.getHttpBaseUrl()} onClose={() => setVoters(null)} />
    </>
  );
}

/** Answers a native form, or changes the answers already sent. */
function FormItem({ session, form, onDone }: { session: MobileSession; form: NativeLiveForm; onDone: () => void }) {
  const [values, setValues] = useState<BotFormValues>(() => form.myResponse?.values ?? initialBotInputValues(form.form.fields));
  const [edited, setEdited] = useState(false);
  const [invalid, setInvalid] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const seen = useRef(form.myResponse?.updatedAt ?? null);
  // Answers sent from another device replace these, unless some were changed here and not sent.
  useEffect(() => {
    const at = form.myResponse?.updatedAt ?? null;
    if (at !== seen.current && form.myResponse && !edited && !pending) setValues(form.myResponse.values);
    seen.current = at;
  }, [form, edited, pending]);
  const submit = async () => {
    if (pending) return;
    const parsed = validateNativeLiveFormValues(form.form, convertBotInputValues(form.form.fields, values));
    if (!parsed.success) {
      setInvalid(parsed.field);
      return reportError(null, parsed.field ? botInputError(form.form.fields, parsed.field, parsed.reason) : t('community.invalidResponse'));
    }
    const binding = bindSession(session);
    setPending(true);
    try {
      const updated = nativeLiveFormSchema.parse(await session.client.sendRequest<unknown>(MessageType.NATIVE_FORM_SUBMIT,
        { id: form.id, expectedRevision: form.revision, values: parsed.values }));
      if (binding.failure()) return;
      reportSuccess(t(updated.myResponse?.createdAt === updated.myResponse?.updatedAt ? 'liveForm.responseSent' : 'liveForm.responseUpdated'));
      onDone();
    } catch (error) {
      if (!binding.failure()) reportError(error, t('community.actionFailed'));
    } finally {
      if (!binding.failure()) setPending(false);
    }
  };
  return (
    <>
      <BotFields session={session} fields={form.form.fields} values={values} disabled={pending} invalidField={invalid}
        onChange={next => { setValues(next); setEdited(true); setInvalid(undefined); }} />
      <Button label={form.form.submitLabel ?? t('liveForm.submit')} icon="send" busy={pending} onPress={() => void submit()} />
    </>
  );
}

/** A bot's live action: its public choice, or the form it asks to be answered. */
function ActionItem({ session, action, onDone }: { session: MobileSession; action: LiveAction; onDone: () => void }) {
  const [selector, setSelector] = useState<BotSelectorPublic | null>(null);
  const [selectorError, setSelectorError] = useState(false);
  const [responding, setResponding] = useState(false);
  const form = action.content.kind === 'form' ? action.content.form : null;
  const [values, setValues] = useState<BotFormValues>(() => form ? initialBotInputValues(form.fields) : {});
  const [invalid, setInvalid] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const selectorId = action.content.kind === 'selector' ? action.content.selectorId : null;

  useEffect(() => {
    if (!selectorId) return undefined;
    let alive = true;
    session.client.sendRequest<{ selectors: unknown[] }>(MessageType.SELECTOR_LIST, { channelId: action.channelId }).then(result => {
      if (!alive) return;
      const found = (Array.isArray(result.selectors) ? result.selectors : []).map(entry => botSelectorPublicSchema.safeParse(entry))
        .flatMap(parsed => parsed.success ? [parsed.data] : []).find(entry => entry.id === selectorId);
      if (found) setSelector(found);
      else setSelectorError(true);
    }, () => { if (alive) setSelectorError(true); });
    const stop = session.events.on(`message.${MessageType.SELECTOR_SNAPSHOT}`, (payload: unknown) => {
      const parsed = botSelectorPublicSchema.safeParse(payload);
      if (alive && parsed.success && parsed.data.id === selectorId) setSelector(parsed.data);
    });
    return () => { alive = false; stop(); };
  }, [session, selectorId, action.channelId]);

  const respond = (value: string) => {
    if (!selector || responding) return;
    const binding = bindSession(session);
    setResponding(true);
    session.client.sendRequest<unknown>(MessageType.SELECTOR_RESPOND, { id: selector.id, value }).then(result => {
      const parsed = botSelectorPublicSchema.safeParse(result);
      if (binding.failure()) return;
      if (parsed.success) setSelector(parsed.data);
      else reportError(null, t('botSelector.responseFailed'));
    }, (error: unknown) => { if (!binding.failure()) reportError(error, t('botSelector.responseFailed')); })
      .finally(() => { if (!binding.failure()) setResponding(false); });
  };

  const submit = async () => {
    if (!form || pending) return;
    const parsed = validateBotFormValues(form, convertBotInputValues(form.fields, values));
    if (!parsed.success) {
      setInvalid(parsed.field);
      return reportError(null, parsed.field ? botInputError(form.fields, parsed.field, parsed.reason) : t('community.invalidResponse'));
    }
    const binding = bindSession(session);
    setPending(true);
    try {
      await session.client.sendRequest(MessageType.LIVE_ACTION_SUBMIT,
        { id: action.id, expectedRevision: action.revision, values: parsed.values, locale: getLanguage() });
      if (binding.failure()) return;
      reportSuccess(t('community.submitted'));
      onDone();
    } catch (error) {
      if (!binding.failure()) reportError(error, t('community.actionFailed'));
    } finally {
      if (!binding.failure()) setPending(false);
    }
  };

  if (selectorId) {
    if (selectorError) return <Text style={styles.description}>{t('community.changed')}</Text>;
    if (!selector) return <ActivityIndicator color={colors.accentPrimary} />;
    return (
      <View style={styles.selector}>
        <Text style={styles.selectorTitle}>{selector.title}</Text>
        <SelectorControls session={session} channelId={action.channelId} selector={selector} pending={responding} onRespond={respond} />
      </View>
    );
  }
  if (!form) return null;
  return (
    <>
      <BotFields session={session} fields={form.fields} values={values} disabled={pending} invalidField={invalid}
        imageChannelId={action.channelId} onChange={next => { setValues(next); setInvalid(undefined); }} />
      <Button label={form.submitLabel ?? t('common.confirm')} icon="send" busy={pending} onPress={() => void submit()} />
    </>
  );
}

/**
 * One live action, poll or form running in the server, opened from the list or
 * a banner. It follows the server's snapshots and leaves when the item ends.
 */
export function LiveItemScreen({ navigation, route }: ScreenProps<'LiveItem'>) {
  const { key, kind, id } = route.params;
  const session = monky.session(key);
  const snapshot = useCommunity(session);
  useBus(session?.bus, ['server.updated', 'server.roles_updated', 'server.members_updated']);
  const leave = useLeave(navigation);
  const action = kind === 'action' ? snapshot?.liveActions.find(entry => entry.id === id) : undefined;
  const poll = kind === 'poll' ? snapshot?.polls.find(entry => entry.id === id) : undefined;
  const form = kind === 'form' ? snapshot?.nativeForms.find(entry => entry.id === id) : undefined;
  const item = action ?? poll ?? form;
  const title = action?.title ?? poll?.question ?? form?.form.title ?? '';
  useLayoutEffect(() => {
    navigation.setOptions({ title: t(kind === 'poll' ? 'poll.liveAction' : kind === 'form' ? 'liveForm.kind' : 'community.liveActions') });
  });
  useEffect(() => {
    if (!session || (snapshot && !item)) leave();
  }, [session, snapshot, item, leave]);
  if (!session) return null;
  if (!snapshot || !item) return <View style={styles.screen}><ActivityIndicator style={styles.loading} color={colors.accentPrimary} /></View>;
  const manageable = canManageLiveItem(session.stores.server, item);
  const live = action ? { kind: 'action' as const, item: action } : poll ? { kind: 'poll' as const, item: poll }
    : form ? { kind: 'form' as const, item: form } : null;
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {action ? <Images session={session} urls={action.imageUrls} title={title} presentation={action.imagePresentation} /> : null}
      {poll ? <Images session={session} urls={poll.imageUrls} title={title} /> : null}
      {poll ? null : (
        <Header title={title} priv={item.audience.visibility === 'private'}
          description={action ? (action.content.kind === 'form' ? action.content.form.description ?? action.description : action.description)
            : form?.form.description} />
      )}
      {/* A new revision changes the questions: they start again from the new version. */}
      {action ? <ActionItem key={action.revision} session={session} action={action} onDone={leave} /> : null}
      {poll ? <PollItem session={session} poll={poll} /> : null}
      {form ? <FormItem key={form.revision} session={session} form={form} onDone={leave} /> : null}
      {manageable && live ? (
        <View style={styles.manage}>
          {form ? (
            <Button label={t('liveForm.viewResults', { count: form.responseCount })} icon="bar-chart" variant="secondary"
              onPress={() => navigation.navigate('FormResults', { key, formId: form.id })} />
          ) : null}
          <Button label={t('community.closeLiveAction')} icon="stop-circle" variant="danger"
            onPress={() => confirmCloseLiveItem(session, live)} />
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  loading: { marginTop: spacing.xl },
  content: { padding: spacing.lg, gap: spacing.lg },
  header: { gap: spacing.xs },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  title: { fontFamily: fonts.bold, fontSize: fontSize.title, color: colors.textPrimary },
  description: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  selector: { gap: spacing.xs },
  selectorTitle: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  manage: { gap: spacing.sm, marginTop: spacing.md },
});
