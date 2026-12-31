import { z } from 'zod';
import { PROTOCOL_VERSION } from './constants.js';
import type { UserActivity } from './models.js';

// Raise the affected floor for security or wire-breaking changes; additive
// features only raise PROTOCOL_VERSION and are negotiated independently.
// Protocol 26 introduced the native 4K/80 Mbps bounds and H.264 negotiation.
// Protocol 28 adds screen codec metadata to strict source/signaling schemas.
// Older clients cannot safely decode AV1 or accept those descriptors.
// Protocol 29 adds private screen audiences and 1080p240/4K120 profile bounds.
// Protocol 31 adds mixed categories and the FORUM channel kind.
// Channel permissions require clients to revoke cached content independently of visibility.
// Protocol 36 adds the negotiated human-only DM relay.
// role-deny: 36.1 roles carry allow/deny over Everyone; clients without it receive legacy full masks.
// role-grants: roles only grant on top of Everyone and add up; clients with only role-deny receive nothing denied.
// game-activity: USER_UPDATE_ACTIVITY and UserSummary.activity (#675); peers without it never see the game.
// game-share-request: GAME_SHARE_* (#763); asking requires it on both ends, so older peers never get prompts.
// channel-tree-order: categories and loose channels share one root order, sent as one CHANNEL_REORDER with categoryId null.
// poll-voters: polls carry anonymity and voters, votes can be withdrawn; other clients receive the earlier poll shape.
// poll-edit: the creator or a server manager may change an open poll; reset answers receive new ids.
// Protocol 37 adds the pre-authentication BOT_DIAGNOSTIC; older servers answer it as a malformed message.
// Protocol 38 adds local-youtube-playlist: bots learn the server relays youtube.playlist, and the server
// only offers it to executors that negotiated it, because older clients silently drop unknown offers.
// server-audit: SERVER_AUDIT_GET reads the audit log; clients without it never show the menu, and older
// servers would answer the unknown request as malformed.
// bot-manifest-url: bot settings summaries carry the manifest URL used at installation, only for people who
// manage bots; clients without it never receive the field their strict summary schema would reject.
// screen-shares-8: a session may publish up to SCREEN_SHARE_LIMITS.maximum screens; clients without it are sent
// only the first SCREEN_SHARE_LIMITS.legacy of each person, which is what their native roster accepts.
// voice-user-limit: a voice channel's maxParticipants is an optional limit shown next to its name, 0 meaning
// none. Older servers capped every room at a hidden 10, so clients only offer the setting when it is negotiated.
// afk-channel: ServerDetails.afkChannelId/afkTimeoutSeconds, the AFK settings and VOICE_AFK. Servers refuse entry into
// the AFK room on purpose; older clients list it as an ordinary room and, as on any refused switch there, leave their call.
// Protocol 39 adds bot-storage: the server_storage and device_storage capabilities and BOT_STORAGE_*. Peers
// without it never see those capability names, which their strict enum rejects, and keep them untouched.
// Protocol 40 adds message-forward: CHAT_SEND accepts `forward` and messages carry `forwarded`. Only peers that
// negotiated it receive the field; older servers ignore `forward`, so clients only offer the badge when negotiated.
// user-brb: USER_UPDATE_BRB and UserSummary.brb, the "Volto já" status. Older servers drop the auth flag and are never
// sent the update, and peers without it never receive the field, so they keep seeing the person as online.
// custom-status: USER_UPDATE_CUSTOM_STATUS and UserSummary.customStatus, the person's own status, negotiated the same way.
// bot-key-proof: a bot that offers it explicitly is sent AUTH_CHALLENGE and signs botAuthChallenge() with its private
// key. After one valid proof the server refuses that bot without one; bots that never offered it sign in as before.
// voice-move-id: ADMIN_MOVE_USER carries a moveId the moved client repeats in the VOICE_JOIN following it, so the server
// refuses (VOICE_MOVE_SUPERSEDED) a join that a second move overtook, instead of undoing that move (#841). Clients
// without it are sent no id and join as before.
// forum-cursor: FORUM_LIST accepts `after` and FORUM_LIST_RESULT carries `nextCursor`, so a page starts after the last post
// read instead of at an offset that posts moving meanwhile shift. Older servers reject `after`, so clients keep `offset`.
// server-key-auth: a person that offers it explicitly is sent the server's key and its signature in AUTH_CHALLENGE and
// signs memberAuthChallenge(), bound to that key (#821). After one bound login the server refuses that member without one,
// and the app refuses a server it saw with a key once that then presents none or another. Servers that never presented a
// key keep the bare nonce, and so do people that never offered the feature.
// Protocol 41 adds event-history-cursor: ended events are read in bounded pages or revalidated by id.
// Older servers only offer a capped whole snapshot, so clients never request progressive history from them.
// Protocol 42 adds channel-typing: transient CHAT_TYPING updates, only between
// people who negotiated it; no message content is transmitted or persisted.
export const MIN_CLIENT_PROTOCOL = 35;
/**
 * First release whose protocol reaches MIN_CLIENT_PROTOCOL. The app never offers to go back past it, since an older
 * version can no longer join current servers. Raise it together with MIN_CLIENT_PROTOCOL.
 */
