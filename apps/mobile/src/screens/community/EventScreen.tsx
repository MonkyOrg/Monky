import * as Clipboard from 'expo-clipboard';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  MessageType, ProtocolErrorCode, eventInterestedListResultSchema,
  type EventControl, type EventInterestedListResult, type ServerEventPublic,
} from '@monky/shared';
import {
  ProtocolRequestError, canManageEvent, eventLocationName, eventManagementActions, fetchCommunityEvent, resolveImageUrl,
  type EventManagementAction,
} from '@monky/client-core';
import { serverLink, useCommunity } from '../../app/community';
import { monky } from '../../app/monky';
import { bindSession } from '../../app/serverAdmin';
import { useBus } from '../../app/useBus';
import { LOCATION_ICONS, PrivateBadge, eventImageUrls, eventWhen } from '../../components/community/EventCard';
import { reportError, reportSuccess } from '../../components/feedback';
import { ImageCarousel } from '../../components/ImageCarousel';
import { MediaViewer } from '../../components/MediaViewer';
import { Sheet, SheetAction } from '../../components/Sheet';
import { Avatar, Button, Icon, PillChoices, type IconName } from '../../components/ui';
import { t, type TranslationKey } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing } from '../../theme';

const ACTION_LABELS: Record<EventManagementAction, TranslationKey> = {
  start: 'community.start', edit: 'community.edit', cancel: 'community.cancelEvent', end: 'community.end', delete: 'community.delete',
};
const ACTION_ICONS: Record<EventManagementAction, IconName> = {
  start: 'play-arrow', edit: 'edit', cancel: 'event-busy', end: 'stop-circle', delete: 'delete',
};
const CONFIRMS: Partial<Record<EventManagementAction, TranslationKey>> = {
  start: 'community.startHint', end: 'community.confirmEnd', cancel: 'community.confirmCancel', delete: 'community.confirmDelete',
};

function refused(error: unknown): boolean {
  return error instanceof ProtocolRequestError && error.code === ProtocolErrorCode.PERMISSION_DENIED;
}

/**
 * One event, as its desktop dialog shows it: covers, when and where, who made it
 * and who cares, with what this person may do now, from showing interest to
 * joining it or managing it.
 */
