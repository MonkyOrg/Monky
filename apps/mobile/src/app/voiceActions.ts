import {
  MessageType, ProtocolErrorCode, adminSoftMuteResultSchema, voiceSoftMutedSchema,
  type AdminSoftMuteUserPayload, type GameShareRequestSentPayload, type SoftMuteAction, type VoiceAttentionSentPayload, type VoiceInviteSentPayload,
} from '@monky/shared';
import { ProtocolRequestError, acceptsAttentionCall, acceptsVoiceInvite, isAboutCurrentCall, voiceInviteFailure } from '@monky/client-core';
import { reportError, reportNotice, reportSuccess } from '../components/feedback';
import { t } from '../i18n';
import { preferences } from './preferences';
import type { MobileSession, MonkyApp } from './monky';

interface Target { id: string; nickname: string }

/** Asks this person made to watch someone's game, to name the player when the answer comes back. */
const askedGames = new Map<string, string>();

function isRateLimited(error: unknown): boolean {
  return error instanceof ProtocolRequestError && error.code === ProtocolErrorCode.RATE_LIMITED;
}

/** "Chamar a atenção": sent through the server hosting the call, where both people are. */
export async function callAttention(app: MonkyApp, target: Target): Promise<void> {
  const call = app.call;
  if (!call || call.isEnded) return reportError(null, t('attention.unavailable'));
  try {
    const sent = await call.session.client.sendRequest<VoiceAttentionSentPayload>(MessageType.VOICE_ATTENTION_SEND, { targetUserId: target.id });
    if (sent.outcome === 'disabled') reportNotice({ message: t('attention.disabled', { name: target.nickname }), icon: 'notifications-off' });
    else reportSuccess(t('attention.sent', { name: target.nickname }));
  } catch (error) {
    if (isRateLimited(error)) reportNotice({ message: t('attention.wait'), icon: 'hourglass-empty' });
    else reportError(null, t('attention.unavailable'));
  }
}

/** "Chamar para o canal de voz": the server hosting the call decides which channel that is. */
export async function inviteToVoice(app: MonkyApp, target: Target): Promise<void> {
  const call = app.call;
  const channel = call?.session.stores.server.getChannel(call.channelId);
  if (!call || call.isEnded || !channel) return reportError(null, t('voiceInvite.unavailable'));
  try {
    const sent = await call.session.client.sendRequest<VoiceInviteSentPayload>(MessageType.VOICE_INVITE_SEND, { targetUserId: target.id });
    if (sent.outcome === 'disabled') reportNotice({ message: t('voiceInvite.disabled', { name: target.nickname }), icon: 'notifications-off' });
    else reportSuccess(t('voiceInvite.sent', { name: target.nickname, channel: channel.name }));
  } catch (error) {
    if (voiceInviteFailure(error instanceof ProtocolRequestError ? error.code : undefined) === 'wait') {
      reportNotice({ message: t('voiceInvite.wait'), icon: 'hourglass-empty' });
    } else reportError(null, t('voiceInvite.unavailable'));
  }
}

/** "Pedir para ver a partida": the player hears it in their call; their answer comes back as a notice. */
export async function askToWatchGame(app: MonkyApp, target: Target): Promise<void> {
  const call = app.call;
  if (!call || call.isEnded) return reportError(null, t('gameShare.unavailable'));
  try {
    const sent = await call.session.client.sendRequest<GameShareRequestSentPayload>(MessageType.GAME_SHARE_REQUEST, { targetUserId: target.id });
    askedGames.set(sent.shareRequestId, target.nickname);
    reportNotice({ message: t('gameShare.sent', { name: target.nickname }), icon: 'sports-esports' });
  } catch (error) {
    if (isRateLimited(error)) reportNotice({ message: t('gameShare.wait'), icon: 'hourglass-empty' });
    else reportError(null, t('gameShare.unavailable'));
  }
}

/** A moderator's "Mutar microfone" or "Ensurdecer": the person's own mute, which they may undo. */
export async function softMute(session: MobileSession, target: Target, action: SoftMuteAction): Promise<void> {
  const deafen = action === 'deafen';
  try {
    const response = await session.client.sendRequest<unknown>(MessageType.ADMIN_SOFT_MUTE_USER,
      { targetUserId: target.id, action } satisfies AdminSoftMuteUserPayload);
    const result = adminSoftMuteResultSchema.safeParse(response);
    if (!result.success) throw new Error('Invalid soft mute result.');
    if (result.data.outcome === 'already') {
      reportNotice({ message: t(deafen ? 'softMute.alreadyDeafened' : 'softMute.alreadyMuted', { name: target.nickname }) });
    } else reportSuccess(t(deafen ? 'softMute.sentDeafen' : 'softMute.sent', { name: target.nickname }));
  } catch {
    reportError(null, t(deafen ? 'softMute.unavailableDeafen' : 'softMute.unavailable'));
  }
}