export const OLDEST_CLIENT_RELEASE = '35.0.8-beta';
export const MIN_BOT_PROTOCOL = 24;
export const PROTOCOL_FEATURES = ['chat-blocks', 'message-length-setting', 'chat-delivery', 'message-delete-undo', 'screen-viewers', 'server-community', 'message-search', 'forums', 'native-polls', 'native-live-forms', 'recent-sounds', 'dm-relay', 'role-deny', 'role-grants', 'game-activity', 'game-share-request', 'channel-tree-order', 'poll-voters', 'poll-edit', 'local-youtube-playlist', 'server-audit', 'bot-manifest-url', 'screen-shares-8', 'voice-user-limit', 'afk-channel', 'bot-storage', 'message-forward', 'user-brb', 'custom-status', 'bot-key-proof', 'voice-move-id', 'forum-cursor', 'feature-unavailable', 'server-key-auth', 'event-history-cursor', 'identity-sessions', 'guest-membership', 'identity-bans', 'miniapp-browser', 'identity-ban-history', 'miniapp-browser-broadcast', 'miniapp-browser-host', 'voice-attention', 'voice-soft-mute', 'server-sound-pack', 'game-activity-detected', 'owner-claim', 'channel-typing', 'server-files', 'message-conceal', 'miniapp-platforms', 'voice-invite', 'voice-call-time'] as const;
// identity-sessions: online sessions of one's own identity, with per-server disconnect.
// guest-membership: temporary signed identities never remain members after their last live socket.
// identity-bans: identity moderation and private notices before any server content is delivered.
// identity-ban-history: bounded moderation history with preserved actors and snapshot-bound revocation.
// voice-attention: VOICE_ATTENTION_* and the voiceAttentionOff auth flag, "Chamar a atenção" of someone in the same
// voice channel. Only devices that negotiated it are called, and older servers drop the flag and never offer the action.
// voice-soft-mute: ADMIN_SOFT_MUTE_USER, ADMIN_SOFT_MUTE_RESULT and VOICE_SOFT_MUTED. Someone with Mute Members (or Deafen
// Members) turns off another person's microphone (or audio) as a personal mute (or deafen) they can undo. Only devices that negotiated it are asked, since an older
// app would ignore the request, and clients only offer the action to servers that negotiated it.
// server-sound-pack: ServerDetails.soundPack, SERVER_SOUND_SET/REMOVE and SERVER_SOUND_PACK_UPDATED, the app sounds a
// server replaces for its members. Apps without it never receive the pack and keep their own sounds.
// game-activity-detected: USER_UPDATE_ACTIVITY accepts `source: 'detected'`, games found outside Steam. It gates what a
// server accepts, so clients only publish such a game where it is negotiated. Peers are not projected: clients that
// only negotiated game-activity read the name and start of any source and fall back to the generic icon.
// owner-claim: AUTH_CONNECT carries ownerClaim, the secret of the owner link `monky create` prints. While a claim is pending,
// only its holder becomes owner (once) and a wrong or used claim is refused with OWNER_CLAIM_INVALID; older servers drop the
// field and admit an ordinary member, so clients only promise ownership where it is negotiated.
// server-files: SERVER_FILES_LIST/DELETE, the chat files a manager of the server lists and removes, and
// AttachmentMeta.removedBy. Older servers would answer the requests as malformed, so clients only offer the list and
// "Delete file" where it is negotiated. The field goes to everyone: an older app reads the removed file as expired.
// message-conceal: CHAT_SEND accepts `conceal`, CHAT_CONCEAL hides or shows a sent message, and messages carry `concealed`.
// People without it are sent MESSAGE_CONCEALED_NOTICE instead of the content (their own messages stay readable, or editing
// one would overwrite it), and clients refuse to send a hidden message to a server that would publish it openly.
// miniapp-platforms: BOT_SCREEN_CREATE and the miniapp snapshots carry `platforms`, where its developer made it to work.
// Their schemas are strict, so bots omit it for servers without the feature and people without it never receive it.
// voice-invite: VOICE_INVITE_*, "Chamar para o canal de voz" of someone online who is in no voice channel. Only devices that
// negotiated it are invited, following the voice-attention preference, and clients only offer the action where it is negotiated.
// voice-call-time: VoiceParticipantState.callElapsedMs, how long the call of that room has been going. Peers without it never
// receive the field, and clients show no clock on a server without it.
export type ProtocolFeature = typeof PROTOCOL_FEATURES[number];
/**
 * Whether a server that negotiated `features` accepts this game on someone's
 * card. Games found outside Steam need game-activity-detected; clearing (null)
 * only needs game-activity.
 */
