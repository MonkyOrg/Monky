import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RTCView } from 'react-native-webrtc';
import { browserScreenRefusal, resolveImageUrl, type ParticipantViewModel } from '@monky/client-core';
import type { NativeScreenFailure, NativeScreenSource } from '@monky/shared';
import type { MobileCall } from '../app/call/MobileCall';
import { MAIN_UNDER_BASELINE } from '../app/call/screenWatches';
import { cameraEffectEvents, cameraEffects } from '../app/cameraEffects';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { reportCameraError } from '../components/cameraFeedback';
import { reportError } from '../components/feedback';
import { MemberSheet } from '../components/MemberSheet';
import { ScreenViewers } from '../components/ScreenViewers';
import { Avatar, Button, Icon, type IconName } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { haptic } from '../app/haptics';
import { CallClock } from '../components/CallClock';
import { BotScreensNotice } from '../components/BotScreensNotice';
import { callDeviceIcon } from '../components/CallDevicePicker';
import { CallDeviceSheet } from '../components/CallDeviceSheet';
import { PushToTalkButton } from '../components/main/UserCard';
import { currentCallDevice } from '../app/call/callAudio';
import { audioDeviceLock, flipCameraLock, headphonesLock, microphoneLock } from '../app/call/voiceLocks';
import { preferenceEvents, preferences } from '../app/preferences';

/** react-native-webrtc's streams name themselves to the native video view through `toURL()`. */
export function streamUrl(stream: MediaStream | null | undefined): string | null {
  if (!stream || !('toURL' in stream) || typeof stream.toURL !== 'function') return null;
  const url: unknown = stream.toURL();
  return typeof url === 'string' ? url : null;
}

function liveVideo(stream: MediaStream | null | undefined): boolean {
  return !!stream?.getVideoTracks().some(track => track.readyState === 'live');
}

/** Someone in the call: their camera or picture. Pressed, it opens their card, with their volume and what can be done. */
function Tile({ name, avatar, speaking, muted, url, mirror, wide, onPress }: {
  name: string; avatar: string | null; speaking: boolean; muted: boolean; url: string | null; mirror?: boolean; wide: boolean; onPress: () => void;
}) {
  return (
    <Pressable style={[styles.tile, wide && styles.tileWide, speaking && styles.tileSpeaking]} accessibilityRole="button" accessibilityLabel={name}
      accessibilityHint={t('call.personOpen')} onPress={onPress}>
      {url ? <RTCView streamURL={url} style={styles.video} objectFit="cover" mirror={mirror} /> : <Avatar name={name} uri={avatar} size={64} />}
      <View style={styles.nameTag}>
        <Text style={styles.name} numberOfLines={1}>{name}</Text>
        {muted ? <Icon name="mic-off" size={14} color={colors.dangerText} /> : null}
      </View>
    </Pressable>
  );
}

/** Why a screen cannot be watched here, with the way out a phone has, as the web version explains it. */
function screenFailureText(reason: NativeScreenFailure, source: NativeScreenSource): string {
  const failure = t(`screenShare.nativeFailure.${reason}`);
  if (reason !== 'unsupported') return failure;
  switch (browserScreenRefusal(source.codec ?? 'h264', MAIN_UNDER_BASELINE)) {
    case 'unwatchable': return t('call.screenCannotWatch');
    case 'switch': return `${failure} ${t('call.screenCompatibleHint')}`;
    default: return failure;
  }
}

