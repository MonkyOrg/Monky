import {
  MessageType,
  Permission,
  chatReactionEventSchema,
  chatTypingEventSchema,
  nativePollSchema,
  serverSoundPackUpdatedSchema,
  type AuthSuccessPayload,
  type ChatMessage,
} from '@monky/shared';
import type { ChatStore } from '../chat/ChatStore';
import { serverMentionMatcher } from '../chat/mentions';
import { chatMessageNotice, mentionsMember, type ResolvedChatSoundMode } from '../chat/notificationPolicy';
import type { ProtocolClient } from '../connection/ProtocolClient';
import type { ProtocolClientEvents } from '../connection/events';
import type { EventChannel } from '../events/EventBus';
import type { ParticipantManager } from '../state/ParticipantManager';
import type { ServerStore } from '../state/ServerStore';

/** The state of one server, as the views read it; one bundle per connected server (#400). */
export interface SessionStores {
  readonly server: ServerStore;
  readonly chat: ChatStore;
  readonly participants: ParticipantManager;
}

/**
 * Fills the stores of the server that just signed this user in: the server,
 * its members and who is in each voice room.
 */
export function hydrateServerSession(stores: SessionStores, payload: AuthSuccessPayload): void {
  const { server, chat, participants } = stores;
  chat.typing.clear();
  chat.setCommandUsageScope({ serverId: payload.server.id, callerId: payload.currentUser.id });
  server.setServerDetails(payload.server, payload.currentUser);
  server.updateVoiceRestrictions(payload.currentUser.id, payload.voiceRestrictions);
  // Seed unread @-mention badges, including mentions received while this user was offline (#14).
  chat.setMentions(payload.server.mentionedChannelIds ?? []);
  participants.clear();
  participants.setUsers(payload.server.members);
  const knownVoiceUsers = new Map(payload.server.knownMembers?.map((user) => [user.id, user]));
  for (const state of Object.values(payload.server.voiceStates)) {
    // Invisible users are absent from the online member list, but their
    // physical voice session still exists and can still carry media.
    if (!participants.get(state.sessionId)) {
      const user = knownVoiceUsers.get(state.userId);
      if (user) participants.addUser({ ...user, sessionId: state.sessionId });
    }
    participants.updateVoiceState(state);
  }
}

/**
 * Applies an access change to the chat: a channel that can no longer be read
 * leaves the chat, and one where the member can no longer write or use bots
 * finishes the commands still running there. Without channels, every channel
 * of the server is checked.
 */
export function reconcileChannelAccess(stores: Pick<SessionStores, 'server' | 'chat'>, channelIds?: readonly string[]): void {
  const { server, chat } = stores;
  const ids = channelIds ?? (server.serverDetails?.channels ?? []).map((channel) => channel.id);
  for (const channelId of ids) {
    if (!server.hasPermission(Permission.READ_MESSAGES, channelId)) chat.revokeChannel(channelId);
    else if (!server.hasPermission(Permission.SEND_MESSAGES, channelId)
      || !server.hasPermission(Permission.USE_BOT_COMMANDS, channelId)) chat.finishChannelInvocations(channelId);
  }
}

/** What an app adds to the state of a session: what it shows the person. */
export interface SessionStateHooks {
  /** How messages of a channel call for attention (#153). */
  chatSoundMode?(channelId: string): ResolvedChatSoundMode;
  /** Whether the channel's conversation is on screen right now. */
  isViewing?(channelId: string): boolean;
  /** A message from someone else that asks for attention: a cue, a notification. */
  noticed?(message: ChatMessage, notice: { sound: boolean; mention: boolean }): void;
  /** Every message from someone else as it arrives, whether or not it asks for attention: what a screen reader is told. */
  received?(message: ChatMessage, context: { viewing: boolean; isMention: boolean }): void;
  /** This member was removed from the server. */
  kicked?(): void;
}

