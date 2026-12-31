import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RTCView } from 'react-native-webrtc';
import { afkChannelIdOf, browserScreenRefusal, resolveImageUrl, type AudioMuteState, type ParticipantViewModel } from '@monky/client-core';
import type { NativeScreenFailure, NativeScreenSource } from '@monky/shared';
import type { MobileCall } from '../app/call/MobileCall';
import { MAIN_UNDER_BASELINE } from '../app/call/screenWatches';
import { CALL_GAP, callGrid, isCallOnSide, rowsOf, type Size } from '../app/call/callGrid';
import { cameraEffectEvents, cameraEffects } from '../app/cameraEffects';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { reportCameraError } from '../components/cameraFeedback';
import { HeaderButton, HeaderTitle } from '../components/CompactHeader';
import { reportError } from '../components/feedback';
import { MemberSheet } from '../components/MemberSheet';
import { ScreenViewers } from '../components/ScreenViewers';
import { BrbTag } from '../components/MemberPresence';
import { Sheet, SheetAction } from '../components/Sheet';
import { Avatar, Button, Icon, type IconName } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { haptic } from '../app/haptics';
import { CallClock } from '../components/CallClock';
import { AudioMuteIcons } from '../components/AudioState';
import { BotScreensNotice } from '../components/BotScreensNotice';
import { callDeviceIcon } from '../components/CallDevicePicker';
import { CallDeviceSheet } from '../components/CallDeviceSheet';
import { PushToTalkButton } from '../components/main/UserCard';
import { currentCallDevice } from '../app/call/callAudio';
import { audioDeviceLock, headphonesLock, microphoneLock } from '../app/call/voiceLocks';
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
function Tile({ name, avatar, brb, speaking, muted, afkChannelId, url, mirror, height, onPress, onFlip }: {
  name: string; avatar: string | null; brb: boolean; speaking: boolean; muted: AudioMuteState | null; afkChannelId: string | null;
  url: string | null; mirror?: boolean; height: number; onPress: () => void;
  /** On this phone's own camera: swaps the front and rear one, as the web's tile offers. */
  onFlip?: () => void;
}) {
  return (
    <Pressable style={[styles.tile, { height }, speaking && styles.tileSpeaking]} accessibilityRole="button" accessibilityLabel={name}
      accessibilityHint={t('call.personOpen')} onPress={onPress}>
      {url ? <RTCView streamURL={url} style={styles.video} objectFit="cover" mirror={mirror} /> : <Avatar uri={avatar} size={72} />}
      <View style={styles.nameTag}>
        <Text style={styles.nameText} numberOfLines={1}>{name}</Text>
        {brb ? <BrbTag /> : null}
        {muted ? <AudioMuteIcons state={muted} afkChannelId={afkChannelId} /> : null}
      </View>
      {onFlip ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('call.flipCamera')} hitSlop={4} onPress={onFlip}
          style={({ pressed }) => [styles.flip, pressed && styles.controlPressed]}>
          <Icon name="flip-camera-ios" size={20} color={colors.white} />
        </Pressable>
      ) : null}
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
function Control({ icon, label, onPress, tone = 'plain', leave = false, unavailable }: {
  icon: IconName; label: string; onPress: () => void; leave?: boolean; unavailable?: string;
  /** `off` is a microphone or headphones that are off, `live` a camera that is on: the web's two reds. */
  tone?: 'plain' | 'off' | 'live';
}) {
  const off = unavailable !== undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={unavailable}
      accessibilityState={{ disabled: off, selected: tone !== 'plain' }}
      onPress={unavailable === undefined ? () => { haptic(leave ? 'heavy' : 'impact'); onPress(); } : () => reportError(null, unavailable)}
      style={({ pressed }) => [styles.control, tone === 'off' && styles.controlOff, tone === 'live' && styles.controlLive, leave && styles.controlLeave,
        pressed && styles.controlPressed, off && styles.controlDisabled]}
    >
      <Icon name={icon} size={24} color={leave || tone === 'off' ? colors.white : tone === 'live' ? colors.dangerText : colors.textSecondary} />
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
  const [moreOpen, setMoreOpen] = useState(false);
  const [audioNext, setAudioNext] = useState(false);
  const [room, setRoom] = useState<Size | null>(null);
  const window = useWindowDimensions();
  const [personId, setPersonId] = useState<string | null>(null);
  const channelName = call?.session.stores.server.getChannel(call.channelId)?.name ?? '';
  const camera = call?.camera ?? null;
  const preview = useMemo(() => camera ? new MediaStream([camera]) : null, [camera]);
  // The encoders a phone has do not change while it runs.
  const shareAvailability = useMemo(() => call?.share.availability() ?? 'available', [call]);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: channelName || t('call.title'),
      headerTitle: () => <HeaderTitle icon="volume-up" iconColor={colors.success} text={channelName || t('call.title')} />,
      headerRight: () => call ? (
        <>
          <View style={styles.clock}><CallClock session={call.session} channelId={call.channelId} /></View>
          <HeaderButton icon="chat-bubble" filled label={t('call.showChat')}
            onPress={() => navigation.navigate('Chat', { key: call.session.key, channelId: call.channelId })} />
          <HeaderButton icon="group" label={t('main.showMembersSidebar')}
            onPress={() => navigation.navigate('Members', { key: call.session.key })} />
        </>
      ) : null,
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

  const watched = shares.filter(share => call.screens.isWatching(share.publisher, share.source.shareId));
  const side = isCallOnSide(window);
  const grid = callGrid(people.length, shares.length + (sharing ? 1 : 0), room ?? window, window);
  /** A choice of the "more options" sheet: the sheet goes away with it. */
  const choose = (action: () => void) => () => { setMoreOpen(false); action(); };

  return (
    <SafeAreaView style={[styles.screen, side && styles.screenSide]} edges={['bottom', 'left', 'right']}>
      <View style={styles.stage}>
        <FlatList
          style={styles.list}
          onLayout={({ nativeEvent: { layout } }) => setRoom({ width: layout.width, height: layout.height })}
          data={rowsOf(people, grid.columns)}
          keyExtractor={row => row.map(participant => participant.user.sessionId ?? participant.user.id).join(' ')}
          contentContainerStyle={styles.grid}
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
          renderItem={({ item: row }) => (
            <View style={styles.row}>
              {row.map(person => {
                const mine = isMe(person);
                const state = person.voiceState;
                const remote = !mine && state?.isCameraOn && liveVideo(person.remoteStream) ? streamUrl(person.remoteStream) : null;
                return (
                  <Tile
                    key={person.user.sessionId ?? person.user.id}
                    name={mine ? person.user.nickname : participants.displayName(person)}
                    avatar={resolveImageUrl(person.user.avatarUrl, call.session.client.getHttpBaseUrl())}
                    brb={!!person.user.brb && !person.user.invisible}
                    onPress={() => setPersonId(person.user.id)}
                    speaking={mine ? call.speaking : person.isSpeaking}
                    muted={mine ? { ...state, isMuted: call.isMuted, isDeafened: call.isDeafened } : state ?? null}
                    afkChannelId={afkChannelIdOf(call.session.stores.server.serverDetails)}
                    height={grid.height}
                    url={mine ? streamUrl(preview) : remote}
                    mirror={mine && call.facing === 'user' && !cameraEffects().choices?.settings.mirror}
                    onFlip={mine && camera ? () => { call.flipCamera().catch(reportCameraError); } : undefined}
                  />
                );
              })}
            </View>
          )}
        />
        {preferences().voice.inputMode === 'push_to_talk' ? <PushToTalkButton call={call} large /> : null}
      </View>
      <View style={[styles.controls, side && styles.controlsSide]}>
        <Control
          icon={call.isMuted ? 'mic-off' : 'mic'}
          label={call.switches.isMuted ? t('call.unmute') : t('call.mute')}
          tone={call.isMuted ? 'off' : 'plain'}
          unavailable={microphoneLock(call)}
          onPress={() => call.setMuted(!call.switches.isMuted)}
        />
        <Control
          icon={call.isDeafened ? 'headset-off' : 'headphones'}
          label={call.switches.isDeafened ? t('call.undeafen') : t('call.deafen')}
          tone={call.isDeafened ? 'off' : 'plain'}
          unavailable={headphonesLock(call)}
          onPress={() => call.setDeafened(!call.switches.isDeafened)}
        />
        <Control
          icon={camera ? 'videocam-off' : 'videocam'}
          label={camera ? t('call.cameraOff') : t('call.cameraOn')}
          tone={camera ? 'live' : 'plain'}
          onPress={() => { call.setCamera(!camera).catch(reportCameraError); }}
        />
        {sharing ? <Control icon="stop-screen-share" label={t('call.screenShareStop')} tone="off" onPress={() => call.share.stop()} /> : null}
        {watched.length > 0 ? (
          <Control icon="visibility-off" label={t('call.screenStop')}
            onPress={() => { for (const share of watched) call.screens.stop(share.publisher, share.source.shareId); }} />
        ) : null}
        <Control icon="more-horiz" label={t('chat.moreActions')} onPress={() => setMoreOpen(true)} />
        <Control icon="call-end" label={t('call.leave')} leave onPress={() => monky.leaveCall()} />
      </View>
      <Sheet visible={moreOpen} title={t('chat.moreActions')} onClose={() => setMoreOpen(false)}
        onClosed={() => { if (audioNext) { setAudioNext(false); setAudioOpen(true); } }}>
        <SheetAction icon="auto-awesome" label={t('cameraEffects.title')} onPress={choose(() => navigation.navigate('CameraEffects'))} />
        <SheetAction
          icon={sharing ? 'stop-screen-share' : 'screen-share'}
          label={sharing ? t('call.screenShareStop') : t('call.screenShare')}
          disabledReason={sharing ? undefined : shareUnavailable}
          onPress={choose(() => {
            if (sharing) call.share.stop();
            else call.share.begin().catch((error: unknown) => reportError(error, t('call.screenShareFailed')));
          })}
        />
        <SheetAction icon="picture-in-picture-alt" label={t('overlay.openOverlay')} disabledReason={t('desktopOnly.tooltip')}
          onPress={() => undefined} />
        <SheetAction icon={callDeviceIcon(currentCallDevice(call.audio))} label={t('callAudio.title')} disabledReason={audioDeviceLock(call)}
          onPress={choose(() => setAudioNext(true))} />
        <SheetAction icon="music-note" label={t('main.openSoundboard')}
          onPress={choose(() => navigation.navigate('Soundboard', { key: call.session.key }))} />
        <SheetAction icon="settings" label={t('settings.title')} onPress={choose(() => navigation.navigate('Settings'))} />
      </Sheet>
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
  screenSide: { flexDirection: 'row' },
  stage: { flex: 1, minWidth: 0 },
  list: { flex: 1, marginHorizontal: spacing.md },
  // Few people stand in the middle of the screen; more scroll from the top.
  grid: { flexGrow: 1, justifyContent: 'center', gap: CALL_GAP },
  row: { flexDirection: 'row', gap: CALL_GAP },
  tile: {
    flex: 1, borderRadius: radius.sheet, overflow: 'hidden', alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.bgCard, borderWidth: 2, borderColor: colors.bgCard,
  },
  tileSpeaking: { borderColor: colors.success },
  video: { ...StyleSheet.absoluteFill },
  screens: { gap: CALL_GAP },
  screenTile: {
    aspectRatio: 16 / 9, borderRadius: radius.sheet, overflow: 'hidden', backgroundColor: colors.bgCard,
    borderWidth: 1, borderColor: colors.borderColor,
  },
  screenIdle: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.lg },
  screenNote: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary, textAlign: 'center' },
  screenBar: {
    position: 'absolute', left: spacing.md, right: spacing.md, top: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.xs,
  },
  screenEnd: { marginLeft: 'auto' },
  screenStop: { padding: spacing.xs, borderRadius: radius.full, backgroundColor: translucent(colors.bgApp, 70) },
  nameTag: {
    position: 'absolute', left: spacing.md, bottom: spacing.md, maxWidth: '85%', flexDirection: 'row', alignItems: 'center',
    gap: 6, paddingHorizontal: 10, paddingVertical: spacing.xs, borderRadius: radius.sm, backgroundColor: translucent(colors.black, 65),
  },
  nameText: { flexShrink: 1, fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textPrimary },
  flip: {
    position: 'absolute', right: spacing.sm, bottom: spacing.sm, width: 40, height: 40, borderRadius: radius.full,
    alignItems: 'center', justifyContent: 'center', backgroundColor: translucent(colors.black, 65),
  },
  name: {
    flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textPrimary,
    backgroundColor: translucent(colors.bgApp, 70), paddingHorizontal: spacing.xs, borderRadius: radius.sm, overflow: 'hidden',
  },
  // The web's floating pill: as wide as its buttons, hanging up in the same row as the others.
  controls: {
    flexDirection: 'row', alignItems: 'center', alignSelf: 'center', maxWidth: '100%', gap: spacing.sm, padding: spacing.sm,
    marginTop: spacing.md, marginBottom: spacing.lg, borderRadius: radius.sheet,
    backgroundColor: colors.bgPanel, borderWidth: 1, borderColor: colors.borderColor,
  },
  controlsSide: { flexDirection: 'column', gap: spacing.xs, padding: 6, marginTop: 0, marginBottom: 0, marginRight: spacing.md },
  control: {
    flexShrink: 1, width: 44, height: 44, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: 'transparent',
  },
  controlOff: { backgroundColor: colors.danger, borderColor: colors.danger },
  controlLive: { backgroundColor: translucent(colors.danger, 25), borderColor: colors.danger },
  controlLeave: { width: 48, backgroundColor: colors.danger, borderColor: colors.danger },
  controlPressed: { opacity: 0.7 },
  controlDisabled: { opacity: 0.4 },
});
