import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  MessageType, voiceRestrictionsUpdatedSchema, type UserSummary, type VoiceParticipantState, type VoiceRestrictions,
} from '@monky/shared';
import {
  DURATION_UNITS, canBanIdentity, changeMemberRole, identityBanRequest, isHexColor, kickableMember, longestIdentityBan, memberAdminActions,
  memberRoleChangedMessage, moveBlock, type DurationUnit,
} from '@monky/client-core';
import type { MobileSession } from '../app/monky';
import { bindSession, confirmAction } from '../app/serverAdmin';
import { softMute } from '../app/voiceActions';
import { t } from '../i18n';
import { colors, fontSize, fonts, radius, spacing } from '../theme';
import { reportError, reportSuccess } from './feedback';
import { SheetAction } from './Sheet';
import { Button, Card, ChoiceCards, Field, PillChoices, Toggle } from './ui';

/** What the member card shows besides its main page: a choice that replaces the card's content, never a second sheet. */
export type ModerationPage = 'move' | 'roles' | 'ban';

/** The device a voice kick or move acts on: the one the card was opened from, else any of the person's in a call (#309). */
function voiceTargetOf(session: MobileSession, member: UserSummary, isSelf: boolean): VoiceParticipantState | undefined {
  const { participants, server } = session.stores;
  const exact = member.sessionId ? participants.get(member.sessionId) : undefined;
  if (exact?.voiceState) return exact.voiceState;
  // One's own card never falls back to another device of the same person.
  if (isSelf) return server.currentUser?.sessionId ? participants.get(server.currentUser.sessionId)?.voiceState : undefined;
  return participants.getByUserId(member.id)?.voiceState;
}

function adminActionsOf(session: MobileSession, member: UserSummary) {
  const { server, participants } = session.stores;
  const isSelf = member.id === server.currentUser?.id;
  const voiceState = voiceTargetOf(session, member, isSelf);
  return {
    voiceState,
    actions: memberAdminActions(server, {
      user: member, isSelf, voiceState,
      voiceStates: participants.getSessionsOfUser(member.id).flatMap(participant => participant.voiceState ? [participant.voiceState] : []),
    }),
  };
}

/** The server mute and deafen of a member, read when their card opens, as the desktop's menu does. */
function useVoiceRestrictions(session: MobileSession, userId: string, enabled: boolean): VoiceRestrictions | 'loading' | 'failed' {
  const [state, setState] = useState<VoiceRestrictions | 'loading' | 'failed'>('loading');
  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    const binding = bindSession(session);
    setState('loading');
    session.client.sendRequest<unknown>(MessageType.ADMIN_GET_VOICE_RESTRICTIONS, { targetUserId: userId }).then(response => {
      if (!current || binding.failure()) return;
      const parsed = voiceRestrictionsUpdatedSchema.safeParse(response);
      if (!parsed.success || parsed.data.userId !== userId) throw new Error(t('userMenu.actionFailed'));
      setState(parsed.data);
    }).catch((error: unknown) => {
      if (!current || binding.failure()) return;
      setState('failed');
      reportError(error, t('userMenu.actionFailed'));
    });
    return () => { current = false; };
  }, [session, userId, enabled]);
  return state;
}

/**
 * The moderation part of a member's card, the desktop menu's "Admin actions":
 * only what the person's permissions on this server allow, by the same rules.
 */
