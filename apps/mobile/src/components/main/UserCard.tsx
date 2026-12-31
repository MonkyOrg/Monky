import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { presenceStatusOf, resolveImageUrl, type PresenceStatus } from '@monky/client-core';
import type { MobileCall } from '../../app/call/MobileCall';
import { headphonesLock, microphoneLock, pushToTalkLock } from '../../app/call/voiceLocks';
import { reportCameraError } from '../cameraFeedback';
import { reportError } from '../feedback';
import { haptic } from '../../app/haptics';
import { monky, type MobileSession } from '../../app/monky';
import { ownAvatar, ownPresence, ownProfileEvents } from '../../app/ownProfile';
import { preferenceEvents, preferences } from '../../app/preferences';
import { choosePresenceStatus } from '../../app/profile';
import { useBus } from '../../app/useBus';
import { i18nEvents, t, type TranslationKey } from '../../i18n';
import { colors, fontSize, fonts, radius, spacing, translucent } from '../../theme';
import { CallClock } from '../CallClock';
import { Menu, MenuItem, useMenuAnchor } from '../Menu';
import { memberPresence, ownPresenceView, PresenceDot } from '../MemberPresence';
import { Avatar, Icon, type IconName } from '../ui';

/** The voice strip's tint: the success tone over the card, as the web mixes it. */
const STRIP = translucent(colors.success, 10);
const STRIP_BORDER = translucent(colors.success, 28);

/** A footer control: the icon alone on the card, red while it is switched off; a locked one says why when touched. */
function FooterButton({ icon, label, onPress, off = false, unavailable, danger = false }: {
  icon: IconName; label: string; onPress: () => void; off?: boolean; unavailable?: string; danger?: boolean;
}) {
  const locked = unavailable !== undefined;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={unavailable}
      accessibilityState={{ disabled: locked, selected: off }}
      onPress={locked ? () => reportError(null, unavailable) : () => { haptic(danger ? 'heavy' : 'impact'); onPress(); }}
      style={({ pressed }) => [styles.button, pressed && styles.buttonPressed, locked && styles.disabled]}>
      <Icon name={icon} size={22} color={danger || off ? colors.danger : colors.textSecondary} />
    </Pressable>
  );
}

/**
 * Push to talk: the microphone sends while this is held (Settings > Voice). The press
 * and the release are the button's own, so a tap that slides off still lets go.
 */
export function PushToTalkButton({ call, large = false }: { call: MobileCall; large?: boolean }) {
  const held = call.transmitting;
  const lock = pushToTalkLock(call);
  const blocked = lock !== undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('call.pushToTalk')}
      accessibilityHint={lock ?? t('call.pushToTalkHint')}
      accessibilityState={{ disabled: blocked, selected: held }}
      onPressIn={() => {
        if (lock) return reportError(null, lock);
        haptic('impact');
        call.pressToTalk(true);
      }}
      onPressOut={() => { if (!blocked) call.pressToTalk(false); }}
      style={[large ? styles.pttLarge : styles.button, held && styles.pttHeld, blocked && styles.disabled]}
    >
      <Icon name="record-voice-over" size={large ? 28 : 22} color={held ? colors.textPrimary : colors.textSecondary} />
      {large ? <Text style={styles.pttLabel}>{held ? t('call.talking') : t('call.pushToTalk')}</Text> : null}
    </Pressable>
  );
}

/** What the strip says under the room's name: the server, or why the call is not plainly connected. */
function callStatus(call: MobileCall): { text: string; warning: boolean } {
  const { moderation } = call;
  const server = call.session.stores.server.serverDetails?.name ?? '';
  if (call.reconnecting || call.health === 'reconnecting') return { text: t('call.reconnecting'), warning: true };
  if (call.health === 'connecting') return { text: t('call.connecting'), warning: true };
  if (moderation.permissionMuted) return { text: t('call.permissionMuted'), warning: true };
  if (moderation.serverDeafened) return { text: t('call.serverDeafened'), warning: true };
  if (moderation.serverMuted) return { text: t('call.serverMuted'), warning: true };
  if (call.microphoneMissing) return { text: t('call.listenOnly'), warning: true };
  return { text: server, warning: false };
}

/** The microphone and headphones as the footer toggles them: the call's, or the ones the next call starts with. */
function useVoiceControls() {
  const call = monky.call;
  const switches = monky.voiceSwitches;
  const muted = call ? call.isMuted : switches.isMuted;
  const deafened = call ? call.isDeafened : switches.isDeafened;
  return {
    muted, deafened,
    micLock: call ? microphoneLock(call) : undefined,
    deafLock: call ? headphonesLock(call) : undefined,
    toggleMic: () => monky.setMuted(!switches.isMuted),
    toggleDeafen: () => monky.setDeafened(!switches.isDeafened),
  };
}