export function serverAcceptsActivity(activity: UserActivity | null, features: readonly string[]): boolean {
  if (!features.includes('game-activity')) return false;
  return activity?.source !== 'detected' || features.includes('game-activity-detected');
}
/**
 * What a bot is offered, listed rather than subtracted: a new feature is only
 * for people until someone decides a bot needs it too.
 */
export const BOT_PROTOCOL_FEATURES = [
  'message-length-setting', 'server-community', 'local-youtube-playlist', 'bot-storage', 'bot-key-proof', 'feature-unavailable',
  'miniapp-browser', 'miniapp-browser-broadcast', 'miniapp-platforms',
] as const satisfies readonly ProtocolFeature[];
export const protocolOfferSchema = z.object({
  minimumVersion: z.number().int().positive(),
  features: z.array(z.string().min(1).max(80)).max(64),
});
export interface ProtocolOffer { minimumVersion: number; features: string[] }
export interface ProtocolAgreement extends ProtocolOffer { version: number }
export function createProtocolOffer(kind: 'client' | 'bot'): ProtocolOffer {
  return kind === 'bot'
    ? { minimumVersion: MIN_BOT_PROTOCOL, features: [...BOT_PROTOCOL_FEATURES] }
    : { minimumVersion: MIN_CLIENT_PROTOCOL, features: [...PROTOCOL_FEATURES] };
}
export function negotiateProtocol(version: unknown, offer: unknown, kind: 'client' | 'bot'): ProtocolAgreement | null {
  const minimumVersion = kind === 'bot' ? MIN_BOT_PROTOCOL : MIN_CLIENT_PROTOCOL;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < minimumVersion) return null;
  const parsed = offer === undefined ? undefined : protocolOfferSchema.safeParse(offer);
  if (parsed && (!parsed.success || parsed.data.minimumVersion > PROTOCOL_VERSION || parsed.data.minimumVersion > version)) return null;
  if (version > PROTOCOL_VERSION && !parsed?.success) return null;
  const offered: readonly string[] = parsed?.success ? parsed.data.features : version === PROTOCOL_VERSION ? PROTOCOL_FEATURES : [];
  return { version: PROTOCOL_VERSION, minimumVersion,
    features: createProtocolOffer(kind).features.filter(feature => offered.includes(feature)) };
}
export function legacyProtocolFallback(version: unknown, kind: 'client' | 'bot'): number | null {
  const minimum = kind === 'bot' ? MIN_BOT_PROTOCOL : MIN_CLIENT_PROTOCOL;
  return typeof version === 'number' && Number.isSafeInteger(version) && version >= minimum && version < PROTOCOL_VERSION
    ? version : null;
}