export function ModerationActions({ session, member, onPage, onDone }: {
  session: MobileSession;
  member: UserSummary;
  onPage: (page: ModerationPage) => void;
  /** The action went through: the card closes, as the desktop's menu does. */
  onDone: () => void;
}) {
  const { server } = session.stores;
  const { actions, voiceState } = adminActionsOf(session, member);
  const targetUserId = member.id;
  const restrictions = useVoiceRestrictions(session, targetUserId, actions.serverMute || actions.serverDeafen);
  const [busy, setBusy] = useState(false);
  if (!actions.any) return null;

  /** Runs one action; one that resolves `false` was given up (a question answered no) and keeps the card open. */
  const run = (action: () => Promise<unknown>) => {
    if (busy) return;
    const binding = bindSession(session);
    setBusy(true);
    action().then(result => {
      if (result !== false && !binding.failure()) onDone();
    }, (error: unknown) => {
      if (!binding.failure()) reportError(error, t('userMenu.actionFailed'));
    }).finally(() => setBusy(false));
  };
  const loaded = typeof restrictions === 'object' ? restrictions : null;
  const pending = restrictions === 'loading' ? t('userMenu.loadingRestrictions')
    : restrictions === 'failed' ? t('userMenu.actionFailed') : busy ? t('serverSettings.applying', { count: 1 }) : undefined;
  // A member muted for lacking Speak cannot be unmuted here: the permission is what holds them.
  const blockedUnmute = !!voiceState?.permissionMuted && !!loaded?.serverMuted;

  const kickMember = async () => {
    const target = kickableMember(server, member.id);
    const confirmed = await confirmAction({
      title: t('userMenu.kickMember'), message: t('roles.confirmKickMember', { name: target.nickname }),
      confirm: t('userMenu.kickMember'), destructive: true,
    });
    if (!confirmed) return false;
    // The server or the member may have changed while the question was open.
    kickableMember(server, member.id);
    await session.client.sendRequest(MessageType.MEMBER_KICK, { targetUserId });
    return true;
  };

  return (
    <View style={styles.section}>
      <Text style={styles.label}>{t('userMenu.adminActions').toUpperCase()}</Text>
      {actions.softMute !== 'hidden' ? (
        <SheetAction icon="mic-off" label={t('userMenu.softMute')}
          disabledReason={actions.softMute === 'already' ? t('userMenu.softMuteAlready') : undefined}
          onPress={() => run(() => softMute(session, member, 'mute'))} />
      ) : null}
      {actions.softDeafen !== 'hidden' ? (
        <SheetAction icon="headset-off" label={t('userMenu.softDeafen')}
          disabledReason={actions.softDeafen === 'already' ? t('userMenu.softDeafenAlready') : undefined}
          onPress={() => run(() => softMute(session, member, 'deafen'))} />
      ) : null}
      {actions.serverMute ? (
        <SheetAction icon={loaded?.serverMuted ? 'mic' : 'mic-off'} danger={!!loaded && !loaded.serverMuted}
          label={t(loaded?.serverMuted ? 'userMenu.serverUnmute' : 'userMenu.serverMute')}
          disabledReason={pending ?? (blockedUnmute ? t('permissions.permissionMuted') : undefined)}
          onPress={() => loaded && run(() => session.client.sendRequest(MessageType.ADMIN_MUTE_USER, { targetUserId, muted: !loaded.serverMuted }))} />
      ) : null}
      {actions.serverDeafen ? (
        <SheetAction icon={loaded?.serverDeafened ? 'headset' : 'headset-off'} danger={!!loaded && !loaded.serverDeafened}
          label={t(loaded?.serverDeafened ? 'userMenu.serverUndeafen' : 'userMenu.serverDeafen')} disabledReason={pending}
          onPress={() => loaded && run(() => session.client.sendRequest(MessageType.ADMIN_DEAFEN_USER, { targetUserId, deafened: !loaded.serverDeafened }))} />
      ) : null}
      {actions.moveTargets.length ? <SheetAction icon="move-down" label={t('userMenu.moveToChannel')} onPress={() => onPage('move')} /> : null}
      {actions.roles.length ? <SheetAction icon="admin-panel-settings" label={t('userMenu.manageRoles')} onPress={() => onPage('roles')} /> : null}
      {actions.adminRole ? (
        <SheetAction icon={actions.isAdmin ? 'remove-moderator' : 'add-moderator'}
          label={t(actions.isAdmin ? 'userMenu.removeAdmin' : 'userMenu.promoteToAdmin')}
          disabledReason={busy ? t('serverSettings.applying', { count: 1 }) : undefined}
          onPress={() => {
            const roleId = actions.adminRole?.id;
            if (!roleId) return;
            const assign = !actions.isAdmin;
            run(async () => {
              const change = await changeMemberRole((...message) => session.client.sendRequest(...message), server, member.id, roleId, assign);
              reportSuccess(memberRoleChangedMessage(assign, change));
            });
          }} />
      ) : null}
      {actions.kickVoice ? (
        <SheetAction icon="logout" danger label={t('userMenu.kickFromVoice')}
          onPress={() => voiceState && run(() => session.client.sendRequest(MessageType.ADMIN_KICK_VOICE, { targetSessionId: voiceState.sessionId }))} />
      ) : null}
      {actions.kickMember ? (
        <SheetAction icon="person-remove" danger label={t('userMenu.kickMember')}
          onPress={() => run(kickMember)} />
      ) : null}
      {actions.ban ? <SheetAction icon="gavel" danger label={t('identity.banAction')} onPress={() => onPage('ban')} /> : null}
    </View>
  );
}

/** The voice rooms a member can be moved to; their current one is marked. */
function MovePage({ session, member, onDone }: { session: MobileSession; member: UserSummary; onDone: () => void }) {
  const { actions, voiceState } = adminActionsOf(session, member);
  const [busy, setBusy] = useState(false);
  const move = (channelId: string) => {
    const blocked = moveBlock(session.stores.server, member.id, channelId);
    if (blocked?.kind === 'afk') return reportError(null, t('afk.moveBlocked'));
    if (blocked) return reportError(null, t('main.moveBlockedMessage', { user: member.nickname, channel: blocked.channel.name }));
    if (!voiceState || busy) return;
    const binding = bindSession(session);
    setBusy(true);
    session.client.sendRequest(MessageType.ADMIN_MOVE_USER, { targetSessionId: voiceState.sessionId, channelId }).then(() => {
      if (!binding.failure()) onDone();
    }, (error: unknown) => {
      if (!binding.failure()) reportError(error, t('userMenu.actionFailed'));
    }).finally(() => setBusy(false));
  };
  return (
    <View>
      {actions.moveTargets.map(channel => (
        <SheetAction key={channel.id} icon="volume-up" label={channel.name} selected={channel.id === voiceState?.channelId}
          disabledReason={busy ? t('serverSettings.applying', { count: 1 }) : undefined} onPress={() => move(channel.id)} />
      ))}
    </View>
  );
}

