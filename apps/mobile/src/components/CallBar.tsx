import { Pressable, StyleSheet, Text, View } from 'react-native';
import { monky } from '../app/monky';
import type { MobileCall } from '../app/call/MobileCall';
import { preferenceEvents, preferences } from '../app/preferences';
import { useBus } from '../app/useBus';
import { i18nEvents, t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../theme';
import { Icon, StatusDot, type IconName } from './ui';
import { haptic } from '../app/haptics';

/**
 * Push to talk: the microphone sends while this is held (Settings > Voice). The press
 * and the release are the button's own, so a tap that slides off still lets go.
 */
export function PushToTalkButton({ call, large = false }: { call: MobileCall; large?: boolean }) {
  const held = call.transmitting;
  const blocked = call.isMuted || call.microphoneMissing;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('call.pushToTalk')}
      accessibilityHint={t('call.pushToTalkHint')}
      accessibilityState={{ disabled: blocked, selected: held }}
      disabled={blocked}
      onPressIn={() => { haptic('impact'); call.pressToTalk(true); }}
      onPressOut={() => call.pressToTalk(false)}
      style={[large ? styles.pttLarge : styles.control, held && styles.pttHeld, blocked && styles.controlDisabled]}
    >
      <Icon name="record-voice-over" size={large ? 28 : 22} color={held ? colors.textPrimary : colors.textSecondary} />
      {large ? <Text style={styles.pttLabel}>{held ? t('call.talking') : t('call.pushToTalk')}</Text> : null}
    </Pressable>
  );
}

/** One round control of the call, with its state for screen readers and a reason when it cannot be used. */
function CallControl({ icon, label, active = false, danger = false, disabled = false, onPress }: {
  icon: IconName; label: string; active?: boolean; danger?: boolean; disabled?: boolean; onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      hitSlop={4}
      onPress={() => { haptic(danger ? 'heavy' : 'impact'); onPress(); }}
      style={({ pressed }) => [
        styles.control,
        active && styles.controlActive,
        danger && styles.controlDanger,
        pressed && styles.controlPressed,
        disabled && styles.controlDisabled,
      ]}
    >
      <Icon name={icon} size={22} color={danger ? colors.textPrimary : active ? colors.dangerText : colors.textPrimary} />
    </Pressable>
  );
}

/**
 * The call in progress, wherever the person is in the app: where it is, how
 * it is going, and the microphone, sound, speaker, soundboard and hang-up
 * controls. `onOpen` takes the person to the call screen, `onSoundboard` to
 * the soundboard.
 */
export function CallBar({ onOpen, onSoundboard }: { onOpen?: () => void; onSoundboard?: (key: string) => void }) {
  useBus(monky.bus, ['call.changed']);
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  const call = monky.call;
  if (!call) return null;
  const pushToTalk = preferences().voice.inputMode === 'push_to_talk';

  const server = call.session.stores.server;
  const channel = server.getChannel(call.channelId);
  const { moderation } = call;
  const connecting = call.reconnecting || call.health === 'connecting' || call.health === 'reconnecting';
  const status = call.reconnecting || call.health === 'reconnecting' ? t('call.reconnecting')
    : call.health === 'connecting' ? t('call.connecting')
      : moderation.permissionMuted ? t('call.permissionMuted')
        : moderation.serverDeafened ? t('call.serverDeafened')
          : moderation.serverMuted ? t('call.serverMuted')
            : call.microphoneMissing ? t('call.listenOnly') : t('call.connected');
  // The server's restrictions keep the switch where it is, with the reason above.
  const micLocked = moderation.permissionMuted || moderation.serverMuted || call.microphoneMissing;
  const speaker = call.route === 'speaker';

  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${channel?.name ?? ''}, ${server.serverDetails?.name ?? ''}, ${status}`}
        disabled={!onOpen}
        onPress={() => onOpen?.()}
        style={styles.info}
      >
        <View style={styles.statusRow}>
          <StatusDot tone={connecting ? 'pending' : 'online'} />
          <Text style={[styles.status, connecting ? styles.statusPending : styles.statusOnline]} numberOfLines={1}>{status}</Text>
        </View>
        <Text style={styles.where} numberOfLines={1}>
          <Icon name="volume-up" size={13} color={colors.textMuted} /> {channel?.name ?? ''} · {server.serverDetails?.name ?? ''}
        </Text>
      </Pressable>
      <View style={styles.controls}>
        {pushToTalk ? <PushToTalkButton call={call} /> : null}
        <CallControl
          icon={call.isMuted ? 'mic-off' : 'mic'}
          label={call.switches.isMuted ? t('call.unmute') : t('call.mute')}
          active={call.isMuted}
          disabled={micLocked}
          onPress={() => call.setMuted(!call.switches.isMuted)}
        />
        <CallControl
          icon={call.isDeafened ? 'headset-off' : 'headset'}
          label={call.switches.isDeafened ? t('call.undeafen') : t('call.deafen')}
          active={call.isDeafened}
          disabled={moderation.serverDeafened}
          onPress={() => call.setDeafened(!call.switches.isDeafened)}
        />
        <CallControl
          icon={speaker ? 'volume-up' : 'phone-in-talk'}
          label={speaker ? t('call.speakerOff') : t('call.speakerOn')}
          onPress={() => call.setSpeaker(!speaker)}
        />
        {onSoundboard ? (
          <CallControl icon="library-music" label={t('main.openSoundboard')} onPress={() => onSoundboard(call.session.key)} />
        ) : null}
        <CallControl icon="call-end" label={t('call.leave')} danger onPress={() => monky.leaveCall()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    backgroundColor: colors.bgPanel, borderTopWidth: 1, borderTopColor: colors.borderColor,
  },
  info: { flex: 1, gap: 2 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  status: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: fontSize.sm },
  statusOnline: { color: colors.success },
  statusPending: { color: colors.warning },
  where: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  controls: { flexDirection: 'row', gap: spacing.xs },
  control: {
    width: 40, height: 40, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  controlActive: { backgroundColor: translucent(colors.danger, 15), borderColor: colors.danger },
  controlDanger: { backgroundColor: colors.danger, borderColor: colors.danger },
  controlPressed: { opacity: 0.7 },
  controlDisabled: { opacity: 0.4 },
  pttHeld: { backgroundColor: colors.success, borderColor: colors.success },
  pttLarge: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, minHeight: 56,
    marginHorizontal: spacing.lg, borderRadius: radius.full, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  pttLabel: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
});