/** The strip of the call in progress: where it is, then the controls a talking person reaches for. */
function CallStripRow({ call, onOpenCall, alone = false, children }: {
  call: MobileCall; onOpenCall: () => void; children: ReactNode;
  /** Without the person's row under it, so it draws no line to separate them. */
  alone?: boolean;
}) {
  const channel = call.session.stores.server.getChannel(call.channelId);
  const status = callStatus(call);
  return (
    <View style={[styles.strip, alone && styles.stripAlone]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${t('responsive.returnToCall')}: ${channel?.name ?? ''}, ${status.text}`}
        onPress={onOpenCall} style={({ pressed }) => [styles.stripInfo, pressed && styles.buttonPressed]}>
        <Icon name="rss-feed" size={20} color={status.warning ? colors.warning : colors.success} />
        <View style={styles.stripText}>
          <Text style={styles.stripChannel} numberOfLines={1}>{channel?.name ?? ''}</Text>
          <View style={styles.stripDetail}>
            <Text style={[styles.stripServer, status.warning && styles.stripWarning]} numberOfLines={1}>{status.text}</Text>
            <CallClock session={call.session} channelId={call.channelId} />
          </View>
        </View>
      </Pressable>
      {children}
    </View>
  );
}

/**
 * Over a conversation, only the call's strip stays, as on the web: the room, the microphone, the
 * headphones (or push to talk) and hanging up. Nothing shows outside a call.
 */
export function CallStrip({ onOpenCall }: { onOpenCall: () => void }) {
  useBus(monky.bus, ['call.changed']);
  useBus(i18nEvents, ['language.changed']);
  useBus(preferenceEvents, ['changed']);
  const voice = useVoiceControls();
  const call = monky.call;
  if (!call) return null;
  return (
    <View style={[styles.card, styles.contentCard]}>
      <CallStripRow call={call} onOpenCall={onOpenCall} alone>
        {preferences().voice.inputMode === 'push_to_talk' ? <PushToTalkButton call={call} /> : null}
        <FooterButton icon={voice.muted ? 'mic-off' : 'mic'} label={voice.muted ? t('main.unmute') : t('main.mute')} off={voice.muted}
          unavailable={voice.micLock} onPress={voice.toggleMic} />
        <FooterButton icon={voice.deafened ? 'headset-off' : 'headphones'} label={voice.deafened ? t('main.undeafen') : t('main.deafen')}
          off={voice.deafened} unavailable={voice.deafLock} onPress={voice.toggleDeafen} />
        <FooterButton icon="call-end" label={t('main.leaveCall')} danger onPress={() => monky.leaveCall()} />
      </CallStripRow>
    </View>
  );
}

const PRESENCE_CHOICES: ReadonlyArray<{ status: PresenceStatus; icon: IconName; label: TranslationKey }> = [
  { status: 'online', icon: 'circle', label: 'main.statusOnline' },
  { status: 'brb', icon: 'schedule', label: 'main.statusBrb' },
  { status: 'custom', icon: 'mood', label: 'customStatus.title' },
  { status: 'invisible', icon: 'visibility-off', label: 'main.statusInvisible' },
];

/**
 * The card at the bottom of the navigation, the web's compact footer: the call's strip (room,
 * camera, hang up) above the person's row (picture and status, microphone, headphones, settings).
 * The status dot opens the status menu; the name opens the profile.
 */
export function UserCard({ session, onOpenCall, onProfile, onSettings }: {
  session: MobileSession | undefined;
  onOpenCall: () => void;
  onProfile: () => void;
  onSettings: () => void;
}) {
  useBus(monky.bus, ['call.changed', 'identity.changed']);
  useBus(session?.bus, ['user.updated', 'server.updated']);
  useBus(ownProfileEvents, ['changed']);
  useBus(preferenceEvents, ['changed']);
  useBus(i18nEvents, ['language.changed']);
  const status = useMenuAnchor();
  const voice = useVoiceControls();
  const call = monky.call;
  const user = session?.stores.server.currentUser;
  const presence = session && user ? memberPresence(session, user) : ownPresenceView();
  const nickname = user?.nickname || monky.nickname;
  const avatar = (session && user ? resolveImageUrl(user.avatarUrl, session.client.getHttpBaseUrl()) : null) ?? ownAvatar();
  const chosen = presenceStatusOf(ownPresence());
  const camera = !!call?.camera;

  return (
    <View style={styles.floating}>
      <View style={[styles.card, styles.floatingCard]}>
        {call ? (
          <CallStripRow call={call} onOpenCall={onOpenCall}>
            {preferences().voice.inputMode === 'push_to_talk' ? <PushToTalkButton call={call} /> : null}
            <FooterButton icon="videocam" label={t('main.toggleCamera')} off={camera}
              onPress={() => { call.setCamera(!camera).catch(reportCameraError); }} />
            <FooterButton icon="call-end" label={t('main.leaveCall')} danger onPress={() => monky.leaveCall()} />
          </CallStripRow>
        ) : null}
        <View style={styles.user}>
          <Pressable ref={status.ref} accessibilityRole="button" accessibilityLabel={t('main.changeStatusAria', { status: presence.text })}
            onPress={status.open} style={styles.avatarButton}>
            <View style={[styles.avatarRing, call?.speaking && styles.avatarSpeaking]}>
              <Avatar uri={avatar} size={36} />
            </View>
            <View style={styles.dot}><PresenceDot presence={presence} /></View>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={`${nickname}, ${t('main.profileSettings')}`} onPress={onProfile}
            style={({ pressed }) => [styles.profile, pressed && styles.buttonPressed]}>
            <Text style={styles.name} numberOfLines={1}>{nickname}</Text>
            <Text style={styles.status} numberOfLines={1}>{presence.text}</Text>
          </Pressable>
          <FooterButton icon={voice.muted ? 'mic-off' : 'mic'} label={voice.muted ? t('main.unmute') : t('main.mute')} off={voice.muted}
            unavailable={voice.micLock} onPress={voice.toggleMic} />
          <FooterButton icon={voice.deafened ? 'headset-off' : 'headphones'} label={voice.deafened ? t('main.undeafen') : t('main.deafen')}
            off={voice.deafened} unavailable={voice.deafLock} onPress={voice.toggleDeafen} />
          <FooterButton icon="settings" label={t('settings.title')} onPress={onSettings} />
        </View>
        <Menu anchor={status.anchor} onClose={status.close}>
          {PRESENCE_CHOICES.map(choice => (
            <MenuItem key={choice.status} icon={choice.icon} label={t(choice.label)} selected={chosen === choice.status}
              onPress={() => {
                status.close();
                // A custom status is written in the profile before it can be chosen.
                if (choice.status === 'custom' && !ownPresence().customStatus) onProfile();
                else choosePresenceStatus(choice.status);
              }} />
          ))}
          <MenuItem icon="edit" label={t('customStatus.edit')} onPress={() => { status.close(); onProfile(); }} />
        </Menu>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: 6, marginHorizontal: spacing.sm, marginBottom: spacing.sm, borderRadius: radius.xl, borderWidth: 1,
    borderColor: colors.borderColor, backgroundColor: colors.bgSidebar, overflow: 'hidden',
  },
  contentCard: { marginTop: 0 },
  /** The card floats over the lists; its shadow needs a view that does not clip. */
  floating: {
    margin: spacing.sm, borderRadius: radius.xl, backgroundColor: colors.bgPanel, elevation: 8,
    shadowColor: colors.black, shadowOpacity: 0.35, shadowRadius: 10, shadowOffset: { width: 0, height: 6 },
  },
  floatingCard: { marginTop: 0, marginHorizontal: 0, marginBottom: 0, backgroundColor: colors.bgPanel },
  strip: {
    flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingRight: spacing.xs,
    backgroundColor: STRIP, borderBottomWidth: 1, borderBottomColor: STRIP_BORDER,
  },
  stripAlone: { borderBottomWidth: 0 },
  stripInfo: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingLeft: spacing.md, paddingRight: 6 },
  stripText: { flex: 1, minWidth: 0 },
  stripChannel: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  stripDetail: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  stripServer: { flexShrink: 1, fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textMuted },
  stripWarning: { color: colors.warning },
  user: { flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingLeft: spacing.sm, paddingRight: spacing.xs, gap: 2 },
  avatarButton: { padding: 2 },
  /** Lit while this person speaks in the call, as the desktop's footer picture. */
  avatarRing: { borderRadius: radius.full, borderWidth: 2, borderColor: 'transparent' },
  avatarSpeaking: { borderColor: colors.success },
  dot: { position: 'absolute', right: 0, bottom: 0, padding: 2, borderRadius: radius.full, backgroundColor: colors.bgPanel },
  profile: { flex: 1, minWidth: 0, minHeight: 48, justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radius.lg },
  name: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  status: { fontFamily: fonts.regular, fontSize: fontSize.xs, color: colors.textMuted },
  button: { width: 44, height: 44, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  buttonPressed: { backgroundColor: colors.bgCardHover },
  disabled: { opacity: 0.45 },
  pttHeld: { backgroundColor: colors.success },
  pttLarge: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, minHeight: 56,
    marginHorizontal: spacing.lg, borderRadius: radius.full, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  pttLabel: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
});
