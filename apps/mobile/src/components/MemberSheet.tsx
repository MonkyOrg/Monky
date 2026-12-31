import { useEffect, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { normalizePublicKeyHex, type Role, type UserSummary } from '@monky/shared';
import { activityIconSrc, afkChannelIdOf, canAskToWatchGame, canCallAttention, isHexColor, resolveImageUrl, voiceInviteBlock } from '@monky/client-core';
import { monky, type MobileSession } from '../app/monky';
import { askToWatchGame, callAttention, inviteToVoice } from '../app/voiceActions';
import { useDirectMessages } from '../app/useDirectMessages';
import { preferenceEvents, preferences, setPersonVolume } from '../app/preferences';
import { useBus } from '../app/useBus';
import { useElapsed } from '../app/useElapsed';
import { volumeOf } from '../app/call/volumes';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { personActions } from './friendActions';
import { MediaViewer } from './MediaViewer';
import { memberPresence, PresenceDot, PresenceTag } from './MemberPresence';
import { ModerationActions, ModerationPageView, moderationPageTitle, type ModerationPage } from './MemberModeration';
import { Sheet, SheetAction } from './Sheet';
import { Avatar, Badge, Button, Icon } from './ui';
import { VolumeControl } from './VolumeControl';

/** The identity a member signs in with, for friends and DMs; bots and members without one have none. */
export function identityOf(member: UserSummary): string | null {
  if (member.isBot || !member.publicKey) return null;
  try {
    return normalizePublicKeyHex(member.publicKey);
  } catch {
    return null;
  }
}

/** A member's roles as tags in their colours; past `max`, the rest become "+N", as in the desktop's member list. */
export function RoleTags({ roles, max }: { roles: readonly Role[]; max?: number }) {
  const shown = max === undefined ? roles : roles.slice(0, max);
  const hidden = roles.length - shown.length;
  return (
    <View style={styles.roleList}>
      {shown.map(role => {
        const color = isHexColor(role.color) ? role.color : colors.textMuted;
        return (
          <View key={role.id} style={[styles.role, max !== undefined && styles.roleSmall]}>
            <View style={[styles.roleDot, { backgroundColor: color }]} />
            <Text style={[styles.roleName, max !== undefined && styles.roleNameSmall]} numberOfLines={1}>{role.name}</Text>
          </View>
        );
      })}
      {hidden > 0 ? <Text style={styles.roleMore}>+{hidden}</Text> : null}
    </View>
  );
}

/**
 * A member's card, as the desktop opens it from the member list: their picture,
 * status, roles and game, and what can be done with them.
 */
export function MemberSheet({ session, member, onClose, onMessage, onEditProfile, onBotSettings }: {
  session: MobileSession;
  member: UserSummary | null;
  onClose: () => void;
  onMessage: (peer: string) => void;
  onEditProfile: () => void;
  /** Opens a bot's settings, from the card of a bot. */
  onBotSettings?: (botId: string) => void;
}) {
  const dms = useDirectMessages(['changed']);
  useBus(preferenceEvents, ['changed']);
  const [viewing, setViewing] = useState(false);
  const [page, setPage] = useState<ModerationPage | null>(null);
  // Another member, or the card closing, starts again from the card itself.
  useEffect(() => { setPage(null); }, [member?.id]);
  // The card keeps showing the last member while it slides away.
  const [last, setLast] = useState(member);
  if (member && member !== last) setLast(member);
  const shown = member ?? last;
  const activity = shown?.activity ?? null;
  const elapsed = useElapsed(member ? activity?.startedAt : undefined);
  if (!shown) return null;

  const { server } = session.stores;
  const me = shown.id === server.currentUser?.id;
  const presence = memberPresence(session, shown);
  const avatar = resolveImageUrl(shown.avatarUrl, session.client.getHttpBaseUrl());
  const roles = server.badgeRoles()(shown.id);
  const identity = me ? null : identityOf(shown);
  const art = activity ? activityIconSrc(activity.iconBase64) : null;
  const friendship = identity && dms
    ? personActions(dms, identity, shown.nickname, () => { onClose(); onMessage(identity); })
    : null;
  // Live actions need both people in this phone's call, on this server.
  const call = monky.call && !monky.call.isEnded && monky.call.session === session ? monky.call : null;
  const features = server.serverDetails?.protocol?.features;
  const targetStates = session.stores.participants.getSessionsOfUser(shown.id)
    .flatMap(participant => participant.voiceState ? [participant.voiceState] : []);
  const inMyCall = !!call && targetStates.some(state => state.channelId === call.channelId);
  const canAskToWatch = canAskToWatchGame({
    isSelf: me, activity, features, myVoiceChannelId: call?.channelId ?? null, targetVoiceStates: targetStates,
  });
  const canCall = canCallAttention({
    isSelf: me, isBot: !!shown.isBot, features, myVoiceChannelId: call?.channelId ?? null,
    targetVoiceChannelIds: targetStates.map(state => state.channelId),
  });

  const inviteBlock = voiceInviteBlock({
    isSelf: me, isBot: !!shown.isBot, features, myVoiceChannelId: call?.channelId ?? null,
    afkChannelId: afkChannelIdOf(server.serverDetails), isOnline: !presence.offline,
    targetVoiceChannelIds: targetStates.map(state => state.channelId),
  });

  if (page) {
    return (
      <Sheet visible={!!member} onClose={onClose} title={moderationPageTitle(page, shown)}>
        <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
          <SheetAction icon="arrow-back" label={t('common.back')} onPress={() => setPage(null)} />
          <ModerationPageView page={page} session={session} member={shown} onDone={onClose} />
        </ScrollView>
      </Sheet>
    );
  }

  return (
    <Sheet visible={!!member} onClose={onClose}>
      <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <Pressable disabled={!avatar} accessibilityRole={avatar ? 'button' : undefined}
          accessibilityLabel={avatar ? t('userMenu.viewAvatar') : undefined} onPress={() => setViewing(true)}>
          <Avatar name={shown.nickname} uri={avatar} size={72} />
          <View style={styles.dot}><PresenceDot presence={presence} /></View>
        </Pressable>
        <View style={styles.identity}>
          <View style={styles.nameRow}>
            <Text style={styles.name} numberOfLines={1}>{shown.nickname}</Text>
            <PresenceTag member={shown} presence={presence} />
          </View>
          <View style={styles.badges}>
            {me ? <Badge label={t('common.you')} /> : null}
            {shown.id === server.ownerId ? <Badge label={t('roles.ownerBadge')} /> : null}
            {shown.isBot ? <Badge label={t('botChat.badge')} /> : null}
          </View>
          <Text style={styles.status} numberOfLines={2}>{presence.text}</Text>
        </View>
      </View>

      {roles.length > 0 ? <View style={styles.roles}><RoleTags roles={roles} /></View> : null}

      {activity ? (
        <View style={styles.activity}>
          <Text style={styles.activityLabel}>{t('userMenu.playingNow').toUpperCase()}</Text>
          <View style={styles.activityGame}>
            {art ? <Image source={{ uri: art }} style={styles.activityArt} accessibilityIgnoresInvertColors />
              : <View style={styles.activityIcon}><Icon name="sports-esports" size={28} /></View>}
            <View style={styles.activityText}>
              <Text style={styles.activityName} numberOfLines={1}>{activity.name}</Text>
              <Text style={styles.activityElapsed} accessibilityLabel={`${t('userMenu.playingElapsed')} ${elapsed ?? ''}`}>{elapsed}</Text>
            </View>
          </View>
          {canAskToWatch ? (
            <Button label={t('userMenu.askToWatchGame')} icon="screen-share" variant="secondary"
              onPress={() => { onClose(); void askToWatchGame(monky, { id: shown.id, nickname: shown.nickname }); }} />
          ) : null}
        </View>
      ) : null}

      {me ? null : (
        <View style={styles.volumes}>
          <VolumeControl label={t('userMenu.voiceVolume')} value={volumeOf(preferences().userVolumes, shown.id)}
            hint={inMyCall ? undefined : t('volume.nextCall')} onChange={volume => setPersonVolume('userVolumes', shown.id, volume)} />
          {inMyCall && targetStates.some(state => state.nativeScreenShares?.some(source => source.audio)) ? (
            <VolumeControl label={t('stage.screenAudioVolume')} value={volumeOf(preferences().screenVolumes, shown.id)}
              onChange={volume => setPersonVolume('screenVolumes', shown.id, volume)} />
          ) : null}
        </View>
      )}

      <View style={styles.actions}>
        {me ? <SheetAction icon="edit" label={t('profile.edit')} onPress={() => { onClose(); onEditProfile(); }} /> : null}
        {canCall ? (
          <SheetAction icon="notifications-active" label={t('userMenu.callAttention')}
            onPress={() => { onClose(); void callAttention(monky, { id: shown.id, nickname: shown.nickname }); }} />
        ) : null}
        {inviteBlock !== 'hidden' ? (
          <SheetAction icon="add-call" label={t('userMenu.inviteToVoice')}
            disabledReason={inviteBlock ? t(`userMenu.inviteBlocked.${inviteBlock}`) : undefined}
            onPress={() => { onClose(); void inviteToVoice(monky, { id: shown.id, nickname: shown.nickname }); }} />
        ) : null}
        {shown.isBot && onBotSettings ? (
          <SheetAction icon="settings" label={t('botSettings.title')} onPress={() => { onClose(); onBotSettings(shown.id); }} />
        ) : null}
        {friendship?.hint ? <Text style={styles.hint}>{friendship.hint}</Text> : null}
        {friendship?.actions.map(action => (
          <SheetAction key={action.key} icon={action.icon} label={action.label} danger={action.destructive} onPress={action.run} />
        ))}
        {!me && !shown.isBot && !friendship ? (
          <SheetAction icon="chat-bubble-outline" label={t('dm.message')} onPress={() => undefined}
            disabledReason={identity ? t('profile.dmUnavailable') : t('profile.noIdentity')} />
        ) : null}
      </View>
      {member ? <ModerationActions session={session} member={shown} onPage={setPage} onDone={onClose} /> : null}
      </ScrollView>
      <MediaViewer
        items={avatar ? [{ key: shown.id, kind: 'image', url: avatar, name: shown.nickname, mime: 'image/png', caption: shown.nickname }] : []}
        index={viewing && avatar ? 0 : null}
        onClose={() => setViewing(false)}
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  dot: { position: 'absolute', right: 0, bottom: 0, padding: 3, borderRadius: radius.full, backgroundColor: colors.bgPanel },
  identity: { flex: 1, gap: 4 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  name: { flexShrink: 1, fontFamily: fonts.bold, fontSize: fontSize.heading, color: colors.textPrimary },
  badges: { flexDirection: 'row', gap: spacing.xs },
  status: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  roles: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  roleList: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  roleSmall: { paddingHorizontal: 6, paddingVertical: 1, gap: 4 },
  roleNameSmall: { fontSize: fontSize.xs, maxWidth: 100 },
  roleMore: { fontFamily: fonts.medium, fontSize: fontSize.xs, color: colors.textMuted },
  role: {
    flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.sm, paddingVertical: 4,
    borderRadius: radius.sm, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.borderColor,
  },
  roleDot: { width: 10, height: 10, borderRadius: radius.full },
  roleName: { fontFamily: fonts.medium, fontSize: fontSize.sm, color: colors.textPrimary, maxWidth: 160 },
  activity: { gap: spacing.sm, marginHorizontal: spacing.lg, marginBottom: spacing.md, padding: spacing.md, borderRadius: radius.md, backgroundColor: colors.bgCard },
  activityLabel: { fontFamily: fonts.bold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5 },
  activityGame: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  activityArt: { width: 48, height: 48, borderRadius: radius.md },
  activityIcon: { width: 48, height: 48, borderRadius: radius.md, backgroundColor: colors.bgActive, alignItems: 'center', justifyContent: 'center' },
  activityText: { flex: 1, gap: 2 },
  activityName: { fontFamily: fonts.semibold, fontSize: fontSize.lg, color: colors.textPrimary },
  activityElapsed: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary },
  volumes: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  actions: { borderTopWidth: 1, borderTopColor: colors.borderColor, paddingTop: spacing.xs },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.sm, color: colors.textSecondary, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
});