export function EventScreen({ navigation, route }: ScreenProps<'Event'>) {
  const { key, eventId } = route.params;
  const session = monky.session(key);
  const snapshot = useCommunity(session);
  useBus(session?.bus, ['server.updated', 'server.roles_updated', 'server.members_updated']);
  const [fetched, setFetched] = useState<ServerEventPublic | null>(null);
  const [tab, setTab] = useState<'details' | 'interested'>('details');
  const [members, setMembers] = useState<EventInterestedListResult['users']>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [viewer, setViewer] = useState<number | null>(null);
  const generation = useRef(0);

  const live = snapshot?.events.find(event => event.id === eventId);
  const event = live ?? fetched;

  // An event the snapshot does not carry (history, a link) is asked for; one the server refuses leaves.
  useEffect(() => {
    if (!session || live || !snapshot) return;
    const binding = bindSession(session);
    fetchCommunityEvent(session.client, eventId).then(result => { if (!binding.failure()) setFetched(result); }, (error: unknown) => {
      if (binding.failure()) return;
      reportError(null, refused(error) ? t('community.eventUnavailable') : t('community.eventLoadError'));
      navigation.goBack();
    });
  }, [session, eventId, live, snapshot, navigation]);
  useEffect(() => { if (!session || (snapshot && !snapshot.settings.eventsEnabled)) navigation.goBack(); }, [session, snapshot, navigation]);
  useLayoutEffect(() => { navigation.setOptions({ title: event?.title ?? t('community.details') }); });

  const loadMembers = async (reset: boolean) => {
    if (!session || !event) return;
    const current = ++generation.current;
    const binding = bindSession(session);
    setLoadingMembers(true);
    try {
      const result = eventInterestedListResultSchema.parse(await session.client.sendRequest<unknown>(MessageType.EVENT_GET_INTERESTED,
        { id: event.id, ...(!reset && cursor ? { cursor } : {}), limit: 50 }));
      if (binding.failure() || current !== generation.current) return;
      if (result.id !== event.id) throw new Error(t('community.changed'));
      setMembers(previous => [...new Map([...(reset ? [] : previous), ...result.users].map(member => [member.id, member])).values()]);
      setCursor(result.nextCursor);
    } catch {
      if (!binding.failure() && current === generation.current) reportError(null, t('community.interestedLoadError'));
    } finally {
      if (current === generation.current) setLoadingMembers(false);
    }
  };
  // The list follows the count: someone marking interest elsewhere shows up here.
  const interestedCount = event?.interestedCount;
  useEffect(() => {
    if (tab === 'interested') void loadMembers(true);
  }, [tab, interestedCount]);

  if (!session || !event) {
    return <View style={[styles.screen, styles.center]}><ActivityIndicator color={colors.accentPrimary} /></View>;
  }
  const { server } = session.stores;
  const manageable = canManageEvent(server, event);
  const images = eventImageUrls(session, event);
  const place = eventLocationName(server, event);
  const creator = server.knownMembers.get(event.creatorUserId)?.nickname;

  const run = (work: () => Promise<unknown>) => {
    if (busy) return;
    const binding = bindSession(session);
    setBusy(true);
    work().catch((error: unknown) => { if (!binding.failure()) reportError(error, t('community.actionFailed')); })
      .finally(() => { if (!binding.failure()) setBusy(false); });
  };
  const toggleInterest = () => run(() => session.client.sendRequest(MessageType.EVENT_INTEREST, { id: event.id, interested: !event.interested }));
  const control = (action: EventManagementAction) => {
    setMenu(false);
    if (action === 'edit') {
      navigation.navigate('EventForm', { key, eventId: event.id });
      return;
    }
    const send = () => run(async () => {
      const payload: EventControl = { id: event.id, expectedRevision: event.revision, action };
      await session.client.sendRequest(MessageType.EVENT_CONTROL, payload);
      if (action === 'delete') navigation.goBack();
    });
    const confirm = CONFIRMS[action];
    if (!confirm) return send();
    Alert.alert(t(ACTION_LABELS[action]), t(confirm), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t(ACTION_LABELS[action]), style: action === 'start' ? 'default' : 'destructive', onPress: send },
    ]);
  };
  const join = () => {
    if (event.location.kind === 'voice') {
      const channelId = event.location.channelId;
      run(async () => {
        await monky.joinVoice(key, channelId);
        navigation.navigate('Call');
      });
    } else if (event.location.kind === 'text') {
      if (!server.getChannel(event.location.channelId)) return reportError(null, t('community.changed'));
      navigation.navigate('Chat', { key, channelId: event.location.channelId });
    }
  };
  const copyLink = () => {
    setMenu(false);
    void Clipboard.setStringAsync(serverLink(session, { eventId: event.id }))
      .then(() => reportSuccess(t('community.linkCopied')), () => reportError(null, t('community.copyFailed')));
  };

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        {images.length ? <ImageCarousel urls={images} label={event.title} onOpen={setViewer} /> : null}
        <View style={styles.meta}>
          <Icon name="event" size={18} color={event.status === 'active' ? colors.success : colors.accentPrimary} />
          <Text style={[styles.when, event.status === 'active' && styles.live]}>{eventWhen(event)}</Text>
          {event.audience.visibility === 'private' ? <PrivateBadge /> : null}
        </View>
        <Text style={styles.title}>{event.title}</Text>
        <View style={styles.actions}>
          {event.status === 'scheduled' ? (
            <Button label={t(event.interested ? 'community.notInterested' : 'community.interested')} icon={event.interested ? 'star' : 'star-outline'}
              variant={event.interested ? 'primary' : 'secondary'} disabled={busy} onPress={toggleInterest} style={styles.action} />
          ) : null}
          {event.status === 'active' && event.location.kind !== 'external' ? (
            <Button label={t(event.location.kind === 'voice' ? 'community.join' : 'community.openChannel')} icon={LOCATION_ICONS[event.location.kind]}
              busy={busy} onPress={join} style={styles.action} />
          ) : null}
          {manageable && event.status === 'scheduled' ? (
            <Button label={t('community.start')} icon="play-arrow" variant="secondary" disabled={busy} onPress={() => control('start')} style={styles.action} />
          ) : null}
          <Button label={t('common.moreOptions')} icon="more-horiz" variant="ghost" onPress={() => setMenu(true)} />
        </View>
        <PillChoices label={t('community.details')} value={tab} onChange={setTab} options={[
          { value: 'details', label: t('community.details') },
          { value: 'interested', label: t('community.interestedCount', { count: event.interestedCount }) },
        ]} />
        {tab === 'details' ? (
          <View style={styles.facts}>
            <Fact icon="dns" text={server.serverDetails?.name ?? ''} />
            <Fact icon={LOCATION_ICONS[event.location.kind]} text={place} />
            <Fact icon="group" text={t('community.interestedCount', { count: event.interestedCount })} />
            {creator ? <Fact icon="person" text={t('community.createdBy', { name: creator })} /> : null}
            {event.repeat !== 'none' ? <Fact icon="repeat" text={t(`community.${event.repeat}`)} /> : null}
            {event.description ? <Text style={styles.description} selectable>{event.description}</Text> : null}
          </View>
        ) : (
          <View style={styles.facts}>
            {members.map(member => (
              <View key={member.id} style={styles.member}>
                <Avatar name={member.nickname} uri={resolveImageUrl(member.avatarUrl, session.client.getHttpBaseUrl())} size={32} />
                <Text style={styles.memberName} numberOfLines={1}>{member.nickname}</Text>
              </View>
            ))}
            {loadingMembers ? <ActivityIndicator color={colors.accentPrimary} /> : null}
            {!loadingMembers && !members.length ? <Text style={styles.description}>{t('community.noInterested')}</Text> : null}
            {!loadingMembers && cursor ? <Button label={t('community.loadMore')} variant="secondary" onPress={() => void loadMembers(false)} /> : null}
          </View>
        )}
      </ScrollView>
      <Sheet visible={menu} onClose={() => setMenu(false)} title={event.title}>
        {manageable ? eventManagementActions(event.status).filter(action => action !== 'start').map(action => (
          <SheetAction key={action} icon={ACTION_ICONS[action]} label={t(ACTION_LABELS[action])}
            danger={action === 'cancel' || action === 'delete' || action === 'end'} onPress={() => control(action)} />
        )) : null}
        {event.status === 'active' ? (
          <SheetAction icon={event.interested ? 'star' : 'star-outline'} label={t(event.interested ? 'community.notInterested' : 'community.interested')}
            onPress={() => { setMenu(false); toggleInterest(); }} />
        ) : null}
        <SheetAction icon="link" label={t('community.copyLink')} onPress={copyLink} />
        <SheetAction icon="event-available" label={t(event.repeat !== 'none' ? 'community.exportSeries' : 'community.exportCalendar')}
          onPress={() => undefined} disabledReason={t('desktopOnly.panelNotice', { feature: t('community.exportCalendar') })} />
      </Sheet>
      <MediaViewer items={images.map((url, index) => ({ key: `${event.id}-${index}`, kind: 'image', url, name: event.title, mime: 'image/png', caption: event.title }))}
        index={viewer} onClose={() => setViewer(null)} />
    </View>
  );
}

function Fact({ icon, text }: { icon: IconName; text: string }) {
  return (
    <View style={styles.fact}>
      <Icon name={icon} size={18} color={colors.textMuted} />
      <Text style={styles.factText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  center: { alignItems: 'center', justifyContent: 'center' },
  content: { padding: spacing.lg, gap: spacing.md },
  meta: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  when: { fontFamily: fonts.semibold, fontSize: fontSize.md, color: colors.accentPrimary },
  live: { color: colors.success },
  title: { fontFamily: fonts.bold, fontSize: fontSize.display, color: colors.textPrimary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  action: { flexGrow: 1 },
  facts: { gap: spacing.sm },
  fact: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  factText: { flex: 1, fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  description: { fontFamily: fonts.regular, fontSize: fontSize.lg, color: colors.textPrimary, lineHeight: 21 },
  member: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.md },
  memberName: { flex: 1, fontFamily: fonts.medium, fontSize: fontSize.lg, color: colors.textPrimary },
});
