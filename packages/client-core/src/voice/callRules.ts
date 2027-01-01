import type { VoiceUserJoinedPayload } from '@monky/shared';
import type { ParticipantManager, ParticipantViewModel } from '../state/ParticipantManager';

/**
 * Whether this peer is in the very call we are in right now (#466).
 *
 * The server relays RTC signals by session id alone, without checking voice
 * channels, so this is the only place that can tell an offer belonging to our
 * call apart from one left over from a call that has already moved on. The
 * join broadcast always reaches us before any signal from that peer: both
 * travel the same socket, queued by the server while it handles the join.
 */
export function isPeerInCall(participants: ParticipantManager, channelId: string | null, peerSessionId: string): boolean {
  if (!channelId) return false;
  return participants.get(peerSessionId)?.voiceState?.channelId === channelId;
}

/**
 * Another device of our own in the same call. It is still linked, so its
 * camera works; its microphone is never played, or the speakers of one device
 * would feed the microphone of the other (#309).
 */
export function isOwnOtherDevice(
  participants: ParticipantManager, me: { userId: string | undefined; sessionId: string }, peerSessionId: string,
): boolean {
  if (!me.userId || peerSessionId === me.sessionId) return false;
  return participants.get(peerSessionId)?.user.id === me.userId;
}

/** How someone's media link stands, for the icon beside their name: failed, still connecting or through the server's relay. */
export function participantConnectionIndicators(p: ParticipantViewModel, isSfu: boolean, isLocal: boolean) {
  if (isSfu) {
    const health = p.voiceState?.connectionHealth ?? 'connecting';
    return { isPeerFailed: health === 'failed', isConnecting: health === 'connecting' || health === 'reconnecting', isRelayed: false };
  }
  const isPeerFailed = !isLocal && (p.peerConnectionFailed ?? false);
  const isConnecting = !isLocal && !isPeerFailed && (p.isConnecting ?? false);
  return { isPeerFailed, isConnecting, isRelayed: !isLocal && !isPeerFailed && !isConnecting && (p.isRelayed ?? false) };
}

/** The server admitted this very session and member into the room that was asked for, with its moderation. */
export function isVoiceAdmissionFor(
  joined: VoiceUserJoinedPayload, me: { userId: string; sessionId: string }, channelId: string,
): boolean {
  return joined.sessionId === me.sessionId && joined.userId === me.userId && joined.channelId === channelId
    && joined.voiceState?.sessionId === me.sessionId && joined.voiceState.userId === me.userId
    && joined.voiceState.channelId === channelId && typeof joined.voiceState.serverMuted === 'boolean'
    && typeof joined.voiceState.serverDeafened === 'boolean' && Array.isArray(joined.participants);
}
