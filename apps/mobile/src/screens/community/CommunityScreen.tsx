import { useEffect, useLayoutEffect, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  EVENT_HISTORY_PAGE_SIZE, MessageType, Permission, eventHistoryResultSchema,
  type EventHistoryCursor, type LiveAction, type NativeLiveForm, type NativePoll, type ServerEventPublic,
} from '@monky/shared';
import { canCreateEvent, canCreateLiveAction, canManageLiveItem, liveActionChannels, resolveImageUrl } from '@monky/client-core';
import { useCommunity } from '../../app/community';
import { monky, type MobileSession } from '../../app/monky';
import { bindSession } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { Dropdown } from '../../components/bots/BotFields';
import { PollWizard } from '../../components/chat/PollWizard';
import { EventCard, PrivateBadge } from '../../components/community/EventCard';
import { reportError, reportSuccess } from '../../components/feedback';
import { Sheet, SheetAction } from '../../components/Sheet';
import { Button, Card, ChoiceCards, Icon, PillChoices, Toggle } from '../../components/ui';
import { t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

type Tab = 'events' | 'live';
type LiveItem =
  | { kind: 'action'; item: LiveAction }
  | { kind: 'poll'; item: NativePoll }
  | { kind: 'form'; item: NativeLiveForm };

/** Ends a live action, poll or form for everyone, after asking. */
export function confirmCloseLiveItem(session: MobileSession, live: LiveItem, onClosed?: () => void): void {
  Alert.alert(t('community.closeLiveAction'), t('community.confirmCloseLiveAction'), [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('community.closeLiveAction'), style: 'destructive', onPress: () => {
      const binding = bindSession(session);
      const type = live.kind === 'action' ? MessageType.LIVE_ACTION_CLOSE : live.kind === 'poll' ? MessageType.POLL_CLOSE : MessageType.NATIVE_FORM_CLOSE;
      session.client.sendRequest(type, { id: live.item.id }).then(() => {
        if (binding.failure()) return;
        reportSuccess(t('community.liveActionClosed'));
        onClosed?.();
      }, (error: unknown) => { if (!binding.failure()) reportError(error, t('community.actionFailed')); });
    } },
  ]);
}

/**
 * The server's events and live actions, as the desktop's sidebar opens them:
 * the events with the ended ones on request, and the live actions, polls and
 * forms running now, each with what this person may start or close.
 */