/**
 * Keeps one session's stores in step with its connection: members, roles,
 * channels, settings, chat and who is in each voice room. `events` is the bus
 * this session's connection publishes on; the phone gives each server its own.
 */
export function bindServerSessionState(
  events: EventChannel<ProtocolClientEvents>,
  client: Pick<ProtocolClient, 'send' | 'isLocalVoiceLeaveAcknowledgement'>,
  stores: SessionStores,
  hooks: SessionStateHooks = {},
): () => void {
  const { server, chat, participants } = stores;
  const reconcile = (channelIds?: readonly string[]) => reconcileChannelAccess(stores, channelIds);
  const unbind = [
    events.on('network.connected', payload => hydrateServerSession(stores, payload)),
    events.on('network.status', status => {
      if (status === 'CONNECTED') return;
      chat.typing.clear();
      chat.finishAllInvocations('caller_disconnected');
      chat.setCommands([]);
    }),
    events.on(`message.${MessageType.SERVER_SETTINGS_UPDATED}`, payload => {
      server.applySettings(payload);
      server.setTurnAvailability(payload.turnAvailability);
    }),
    events.on(`message.${MessageType.SERVER_SOUND_PACK_UPDATED}`, (payload?: unknown) => {
      const update = serverSoundPackUpdatedSchema.safeParse(payload);
      if (update.success) server.setSoundPack(update.data.soundPack);
    }),
    events.on(`message.${MessageType.USER_JOINED}`, payload => {
      server.addMember(payload.user);
      participants.addUser(payload.user);
    }),
    events.on(`message.${MessageType.ROLES_LIST}`, payload => {
      server.updateRoles(payload.roles, payload.userRoles, payload.everyonePermissions);
      reconcile();
    }),
    events.on(`message.${MessageType.USER_LEFT}`, payload => {
      chat.typing.clearUser(payload.userId, payload.sessionId);
      if (payload.sessionId) participants.removeUser(payload.sessionId);
      // Only drop the member row once the person has no device left online (#309).
      if (participants.getSessionsOfUser(payload.userId).length === 0) {
        if (server.knownMembers.get(payload.userId)?.isBot) chat.finishBotInvocations(payload.userId);
        server.removeMember(payload.userId);
      }
    }),
    events.on(`message.${MessageType.MEMBER_KICKED}`, payload => {
      chat.typing.clearUser(payload.userId);
      if (payload.userId === server.currentUser?.id) {
        hooks.kicked?.();
        return;
      }
      server.removeMemberCompletely(payload.userId);
      // A kick takes every device of that person down at once (#309).
      for (const session of participants.getSessionsOfUser(payload.userId)) {
        participants.removeUser(session.user.sessionId || session.user.id);
      }
    }),
    events.on(`message.${MessageType.USER_CONNECTION_STATE}`, payload => {
      if (payload.status === 'reconnecting') chat.typing.clearUser(payload.userId, payload.sessionId);
      if (payload.sessionId) participants.setReconnecting(payload.sessionId, payload.status === 'reconnecting');
    }),
    events.on(`message.${MessageType.USER_UPDATED}`, payload => {
      server.updateMember(payload.user);
      participants.updateUser(payload.user);
      if (payload.user.id === server.currentUser?.id) server.updateCurrentUser(payload.user);
    }),
    events.on(`message.${MessageType.CHANNEL_CREATED}`, payload => server.addChannel(payload.channel)),
    events.on(`message.${MessageType.CHANNEL_DELETED}`, payload => {
      server.removeChannel(payload.channelId);
      chat.revokeChannel(payload.channelId);
    }),
    events.on(`message.${MessageType.CHANNEL_UPDATED}`, payload => {
      server.updateChannel(payload.channel);
      reconcile([payload.channel.id]);
    }),
    events.on(`message.${MessageType.CHANNELS_REORDERED}`, payload => server.applyChannelPositions(payload.positions)),
    events.on(`message.${MessageType.CATEGORIES_UPDATED}`, payload => {
      server.setCategories(payload.categories);
      reconcile();
    }),
    events.on(`message.${MessageType.CHAT_TYPING}`, (payload?: unknown) => {
      const parsed = chatTypingEventSchema.safeParse(payload);
      if (!parsed.success || !server.serverDetails?.protocol?.features.includes('channel-typing')) return;
      const event = parsed.data;
      if (event.userId === server.currentUser?.id || !server.getChannel(event.channelId) ||
          !server.hasPermission(Permission.READ_MESSAGES, event.channelId)) return;
      chat.typing.update(event);
    }),
    events.on(`message.${MessageType.CHAT_MESSAGE}`, message => {
      if (!server.hasPermission(Permission.READ_MESSAGES, message.channelId)) return;
      chat.addMessage(message);
      const me = server.currentUser;
      // Own and system messages call no attention to themselves.
      if (message.isSystem || !me || message.userId === me.id || !server.canUserReadChannel(me.id, message.channelId)) return;
      const isMention = mentionsMember(message, serverMentionMatcher(server), me.nickname || '');
      const viewing = hooks.isViewing?.(message.channelId) ?? false;
      const notice = chatMessageNotice({
        soundMode: hooks.chatSoundMode?.(message.channelId) ?? 'all', isMention, foreground: true, viewing,
      });
      if (notice.unread) chat.markUnread(message.channelId);
      if (notice.mention === 'read') client.send(MessageType.CHAT_MENTIONS_READ, { channelId: message.channelId });
      else if (notice.mention === 'badge') chat.markMention(message.channelId);
      if (notice.sound || isMention) hooks.noticed?.(message, { sound: notice.sound, mention: isMention });
      hooks.received?.(message, { viewing, isMention });
    }),
    events.on(`message.${MessageType.CHAT_HISTORY}`, payload => {
      if (!server.hasPermission(Permission.READ_MESSAGES, payload.channelId)) return;
      chat.setHistory(payload.channelId, payload.messages, payload.aroundMessageId);
    }),
    ...[MessageType.CHAT_REACTION_ADDED, MessageType.CHAT_REACTION_REMOVED].map(type =>
      events.on(`message.${type}`, (payload?: unknown) => {
        const parsed = chatReactionEventSchema.safeParse(payload);
        if (parsed.success) chat.updateReaction(parsed.data, type === MessageType.CHAT_REACTION_ADDED);
      })),
    // An edit or a deletion: nothing new was said, so nothing calls attention to it (#504).
    events.on(`message.${MessageType.CHAT_MESSAGE_UPDATED}`, payload => {
      if (payload?.message && server.hasPermission(Permission.READ_MESSAGES, payload.message.channelId)) chat.updateMessage(payload.message);
    }),
    events.on(`message.${MessageType.POLL_UPDATED}`, (payload?: unknown) => {
      const poll = nativePollSchema.safeParse(payload);
      if (poll.success && server.hasPermission(Permission.READ_MESSAGES, poll.data.channelId)) chat.updatePoll(poll.data);
    }),
    events.on(`message.${MessageType.VOICE_USER_JOINED}`, payload => {
      if (payload.user) participants.addUser(payload.user);
      if (payload.participants) participants.reconcileVoiceChannel(payload.channelId, payload.participants);
      participants.updateVoiceState(payload.voiceState);
    }),
    events.on(`message.${MessageType.VOICE_USER_LEFT}`, payload => {
      // The reply to this device's own leave belongs to its call: a newer admission may already be under way.
      if (client.isLocalVoiceLeaveAcknowledgement(payload)) return;
      participants.removeVoiceState(payload.sessionId);
    }),
    events.on(`message.${MessageType.VOICE_STATE_CHANGED}`, payload => participants.updateVoiceState(payload.voiceState)),
    events.on(`message.${MessageType.VOICE_RESTRICTIONS_UPDATED}`, payload => server.updateVoiceRestrictions(payload.userId, payload)),
  ];
  return () => {
    unbind.forEach(off => off());
    chat.typing.clear();
  };
}
