import { useEffect, useLayoutEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  LIMITS, PUBLIC_AUDIENCE, Permission, eventSaveSchema,
  type EventSave, type ResourceAudience, type ServerEventPublic,
} from '@monky/shared';
import {
  canCreateEvent, canManageEvent, eventImagePaths, eventInputTime, eventSchedule, eventScheduleProblemText, isActivityChannel,
  resolveImageUrl, saveCommunityEvent, todayCalendarValue,
} from '@monky/client-core';
import { pickImageData } from '../../app/communityImages';
import { useCommunity } from '../../app/community';
import { monky } from '../../app/monky';
import { bindSession, useLeave } from '../../app/serverAdmin';
import { Dropdown } from '../../components/bots/BotFields';
import { AudiencePicker, editableAudience, isAudienceValid } from '../../components/chat/AudiencePicker';
import { DateField, TimeField } from '../../components/DateTimeField';
import { reportError } from '../../components/feedback';
import { Button, ChoiceCards, Field, Icon, KeyboardScreen, PillChoices, Section } from '../../components/ui';
import { t } from '../../i18n';
import type { ScreenProps } from '../../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';

type Repeat = EventSave['repeat'];
type Place = 'channel' | 'external';
type ChannelKind = 'voice' | 'text';
/** A kept cover is its path on the server, a new one its data URL; both are what the server takes back. */
interface Cover { source: string; preview: string }

/**
 * Creates an event, or changes one, with what the desktop's wizard asks: where,
 * what, when (and how often), covers and who may see it. The same checks run
 * before anything leaves the phone.
 */
