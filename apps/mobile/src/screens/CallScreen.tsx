import { useEffect, useLayoutEffect, useMemo } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { RTCView } from 'react-native-webrtc';
import type { ParticipantViewModel } from '@monky/client-core';
import { monky } from '../app/monky';
import { useBus } from '../app/useBus';
import { reportError } from '../components/feedback';
import { Avatar, Icon, type IconName } from '../components/ui';
import { i18nEvents, t } from '../i18n';
import type { ScreenProps } from '../navigation';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';

/** react-native-webrtc's streams name themselves to the native video view through `toURL()`. */
function streamUrl(stream: MediaStream | null | undefined): string | null {
  if (!stream || !('toURL' in stream) || typeof stream.toURL !== 'function') return null;
  const url: unknown = stream.toURL();
  return typeof url === 'string' ? url : null;
}

function liveVideo(stream: MediaStream | null | undefined): boolean {
  return !!stream?.getVideoTracks().some(track => track.readyState === 'live');
}

function Tile({ name, speaking, muted, url, mirror }: {
  name: string; speaking: boolean; muted: boolean; url: string | null; mirror?: boolean;
}) {
  return (
    <View style={[styles.tile, speaking && styles.tileSpeaking]} accessible accessibilityLabel={name}>
      {url ? <RTCView streamURL={url} style={styles.video} objectFit="cover" mirror={mirror} /> : <Avatar name={name} size={64} />}
      <View style={styles.nameTag}>
        <Text style={styles.name} numberOfLines={1}>{name}</Text>
        {muted ? <Icon name="mic-off" size={14} color={colors.dangerText} /> : null}
      </View>
    </View>
  );
}

function Control({ icon, label, onPress, active = false, danger = false, disabled = false }: {
  icon: IconName; label: string; onPress: () => void; active?: boolean; danger?: boolean; disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.control, active && styles.controlActive, danger && styles.controlDanger,
        pressed && styles.controlPressed, disabled && styles.controlDisabled]}
    >
      <Icon name={icon} size={24} color={danger ? colors.textPrimary : active ? colors.dangerText : colors.textPrimary} />
    </Pressable>
  );
}

/** The call in full: everyone's camera or picture, and every control of the call. */
export function CallScreen({ navigation }: ScreenProps<'Call'>) {
  useBus(monky.bus, ['call.changed']);
  useBus(monky.call?.session.bus, ['participants.updated', 'participants.speaking_changed']);
  useBus(i18nEvents, ['language.changed']);
  const call = monky.call;
  const channelName = call?.session.stores.server.getChannel(call.channelId)?.name ?? '';
  const camera = call?.camera ?? null;
  const preview = useMemo(() => camera ? new MediaStream([camera]) : null, [camera]);

  useLayoutEffect(() => {
    navigation.setOptions({ title: channelName || t('call.title') });
  });

  // The call ended while this screen was open.
  useEffect(() => {
    if (!call && navigation.canGoBack()) navigation.goBack();
  }, [call, navigation]);
  if (!call) return null;

  const { participants, server } = call.session.stores;
  const people = participants.getInVoiceChannel(call.channelId);
  const isMe = (participant: ParticipantViewModel) => server.isMySession(participant.user.sessionId ?? participant.user.id);
  const report = (error: unknown) => reportError(error, t('call.cameraUnavailable'));
  const speaker = call.route === 'speaker';
  const { moderation } = call;

  return (
    <View style={styles.screen}>
      <FlatList
        data={people}
        numColumns={2}
        keyExtractor={participant => participant.user.sessionId ?? participant.user.id}
        contentContainerStyle={styles.grid}
        columnWrapperStyle={styles.row}
        renderItem={({ item }) => {
          const mine = isMe(item);
          const state = item.voiceState;
          const muted = mine ? call.isMuted : !!(state?.isMuted || state?.serverMuted || state?.permissionMuted);
          const remote = !mine && state?.isCameraOn && liveVideo(item.remoteStream) ? streamUrl(item.remoteStream) : null;
          return (
            <Tile
              name={mine ? `${item.user.nickname} (${t('call.you')})` : participants.displayName(item)}
              speaking={item.isSpeaking}
              muted={muted}
              url={mine ? streamUrl(preview) : remote}
              mirror={mine && call.facing === 'user'}
            />
          );
        }}
      />
      <View style={styles.controls}>
        <Control
          icon={call.isMuted ? 'mic-off' : 'mic'}
          label={call.switches.isMuted ? t('call.unmute') : t('call.mute')}
          active={call.isMuted}
          disabled={moderation.permissionMuted || moderation.serverMuted || call.microphoneMissing}
          onPress={() => call.setMuted(!call.switches.isMuted)}
        />
        <Control
          icon={call.isDeafened ? 'headset-off' : 'headset'}
          label={call.switches.isDeafened ? t('call.undeafen') : t('call.deafen')}
          active={call.isDeafened}
          disabled={moderation.serverDeafened}
          onPress={() => call.setDeafened(!call.switches.isDeafened)}
        />
        <Control
          icon={camera ? 'videocam' : 'videocam-off'}
          label={camera ? t('call.cameraOff') : t('call.cameraOn')}
          active={!camera}
          onPress={() => { call.setCamera(!camera).catch(report); }}
        />
        <Control icon="flip-camera-android" label={t('call.flipCamera')} disabled={!camera}
          onPress={() => { call.flipCamera().catch(report); }} />
        <Control
          icon={speaker ? 'volume-up' : 'phone-in-talk'}
          label={speaker ? t('call.speakerOff') : t('call.speakerOn')}
          onPress={() => call.setSpeaker(!speaker)}
        />
        <Control icon="call-end" label={t('call.leave')} danger onPress={() => monky.leaveCall()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgApp },
  grid: { padding: spacing.sm, gap: spacing.sm },
  row: { gap: spacing.sm },
  tile: {
    flex: 1, aspectRatio: 3 / 4, borderRadius: radius.lg, overflow: 'hidden', alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.bgCard, borderWidth: 2, borderColor: colors.borderColor,
  },
  tileSpeaking: { borderColor: colors.success },
  video: { ...StyleSheet.absoluteFill },
  nameTag: {
    position: 'absolute', left: spacing.sm, bottom: spacing.sm, right: spacing.sm, flexDirection: 'row', alignItems: 'center',
    gap: spacing.xs, alignSelf: 'flex-start',
  },
  name: {
    flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.sm, color: colors.textPrimary,
    backgroundColor: translucent(colors.bgApp, 70), paddingHorizontal: spacing.xs, borderRadius: radius.sm, overflow: 'hidden',
  },
  controls: {
    flexDirection: 'row', justifyContent: 'space-evenly', paddingVertical: spacing.md, paddingHorizontal: spacing.sm,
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