/** Each role the member can be given or have taken away, as switches in the card. */
function RolesPage({ session, member }: { session: MobileSession; member: UserSummary }) {
  const { server } = session.stores;
  const { actions } = adminActionsOf(session, member);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const assigned = new Set(server.getUserRoleIds(member.id));
  const toggle = (roleId: string, assign: boolean) => {
    if (pending.has(roleId)) return;
    const binding = bindSession(session);
    setPending(current => new Set([...current, roleId]));
    changeMemberRole((...message) => session.client.sendRequest(...message), server, member.id, roleId, assign).then(change => {
      if (!binding.failure()) reportSuccess(memberRoleChangedMessage(assign, change));
    }, (error: unknown) => {
      if (!binding.failure()) reportError(error, t('userMenu.actionFailed'));
    }).finally(() => setPending(current => new Set([...current].filter(id => id !== roleId))));
  };
  return (
    <View style={styles.page}>
      {actions.roles.map(role => (
        <Card key={role.id} title={role.name}>
          <View style={[styles.roleDot, { backgroundColor: isHexColor(role.color) ? role.color : colors.textMuted }]} />
          <Toggle value={assigned.has(role.id)} label={role.name} disabled={pending.has(role.id)}
            onChange={value => toggle(role.id, value)} />
        </Card>
      ))}
    </View>
  );
}

/** The identity ban: for good or for a while, with the reason the member may be shown. */
function BanPage({ session, member, onDone }: { session: MobileSession; member: UserSummary; onDone: () => void }) {
  const [permanent, setPermanent] = useState<'permanent' | 'temporary'>('permanent');
  const [duration, setDuration] = useState('60');
  const [unit, setUnit] = useState<DurationUnit>('minutes');
  const [reason, setReason] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = () => {
    if (busy) return;
    if (!canBanIdentity(session.stores.server, member.id)) return reportError(null, t('identity.banUnavailable'));
    const input = identityBanRequest({
      targetUserId: member.id, reason, showReason: show, permanent: permanent === 'permanent', duration, unit,
    });
    if (!input) return reportError(null, t('identity.banInvalid'));
    const binding = bindSession(session);
    setBusy(true);
    session.client.sendRequest(MessageType.IDENTITY_BAN, input).then(() => {
      if (!binding.failure()) onDone();
    }, (error: unknown) => {
      if (!binding.failure()) reportError(error, t('identity.banFailed'));
    }).finally(() => setBusy(false));
  };
  return (
    <View style={styles.page}>
      <Text style={styles.hint}>{t('identity.banScope')}</Text>
      <ChoiceCards value={permanent} onChange={setPermanent} options={[
        { value: 'permanent', label: t('identity.banPermanent'), description: t('identity.banPermanentDescription'), icon: 'block' },
        { value: 'temporary', label: t('identity.banTemporary'), description: t('identity.banTemporaryDescription'), icon: 'timer' },
      ]} />
      {permanent === 'temporary' ? (
        <View style={styles.group}>
          <Field label={t('identity.banDuration')} value={duration} onChangeText={setDuration} keyboardType="number-pad" maxLength={5}
            hint={`1 – ${longestIdentityBan(unit)}`} />
          <PillChoices label={t('poll.durationUnit')} value={unit} onChange={setUnit}
            options={DURATION_UNITS.map(value => ({ value, label: t(`poll.${value}`) }))} />
        </View>
      ) : null}
      <Field label={t('identity.banReason')} value={reason} onChangeText={setReason} multiline maxLength={1000} />
      <Card title={t('identity.banShowReason')}>
        <Toggle value={show} onChange={setShow} label={t('identity.banShowReason')} />
      </Card>
      <Button label={t('identity.banAction')} icon="gavel" variant="danger" busy={busy} onPress={submit} />
    </View>
  );
}

/** The title of a moderation page, for the card's header. */
export function moderationPageTitle(page: ModerationPage, member: UserSummary): string {
  return page === 'move' ? t('userMenu.moveToChannel') : page === 'roles' ? t('userMenu.manageRoles')
    : t('identity.banTitle', { name: member.nickname });
}

export function ModerationPageView({ page, session, member, onDone }: {
  page: ModerationPage; session: MobileSession; member: UserSummary; onDone: () => void;
}) {
  if (page === 'move') return <MovePage session={session} member={member} onDone={onDone} />;
  if (page === 'roles') return <RolesPage session={session} member={member} />;
  return <BanPage session={session} member={member} onDone={onDone} />;
}

const styles = StyleSheet.create({
  section: { borderTopWidth: 1, borderTopColor: colors.borderColor, paddingTop: spacing.xs, marginTop: spacing.xs },
  label: {
    fontFamily: fonts.semibold, fontSize: fontSize.xs, color: colors.textMuted, letterSpacing: 0.5,
    paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xs,
  },
  page: { gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  group: { gap: spacing.md },
  hint: { fontFamily: fonts.regular, fontSize: fontSize.md, color: colors.textSecondary },
  roleDot: { width: 10, height: 10, borderRadius: radius.full },
});