export function EventFormScreen({ navigation, route }: ScreenProps<'EventForm'>) {
  const { key, eventId } = route.params;
  const session = monky.session(key);
  const snapshot = useCommunity(session);
  const leave = useLeave(navigation);
  const existing: ServerEventPublic | undefined = eventId ? snapshot?.events.find(event => event.id === eventId) : undefined;
  const [ready, setReady] = useState(!eventId);
  const [place, setPlace] = useState<Place>('channel');
  const [channelKind, setChannelKind] = useState<ChannelKind>('voice');
  const [channelId, setChannelId] = useState<string | undefined>(undefined);
  const [label, setLabel] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startDate, setStartDate] = useState(todayCalendarValue());
  const [startTime, setStartTime] = useState('20:00');
  const [endDate, setEndDate] = useState(todayCalendarValue());
  const [endTime, setEndTime] = useState('21:00');
  const [repeat, setRepeat] = useState<Repeat>('none');
  const [covers, setCovers] = useState<Cover[]>([]);
  const [audience, setAudience] = useState<ResourceAudience>(PUBLIC_AUDIENCE);
  const [timeZone, setTimeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [saving, setSaving] = useState(false);

  // A new event starts in an hour; an edited one shows what is saved, once.
  useEffect(() => {
    if (!session || ready || (eventId && !existing)) return;
    const base = existing;
    const zone = base?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const startsAt = base?.startsAt ?? Date.now() + 3_600_000;
    const [sDate, sTime] = eventInputTime(startsAt, zone).split('T');
    const [eDate, eTime] = eventInputTime(base?.endsAt ?? startsAt + 3_600_000, zone).split('T');
    setTimeZone(zone);
    setStartDate(sDate); setStartTime(sTime); setEndDate(eDate); setEndTime(eTime);
    if (base) {
      setTitle(base.title);
      setDescription(base.description);
      setRepeat(base.repeat);
      setAudience(editableAudience(base.audience));
      setCovers(eventImagePaths(base).map(source => ({ source, preview: resolveImageUrl(source, session.client.getHttpBaseUrl()) ?? '' })));
      if (base.location.kind === 'external') {
        setPlace('external');
        setLabel(base.location.label);
      } else {
        setPlace('channel');
        setChannelKind(base.location.kind);
        setChannelId(base.location.channelId);
      }
    }
    setReady(true);
  }, [session, ready, eventId, existing]);
  useEffect(() => {
    if (!eventId) {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const [sDate, sTime] = eventInputTime(Date.now() + 3_600_000, zone).split('T');
      const [eDate, eTime] = eventInputTime(Date.now() + 7_200_000, zone).split('T');
      setStartDate(sDate); setStartTime(sTime); setEndDate(eDate); setEndTime(eTime);
    }
  }, [eventId]);
  useLayoutEffect(() => { navigation.setOptions({ title: t(eventId ? 'community.edit' : 'community.newEvent') }); });
  useEffect(() => {
    if (!session) leave();
    else if (eventId && snapshot && !existing) leave();
  }, [session, eventId, snapshot, existing, leave]);
  if (!session) return null;

  const { server } = session.stores;
  const allowed = existing ? canManageEvent(server, existing) : canCreateEvent(server);
  const channels = (server.serverDetails?.channels ?? []).filter(channel => isActivityChannel(channel)
    && channel.type === (channelKind === 'voice' ? 'VOICE' : 'TEXT')
    && ((existing && existing.location.kind !== 'external' && existing.location.channelId === channel.id && allowed)
      || server.hasPermission(Permission.MANAGE_EVENTS, channel.id)));
  const chosen = channels.find(channel => channel.id === channelId);

  const addCover = async () => {
    const data = await pickImageData();
    if (data) setCovers(current => [...current, { source: data, preview: data }].slice(0, LIMITS.MAX_LIVE_ACTION_IMAGES));
  };

  const save = async () => {
    if (saving || !allowed) return;
    const location: EventSave['location'] | null = place === 'external'
      ? label.trim() ? { kind: 'external', label: label.trim() } : null
      : chosen ? { kind: channelKind, channelId: chosen.id } : null;
    if (!location) return reportError(null, t(place === 'external' ? 'community.locationRequired' : 'community.selectChannel'));
    const schedule = eventSchedule({ title, timeZone, starts: `${startDate}T${startTime}`, endDate, endTime, isNew: !existing });
    if (!schedule.ok) return reportError(null, eventScheduleProblemText(schedule.problem));
    if (!isAudienceValid(audience)) return reportError(null, t('audience.empty'));
    const draft: EventSave = {
      ...(existing ? { id: existing.id, expectedRevision: existing.revision } : {}),
      title: title.trim(), description, location, startsAt: schedule.startsAt, endsAt: schedule.endsAt, repeat, timeZone, audience,
      imageSources: covers.map(cover => cover.source),
    };
    if (!eventSaveSchema.safeParse(draft).success) return reportError(null, t('community.scheduleInvalid'));
    const binding = bindSession(session);
    setSaving(true);
    try {
      await saveCommunityEvent(session.client, draft);
      if (!binding.failure()) leave();
    } catch (error) {
      if (!binding.failure()) reportError(error, t('community.actionFailed'));
    } finally {
      if (!binding.failure()) setSaving(false);
    }
  };

  return (
    <KeyboardScreen style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Section icon="place" title={t('community.locationTitle')} description={t('community.locationHint')}>
          <ChoiceCards value={place} onChange={setPlace} options={[
            { value: 'channel', label: t('community.channel'), description: t('community.channelHint'), icon: 'forum' },
            { value: 'external', label: t('community.external'), description: t('community.externalHint'), icon: 'place' },
          ]} />
          {place === 'channel' ? (
            <>
              <PillChoices label={t('community.channelType')} value={channelKind} onChange={kind => { setChannelKind(kind); setChannelId(undefined); }}
                options={[{ value: 'voice', label: t('community.voice') }, { value: 'text', label: t('community.text') }]} />
              <Dropdown label={t('community.selectChannel')} placeholder={t('community.selectChannel')} value={chosen?.id} required invalid={false}
                disabled={saving} choices={channels.map(channel => ({ value: channel.id, label: channel.name }))} onValue={setChannelId} />
              {channels.length === 0 ? <Text style={styles.hint}>{t('community.noChannels')}</Text> : null}
              <Text style={styles.hint}>{t('community.privateHint')}</Text>
            </>
          ) : (
            <Field label={t('community.externalLabel')} value={label} onChangeText={setLabel} maxLength={500}
              placeholder={t('community.externalPlaceholder')} />
          )}
        </Section>
        <Section icon="event" title={t('community.detailsTitle')} description={t('community.detailsHint')}>
          <Field label={t('community.title')} value={title} onChangeText={setTitle} maxLength={100} />
          <View style={styles.row}>
            <View style={styles.half}><DateField label={t('community.startDate')} value={startDate} onChange={setStartDate}
              disabled={existing?.status === 'active'} /></View>
            <View style={styles.half}><TimeField label={t('community.startTime')} value={startTime} onChange={setStartTime}
              disabled={existing?.status === 'active'} /></View>
          </View>
          <View style={styles.row}>
            <View style={styles.half}><DateField label={t('community.endDate')} value={endDate} onChange={setEndDate} /></View>
            <View style={styles.half}><TimeField label={t('community.endTime')} value={endTime} onChange={setEndTime} /></View>
          </View>
          <Text style={styles.hint}>{`${t('community.timeZone')}: ${timeZone}`}</Text>
          <PillChoices label={t('community.repeat')} value={repeat} onChange={setRepeat} options={(['none', 'daily', 'weekly', 'monthly'] as const)
            .map(value => ({ value, label: t(`community.${value}`) }))} />
          <Field label={t('community.description')} value={description} onChangeText={setDescription} maxLength={4000} multiline />
        </Section>
        <Section icon="image" title={t('community.coverLabel')} description={t('community.coverHint')}>
          <View style={styles.covers}>
            {covers.map((cover, index) => (
              <View key={`${index}-${cover.source.slice(0, 40)}`} style={styles.cover}>
                <Image source={{ uri: cover.preview }} style={styles.coverImage} accessibilityIgnoresInvertColors />
                <Pressable accessibilityRole="button" accessibilityLabel={t('community.removeImage')} hitSlop={6}
                  onPress={() => setCovers(current => current.filter((_, at) => at !== index))} style={styles.coverRemove}>
                  <Icon name="close" size={16} color={colors.textPrimary} />
                </Pressable>
              </View>
            ))}
          </View>
          <Button label={`${t('community.chooseImage')} (${covers.length}/${LIMITS.MAX_LIVE_ACTION_IMAGES})`} icon="add-photo-alternate"
            variant="secondary" disabled={saving || covers.length >= LIMITS.MAX_LIVE_ACTION_IMAGES} onPress={() => void addCover()} />
        </Section>
        <AudiencePicker server={server} value={audience} onChange={setAudience} disabled={saving} />
        <Button label={t(eventId ? 'common.save' : 'community.newEvent')} icon="check" busy={saving} disabled={!allowed || !ready}
          onPress={() => void save()} />
      </ScrollView>
    </KeyboardScreen>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  content: { padding: spacing.lg, gap: spacing.xl },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  row: { flexDirection: 'row', gap: spacing.sm },
  half: { flex: 1 },
  covers: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  cover: { width: 150, aspectRatio: 5 / 2, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.bgCard },
  coverImage: { width: '100%', height: '100%' },
  coverRemove: {
    position: 'absolute', top: 4, right: 4, width: 24, height: 24, borderRadius: radius.full,
    alignItems: 'center', justifyContent: 'center', backgroundColor: translucent(colors.bgApp, 80),
  },
});