/** What a call for attention and an invitation to a voice channel both carry. */
function attentionPayload(value: unknown): { nickname: string; channelId: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const nickname = 'nickname' in value ? value.nickname : undefined;
  const channelId = 'channelId' in value ? value.channelId : undefined;
  return typeof nickname === 'string' && typeof channelId === 'string' ? { nickname, channelId } : null;
}

function answeredPayload(value: unknown): { id: string; accepted: boolean } | null {
  if (typeof value !== 'object' || value === null) return null;
  const id = 'shareRequestId' in value ? value.shareRequestId : undefined;
  const outcome = 'outcome' in value ? value.outcome : undefined;
  return typeof id === 'string' ? { id, accepted: outcome === 'accepted' } : null;
}

/**
 * The live actions others take on this phone's call: being called, being muted
 * or deafened by a moderator, and the answer to watching someone's game. What
 * changes in the call happens here; what the person is told, in the app's notices.
 */
export function bindVoiceActions(session: MobileSession, app: MonkyApp): () => void {
  const aboutCall = (channelId: string): boolean => {
    const call = app.call && !app.call.isEnded ? app.call : null;
    return isAboutCurrentCall({
      origin: session.key, channelId, voiceSessionKey: call?.session.key ?? null, currentVoiceChannelId: call?.channelId ?? null,
    });
  };
  const unbind = [
    session.events.on(`message.${MessageType.VOICE_ATTENTION_RECEIVED}`, (value: unknown) => {
      const payload = attentionPayload(value);
      if (!payload || !acceptsAttentionCall({
        enabled: preferences().voiceAttention, origin: session.key, channelId: payload.channelId,
        voiceSessionKey: app.call && !app.call.isEnded ? app.call.session.key : null, currentVoiceChannelId: app.call?.channelId ?? null,
      })) return;
      app.bus.emit('voice.attention_received', { nickname: payload.nickname });
    }),
    session.events.on(`message.${MessageType.VOICE_INVITE_RECEIVED}`, (value: unknown) => {
      const payload = attentionPayload(value);
      if (!payload || !acceptsVoiceInvite({
        enabled: preferences().voiceAttention,
        channelVisible: session.stores.server.getChannel(payload.channelId)?.type === 'VOICE',
        alreadyThere: aboutCall(payload.channelId),
      })) return;
      app.bus.emit('voice.invite_received', { nickname: payload.nickname, key: session.key, channelId: payload.channelId });
    }),
    session.events.on(`message.${MessageType.VOICE_SOFT_MUTED}`, (value: unknown) => {
      const parsed = voiceSoftMutedSchema.safeParse(value);
      const call = app.call;
      if (!parsed.success || !call || !aboutCall(parsed.data.channelId)) return;
      const { nickname, action } = parsed.data;
      if (action === 'deafen') {
        if (call.isDeafened) return;
        call.setDeafened(true);
        if (!call.isDeafened) return;
      } else {
        if (call.isMuted) return;
        call.setMuted(true);
        if (!call.isMuted) return;
      }
      app.bus.emit('voice.soft_muted', { nickname, action });
    }),
    session.events.on(`message.${MessageType.GAME_SHARE_ANSWERED}`, (value: unknown) => {
      const payload = answeredPayload(value);
      const name = payload ? askedGames.get(payload.id) : undefined;
      if (!payload || name === undefined) return;
      askedGames.delete(payload.id);
      reportNotice({ message: payload.accepted ? t('gameShare.accepted', { name }) : t('gameShare.notAccepted'), icon: 'sports-esports' });
    }),
  ];
  return () => unbind.forEach(off => off());
}

/** Tells every server that negotiated it whether this phone receives "Chamar a atenção". */
export function sendVoiceAttentionPreference(app: MonkyApp, enabled: boolean): void {
  for (const session of app.allSessions()) {
    if (session.client.getStatus() !== 'CONNECTED') continue;
    if (!session.stores.server.serverDetails?.protocol?.features.includes('voice-attention')) continue;
    session.client.send(MessageType.VOICE_ATTENTION_PREFERENCE, { enabled });
  }
}