/** A screen someone shares in the room: watched on demand, as on the desktop. */
function ScreenTile({ call, publisher, name, source, onOpen }: {
  call: MobileCall; publisher: string; name: string; source: NativeScreenSource; onOpen: () => void;
}) {
  const { screens } = call;
  const status = screens.status(publisher, source.shareId);
  const watching = screens.isWatching(publisher, source.shareId);
  const url = status?.state === 'playing' ? streamUrl(status.stream) : null;
  const title = t('call.screenOf', { name });
  return (
    <View style={styles.screenTile}>
      {url ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${t('call.screenOpen')}`} onPress={onOpen} style={styles.video}>
          <RTCView streamURL={url} style={styles.video} objectFit="contain" />
        </Pressable>
      ) : (
        <View style={styles.screenIdle}>
          {watching ? <ActivityIndicator color={colors.accentPrimary} /> : <Icon name="screen-share" size={32} color={colors.textSecondary} />}
          {status?.state === 'unavailable' ? (
            <Text style={styles.screenNote} accessibilityRole="alert">{screenFailureText(status.reason, source)}</Text>
          ) : watching ? <Text style={styles.screenNote}>{t('call.screenConnecting')}</Text> : null}
          {watching ? null : (
            <Button
              label={status?.state === 'unavailable' ? t('call.screenRetry') : t('call.screenWatch')}
              icon="visibility"
              variant="secondary"
              onPress={() => screens.watch(publisher, source.shareId)}
            />
          )}
        </View>
      )}
      <View style={styles.screenBar}>
        <Text style={styles.name} numberOfLines={1}>{title}</Text>
        {source.audio ? <Icon name="volume-up" size={16} color={colors.textPrimary} /> : null}
        <View style={styles.screenEnd}><ScreenViewers call={call} publisher={publisher} shareId={source.shareId} /></View>
        {watching ? (
          <Pressable accessibilityRole="button" accessibilityLabel={t('call.screenStop')} hitSlop={8}
            onPress={() => screens.stop(publisher, source.shareId)} style={styles.screenStop}>
            <Icon name="close" size={18} color={colors.textPrimary} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/**
 * A control of the call. One this phone cannot use stays in place, looking disabled, and says why when
 * pressed (`unavailable`): never hidden, and never a touch that does nothing.
 */
function Control({ icon, label, onPress, active = false, danger = false, unavailable }: {
  icon: IconName; label: string; onPress: () => void; active?: boolean; danger?: boolean; unavailable?: string;
}) {
  const off = unavailable !== undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={unavailable}
      accessibilityState={{ disabled: off, selected: active }}
      onPress={unavailable === undefined ? () => { haptic(danger ? 'heavy' : 'impact'); onPress(); } : () => reportError(null, unavailable)}
      style={({ pressed }) => [styles.control, active && styles.controlActive, danger && styles.controlDanger,
        pressed && styles.controlPressed, off && styles.controlDisabled]}
    >
      <Icon name={icon} size={24} color={danger ? colors.textPrimary : active ? colors.dangerText : colors.textPrimary} />
    </Pressable>
  );
}

/** This phone's own screen while it shares it: what the room sees is the phone itself, so the tile only offers to stop. */
function OwnScreenTile({ call }: { call: MobileCall }) {
  const { shareId } = call.share;
  const me = call.session.stores.server.currentUser?.sessionId;
  return (
    <View style={styles.screenTile}>
      <View style={styles.screenIdle}>
        <Icon name="screen-share" size={32} color={colors.accentPrimary} />
        <Text style={styles.screenNote}>{t('call.screenSharing')}</Text>
        <Button label={t('call.screenShareStop')} icon="stop-screen-share" variant="secondary" onPress={() => call.share.stop()} />
      </View>
      {shareId && me ? (
        <View style={styles.screenBar}>
          <View style={styles.screenEnd}><ScreenViewers call={call} publisher={me} shareId={shareId} /></View>
        </View>
      ) : null}
    </View>
  );
}

/** The call in full: everyone's camera or picture, and every control of the call. */
export function CallScreen({ navigation }: ScreenProps<'Call'>) {
  useBus(monky.bus, ['call.changed']);
  useBus(monky.call?.session.bus, ['participants.updated', 'participants.speaking_changed']);
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  useBus(cameraEffectEvents, ['changed']);
  const call = monky.call;
  const [audioOpen, setAudioOpen] = useState(false);
  const [personId, setPersonId] = useState<string | null>(null);
  const channelName = call?.session.stores.server.getChannel(call.channelId)?.name ?? '';
  const camera = call?.camera ?? null;
  const preview = useMemo(() => camera ? new MediaStream([camera]) : null, [camera]);
  // The encoders a phone has do not change while it runs.
  const shareAvailability = useMemo(() => call?.share.availability() ?? 'available', [call]);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: channelName || t('call.title'),
      headerRight: call ? () => <View style={styles.clock}><CallClock session={call.session} channelId={call.channelId} /></View> : undefined,
    });
  });

  // The call ended while this screen was open.
  useEffect(() => {
    if (!call && navigation.canGoBack()) navigation.goBack();
  }, [call, navigation]);
  if (!call) return null;

  const { participants, server } = call.session.stores;
  const people = participants.getInVoiceChannel(call.channelId);
  const isMe = (participant: ParticipantViewModel) => server.isMySession(participant.user.sessionId ?? participant.user.id);
  const shares = people.filter(person => !isMe(person)).flatMap(person => (person.voiceState?.nativeScreenShares ?? []).map(source => ({
    publisher: person.user.sessionId ?? person.user.id, name: participants.displayName(person), source,
  })));
  const shareUnavailable = shareAvailability === 'ios' ? t('call.screenShareIos')
    : shareAvailability === 'encoder' ? t('call.screenShareEncoder') : undefined;
  const sharing = call.share.sharing;

  return (
    <SafeAreaView style={styles.screen} edges={['bottom', 'left', 'right']}>
      <FlatList
        data={people}
        numColumns={2}
        keyExtractor={participant => participant.user.sessionId ?? participant.user.id}
        contentContainerStyle={styles.grid}
        columnWrapperStyle={styles.row}
        ListFooterComponent={(
          <View style={styles.screens}>
            {sharing ? <OwnScreenTile call={call} /> : null}
            {shares.map(share => (
              <ScreenTile
                key={`${share.publisher}:${share.source.shareId}`}
                call={call}
                publisher={share.publisher}
                name={share.name}
                source={share.source}
                onOpen={() => navigation.navigate('Screen', { publisher: share.publisher, shareId: share.source.shareId })}
              />
            ))}
            <BotScreensNotice session={call.session} channelId={call.channelId} />
          </View>
        )}
        renderItem={({ item, index }) => {
          const mine = isMe(item);
          const state = item.voiceState;
          const muted = mine ? call.isMuted : !!(state?.isMuted || state?.serverMuted || state?.permissionMuted);
          const remote = !mine && state?.isCameraOn && liveVideo(item.remoteStream) ? streamUrl(item.remoteStream) : null;
          return (
            <Tile
              name={mine ? `${item.user.nickname} (${t('call.you')})` : participants.displayName(item)}
              avatar={resolveImageUrl(item.user.avatarUrl, call.session.client.getHttpBaseUrl())}
              onPress={() => setPersonId(item.user.id)}
              speaking={mine ? call.speaking : item.isSpeaking}
              muted={muted}
              wide={index > 0 && index % 2 === 0 && index === people.length - 1}
              url={mine ? streamUrl(preview) : remote}
              mirror={mine && call.facing === 'user' && !cameraEffects().choices?.settings.mirror}
            />
          );
        }}
      />
      {preferences().voice.inputMode === 'push_to_talk' ? <PushToTalkButton call={call} large /> : null}
      <View style={styles.controls}>
        <Control
          icon={call.isMuted ? 'mic-off' : 'mic'}
          label={call.switches.isMuted ? t('call.unmute') : t('call.mute')}
          active={call.isMuted}
          unavailable={microphoneLock(call)}
          onPress={() => call.setMuted(!call.switches.isMuted)}
        />
        <Control
          icon={call.isDeafened ? 'headset-off' : 'headset'}
          label={call.switches.isDeafened ? t('call.undeafen') : t('call.deafen')}
          active={call.isDeafened}
          unavailable={headphonesLock(call)}
          onPress={() => call.setDeafened(!call.switches.isDeafened)}
        />
        <Control
          icon={camera ? 'videocam' : 'videocam-off'}
          label={camera ? t('call.cameraOff') : t('call.cameraOn')}
          active={!camera}
          onPress={() => { call.setCamera(!camera).catch(reportCameraError); }}
        />
        <Control icon="flip-camera-android" label={t('call.flipCamera')} unavailable={flipCameraLock(call)}
          onPress={() => { call.flipCamera().catch(reportCameraError); }} />
        <Control icon="auto-awesome" label={t('cameraEffects.title')} onPress={() => navigation.navigate('CameraEffects')} />
        <Control
          icon={sharing ? 'stop-screen-share' : 'screen-share'}
          label={sharing ? t('call.screenShareStop') : t('call.screenShare')}
          unavailable={sharing ? undefined : shareUnavailable}
          onPress={() => {
            if (sharing) call.share.stop();
            else call.share.begin().catch((error: unknown) => reportError(error, t('call.screenShareFailed')));
          }}
        />
        <Control
          icon={callDeviceIcon(currentCallDevice(call.audio))}
          label={t('callAudio.title')}
          unavailable={audioDeviceLock(call)}
          onPress={() => setAudioOpen(true)}
        />
        <Control icon="library-music" label={t('main.openSoundboard')}
          onPress={() => navigation.navigate('Soundboard', { key: call.session.key })} />
        <Control icon="call-end" label={t('call.leave')} danger onPress={() => monky.leaveCall()} />
      </View>
      <MemberSheet session={call.session} member={people.find(person => person.user.id === personId)?.user ?? null} onClose={() => setPersonId(null)}
        onMessage={peer => navigation.navigate('Dm', { peer })} onEditProfile={() => navigation.navigate('Profile')}
        onBotSettings={botId => navigation.navigate('BotSettings', { key: call.session.key, botId })} />
      <CallDeviceSheet kind={audioOpen ? 'both' : null} call={call} onClose={() => setAudioOpen(false)} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  clock: { paddingHorizontal: spacing.md },
  grid: { padding: spacing.sm, gap: spacing.sm },
  row: { gap: spacing.sm },
  tile: {
    flex: 1, aspectRatio: 3 / 4, borderRadius: radius.lg, overflow: 'hidden', alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.bgCard, borderWidth: 2, borderColor: colors.borderColor,
  },
  // Alone in the last row: as tall as the pairs above, or it would push the shared screens out of sight.
  tileWide: { aspectRatio: 3 / 2 },
  tileSpeaking: { borderColor: colors.success },
  video: { ...StyleSheet.absoluteFill },
  screens: { gap: spacing.sm },
  screenTile: {
    aspectRatio: 16 / 9, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.bgCard,
    borderWidth: 1, borderColor: colors.borderColor,
  },
  screenIdle: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.lg },
  screenNote: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary, textAlign: 'center' },
  screenBar: {
    position: 'absolute', left: spacing.sm, right: spacing.sm, top: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.xs,
  },
  screenEnd: { marginLeft: 'auto' },
  screenStop: { padding: spacing.xs, borderRadius: radius.full, backgroundColor: translucent(colors.bgApp, 70) },
  nameTag: {
    position: 'absolute', left: spacing.sm, bottom: spacing.sm, right: spacing.sm, flexDirection: 'row', alignItems: 'center',
    gap: spacing.xs, alignSelf: 'flex-start',
  },
  name: {
    flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textPrimary,
    backgroundColor: translucent(colors.bgApp, 70), paddingHorizontal: spacing.xs, borderRadius: radius.sm, overflow: 'hidden',
  },
  controls: {
    // One row on a phone; a narrower screen wraps the controls instead of cutting them.
    flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-evenly', rowGap: spacing.sm,
    paddingVertical: spacing.md, paddingHorizontal: spacing.xs,
    backgroundColor: colors.bgPanel, borderTopWidth: 1, borderTopColor: colors.borderColor,
  },
  control: {
    width: 48, height: 48, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  controlActive: { backgroundColor: translucent(colors.danger, 15), borderColor: colors.danger },
  controlDanger: { backgroundColor: colors.danger, borderColor: colors.danger },
  controlPressed: { opacity: 0.7 },
  controlDisabled: { opacity: 0.4 },
});