export function CommunityScreen({ navigation, route }: ScreenProps<'Community'>) {
  const { key } = route.params;
  const session = monky.session(key);
  const snapshot = useCommunity(session);
  useBus(session?.bus, ['server.updated', 'server.roles_updated']);
  const [tab, setTab] = useState<Tab>(route.params.tab ?? 'events');
  const [history, setHistory] = useState(false);
  const [past, setPast] = useState<ServerEventPublic[]>([]);
  const [cursor, setCursor] = useState<EventHistoryCursor | null>(null);
  const [loadingPast, setLoadingPast] = useState(false);
  const [menu, setMenu] = useState<LiveItem | null>(null);
  const [creating, setCreating] = useState(false);
  const [channelId, setChannelId] = useState<string | undefined>(undefined);
  const [pollFor, setPollFor] = useState<string | null>(null);
  const [createType, setCreateType] = useState<'poll' | 'form' | ''>('');

  useLayoutEffect(() => { navigation.setOptions({ title: t('community.eventsAndLiveActions') }); });
  useEffect(() => { if (!session) navigation.goBack(); }, [session, navigation]);

  const loadPast = async (after: EventHistoryCursor | null) => {
    if (!session || loadingPast) return;
    const binding = bindSession(session);
    setLoadingPast(true);
    try {
      const result = eventHistoryResultSchema.parse(await session.client.sendRequest<unknown>(MessageType.EVENT_HISTORY_GET,
        { ...(after ? { after } : {}), limit: EVENT_HISTORY_PAGE_SIZE }));
      if (binding.failure()) return;
      setPast(current => after ? [...current, ...result.events.filter(event => !current.some(entry => entry.id === event.id))] : result.events);
      setCursor(result.nextCursor);
    } catch (error) {
      if (!binding.failure()) reportError(error, t('community.historyLoadError'));
    } finally {
      if (!binding.failure()) setLoadingPast(false);
    }
  };

  if (!session) return null;
  const { server } = session.stores;
  const features = server.serverDetails?.protocol?.features ?? [];
  const enabled = snapshot?.settings.eventsEnabled ?? false;
  const current = snapshot?.events ?? [];
  const events = [...current, ...(history ? past.filter(event => !current.some(entry => entry.id === event.id)) : [])];
  const items: LiveItem[] = [
    ...(snapshot?.liveActions ?? []).map((item): LiveItem => ({ kind: 'action', item })),
    ...(snapshot?.polls ?? []).map((item): LiveItem => ({ kind: 'poll', item })),
    ...(snapshot?.nativeForms ?? []).map((item): LiveItem => ({ kind: 'form', item })),
  ];
  const channels = liveActionChannels(server);
  const chosenChannel = channelId && channels.some(channel => channel.id === channelId) ? channelId : channels[0]?.id;
  const canPoll = !!chosenChannel && features.includes('native-polls') && server.hasPermission(Permission.SEND_MESSAGES, chosenChannel);
  const canForm = !!chosenChannel && features.includes('native-live-forms');
  const channelName = (id: string) => server.getChannel(id)?.name ?? '';
  const open = (live: LiveItem) => navigation.navigate('LiveItem', { key, kind: live.kind, id: live.item.id });

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <PillChoices label={t('community.eventsAndLiveActions')} value={tab} onChange={setTab} options={[
          { value: 'events', label: t('community.events') },
          { value: 'live', label: t('community.liveActions') },
        ]} />
        {!snapshot ? (
          session.community.error ? (
            <View style={styles.center}>
              <Text style={styles.empty}>{t('community.loadError')}</Text>
              <Button label={t('community.retry')} variant="secondary" onPress={() => void session.community.load()} />
            </View>
          ) : <ActivityIndicator color={colors.accentPrimary} />
        ) : tab === 'events' ? (
          <>
            {!enabled ? <Text style={styles.empty}>{t('poll.liveActionsDisabled')}</Text> : null}
            {enabled ? (
              <Button label={t('community.newEvent')} icon="add" disabled={!canCreateEvent(server)}
                onPress={() => navigation.navigate('EventForm', { key })} />
            ) : null}
            {enabled && !canCreateEvent(server) ? <Text style={styles.empty}>{t('community.createEventPermission')}</Text> : null}
            {enabled ? (
              <>
                <Text style={styles.heading}>{t(events.length === 1 ? 'community.oneEvent' : 'community.eventCount', { count: events.length })}</Text>
                {events.length === 0 && !loadingPast ? (
                  <View style={styles.center}>
                    <Icon name="event" size={40} color={colors.textMuted} />
                    <Text style={styles.emptyTitle}>{t('community.emptyEvents')}</Text>
                    <Text style={styles.empty}>{t('community.emptyHint')}</Text>
                  </View>
                ) : null}
                {events.map(event => (
                  <EventCard key={event.id} session={session} event={event}
                    onPress={() => navigation.navigate('Event', { key, eventId: event.id })} />
                ))}
                {history && (loadingPast || cursor) ? (
                  loadingPast ? <ActivityIndicator color={colors.accentPrimary} />
                    : <Button label={t('community.loadMore')} variant="secondary" onPress={() => void loadPast(cursor)} />
                ) : null}
                <Card title={t('community.history')}>
                  <Toggle value={history} label={t('community.history')}
                    disabled={!features.includes('event-history-cursor')}
                    onChange={value => {
                      setHistory(value);
                      if (value) void loadPast(null);
                      else { setPast([]); setCursor(null); }
                    }} />
                </Card>
              </>
            ) : null}
          </>
        ) : (
          <>
            <Button label={t('liveAction.create')} icon="add" disabled={!canCreateLiveAction(server) || !enabled}
              onPress={() => setCreating(true)} />
            {!enabled ? <Text style={styles.empty}>{t('poll.liveActionsDisabled')}</Text>
              : !canCreateLiveAction(server) ? <Text style={styles.empty}>{t('poll.liveActionPermission')}</Text> : null}
            <Text style={styles.heading}>{t(items.length === 1 ? 'community.oneLiveAction' : 'community.liveActionCount', { count: items.length })}</Text>
            {items.length === 0 ? (
              <View style={styles.center}>
                <Icon name="bolt" size={40} color={colors.textMuted} />
                <Text style={styles.emptyTitle}>{t('community.emptyActions')}</Text>
                <Text style={styles.empty}>{t('community.emptyActionsHint')}</Text>
              </View>
            ) : null}
            {items.map(live => {
              const image = live.kind === 'action' || live.kind === 'poll' ? live.item.imageUrls[0] : undefined;
              const title = live.kind === 'poll' ? live.item.question : live.kind === 'form' ? live.item.form.title : live.item.title;
              const summary = live.kind === 'poll'
                ? t(live.item.totalVotes === 1 ? 'poll.oneVote' : 'poll.voteCount', { count: live.item.totalVotes })
                : live.kind === 'form' ? live.item.form.description ?? t('liveForm.noDescription') : live.item.description;
              const kind = live.kind === 'poll' ? t('poll.liveAction') : live.kind === 'form' ? t('liveForm.kind') : t('community.liveActions');
              const manageable = canManageLiveItem(server, live.item);
              return (
                <Pressable key={`${live.kind}:${live.item.id}`} accessibilityRole="button" accessibilityLabel={`${kind}, ${title}`}
                  onPress={() => open(live)} onLongPress={manageable ? () => setMenu(live) : undefined}
                  style={({ pressed }) => [styles.live, pressed && styles.pressed]}>
                  {image ? <Image source={{ uri: resolveImageUrl(image, session.client.getHttpBaseUrl()) ?? undefined }} style={styles.liveImage}
                    accessibilityIgnoresInvertColors /> : null}
                  <View style={styles.liveBody}>
                    <View style={styles.liveMeta}>
                      <View style={styles.dot} />
                      <Text style={styles.liveKind}>{kind}</Text>
                      {live.item.audience.visibility === 'private' ? <PrivateBadge /> : null}
                    </View>
                    <Text style={styles.liveTitle} numberOfLines={2}>{title}</Text>
                    <Text style={styles.liveSummary} numberOfLines={2}>{summary}</Text>
                    <View style={styles.liveMeta}>
                      <Icon name="tag" size={14} color={colors.textMuted} />
                      <Text style={styles.liveSummary}>{channelName(live.item.channelId)}</Text>
                    </View>
                  </View>
                  {manageable ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={t('common.moreOptions')} hitSlop={8} onPress={() => setMenu(live)}>
                      <Icon name="more-horiz" size={22} />
                    </Pressable>
                  ) : null}
                </Pressable>
              );
            })}
          </>
        )}
      </ScrollView>
      <Sheet visible={!!menu} onClose={() => setMenu(null)} title={menu ? menu.kind === 'poll' ? menu.item.question : menu.kind === 'form' ? menu.item.form.title : menu.item.title : ''}>
        {menu?.kind === 'form' ? (
          <SheetAction icon="bar-chart" label={t('liveForm.viewResults', { count: menu.item.responseCount })}
            onPress={() => { const id = menu.item.id; setMenu(null); navigation.navigate('FormResults', { key, formId: id }); }} />
        ) : null}
        {menu ? (
          <SheetAction icon="stop-circle" danger label={t('community.closeLiveAction')}
            onPress={() => { const live = menu; setMenu(null); confirmCloseLiveItem(session, live); }} />
        ) : null}
      </Sheet>
      <Sheet visible={creating} onClose={() => setCreating(false)} title={t('liveAction.create')}>
        <View style={styles.create}>
          <Text style={styles.empty}>{t('liveAction.createHint')}</Text>
          {channels.length ? (
            <Dropdown label={t('liveAction.channel')} placeholder={t('community.selectChannel')} value={chosenChannel} required invalid={false}
              disabled={false} choices={channels.map(channel => ({ value: channel.id, label: channel.name }))} onValue={setChannelId} />
          ) : <Text style={styles.empty}>{t('liveAction.noChannels')}</Text>}
          <ChoiceCards value={createType} onChange={type => {
            if (!chosenChannel) return;
            setCreateType('');
            setCreating(false);
            if (type === 'poll') setPollFor(chosenChannel);
            else if (type === 'form') navigation.navigate('LiveFormCreate', { key, channelId: chosenChannel });
          }} options={[
            { value: 'poll', label: t('liveAction.poll'), description: canPoll ? t('liveAction.pollHint') : t('chat.featureUpdateRequired'),
              icon: 'poll', disabled: !canPoll },
            { value: 'form', label: t('liveAction.form'), description: canForm ? t('liveAction.formHint') : t('chat.featureUpdateRequired'),
              icon: 'dynamic-form', disabled: !canForm },
          ]} />
        </View>
      </Sheet>
      {pollFor ? (
        <PollWizard session={session} channelId={pollFor} visible liveAction onClose={() => setPollFor(null)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.md },
  center: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xl },
  heading: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary },
  emptyTitle: { fontFamily: fonts.semibold, fontSize: fontSize.title, color: colors.textPrimary, textAlign: 'center' },
  empty: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary, textAlign: 'center' },
  live: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md,
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  pressed: { backgroundColor: colors.bgCardHover },
  liveImage: { width: 64, height: 64, borderRadius: radius.md },
  liveBody: { flex: 1, gap: 2 },
  liveMeta: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  dot: { width: 8, height: 8, borderRadius: radius.full, backgroundColor: colors.danger },
  liveKind: { fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.dangerText, textTransform: 'uppercase' },
  liveTitle: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  liveSummary: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  create: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
});
