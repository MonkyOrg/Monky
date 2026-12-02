import {
  AUTOMATION_TOOLS, AutomationError, MessageType, Permission, communitySnapshotSchema, eventResultSchema, nativePollCreateSchema,
  type AutomationCommand, type AutomationData, type ChatMessage, type ForumListResult, type ForumPostSaved,
} from '@monky/shared';
import { saveCommunityEvent } from '../communityEvents';
import { fetchNativePoll, submitNativePollVote } from '../../views/nativePoll';
import { automationForumPost, automationMessage, automationPoll } from './automationProjection';
import type { AutomationSession } from './automationSession';

const COMMUNITY_TOOLS = [
  'list_channels', 'list_members', 'list_events', 'create_event', 'list_forum_posts', 'create_forum_post',
  'get_poll', 'create_poll', 'vote_poll',
] as const;
export type CommunityCommand = Extract<AutomationCommand, { tool: typeof COMMUNITY_TOOLS[number] }>;
const communityTools: ReadonlySet<string> = new Set(COMMUNITY_TOOLS);

export function isCommunityCommand(command: AutomationCommand): command is CommunityCommand {
  return communityTools.has(command.tool);
}

export async function runCommunityTool(call: AutomationSession, command: CommunityCommand): Promise<AutomationData> {
  const { client, store, session } = call;
  switch (command.tool) {
    case 'list_channels':
      return { channels: (store.serverDetails?.channels ?? []).map(channel => ({
        id: channel.id, name: channel.name, type: channel.type, forumId: channel.forumId ?? null,
        unread: session.chatStore.hasUnread(channel.id), mentioned: session.chatStore.hasMention(channel.id),
        // A person on several devices is one participant.
        voiceParticipants: channel.type === 'VOICE' ? [...new Map(session.participants.getInVoiceChannel(channel.id)
          .map(participant => [participant.user.id, { id: participant.user.id, nickname: participant.user.nickname }])).values()] : [],
      })) };
    case 'list_members':
      return { members: store.getMembersInDisplayOrder().map(member => ({
        id: member.id, nickname: member.nickname, status: member.status ?? 'OFFLINE', isBot: !!member.isBot,
        roles: store.getUserRoleIds(member.id).flatMap(roleId => store.roles.find(role => role.id === roleId)?.name ?? []),
        customStatus: [member.customStatus?.emoji, member.customStatus?.text].filter(Boolean).join(' ') || null,
      })) };
    case 'list_events': {
      call.requireFeature('server-community');
      const snapshot = communitySnapshotSchema.parse(await call.requests.send(id => client.sendRequest(MessageType.COMMUNITY_GET, {}, id)));
      return AUTOMATION_TOOLS.list_events.output.parse({ events: snapshot.events.filter(event => event.status === 'scheduled' || event.status === 'active') });
    }
    case 'create_event': {
      call.requirePermission(Permission.MANAGE_EVENTS);
      call.requireFeature('server-community');
      const event = await call.requests.send(id => saveCommunityEvent(client, { ...command.args.event, repeat: 'none' }, id));
      return AUTOMATION_TOOLS.create_event.output.parse(eventResultSchema.parse(event));
    }
    case 'list_forum_posts': {
      const { channelId, query, sort, offset } = command.args;
      call.requireFeature('forums');
      call.requireChannel(channelId, 'FORUM');
      call.requirePermission(Permission.READ_MESSAGES, channelId);
      const result = await call.requests.send(id => client.sendRequest<ForumListResult>(MessageType.FORUM_LIST, { channelId, query, sort, offset }, id));
      return { posts: result.posts.map(automationForumPost), hasMore: result.hasMore, nextOffset: result.nextOffset };
    }
    case 'create_forum_post': {
      const { channelId, title, content } = command.args;
      call.requireFeature('forums');
      call.requireChannel(channelId, 'FORUM');
      call.requirePermission(Permission.SEND_MESSAGES, channelId);
      const attachmentIds = await call.upload(channelId);
      const result = await call.requests.send(id => client.sendRequest<ForumPostSaved>(MessageType.FORUM_CREATE_POST, {
        id: crypto.randomUUID(), channelId, title, content, ...(attachmentIds ? { attachmentIds } : {}),
      }, id));
      return { post: automationForumPost(result.post) };
    }
    case 'get_poll':
    case 'vote_poll': {
      call.requireFeature('native-polls');
      const { pollId } = command.args;
      const poll = await call.requests.send(id => command.tool === 'vote_poll'
        ? submitNativePollVote(client, pollId, command.args.optionIds, id) : fetchNativePoll(client, pollId, id));
      call.ensureCurrent();
      call.requirePermission(Permission.READ_MESSAGES, poll.channelId);
      return { poll: automationPoll(poll) };
    }
    case 'create_poll': {
      const { channelId, clientMessageId, question, options, allowMultiple, anonymousVotes, durationMinutes, maxVoters } = command.args;
      call.requireFeature('native-polls');
      if (anonymousVotes !== undefined) call.requireFeature('poll-voters');
      call.requirePermission(Permission.SEND_MESSAGES, channelId);
      call.requirePermission(Permission.READ_MESSAGES, channelId);
      const payload = nativePollCreateSchema.safeParse({
        channelId, clientMessageId, question, allowMultiple, anonymousVotes, durationMinutes, maxVoters,
        options: options.map(label => ({ label, emoji: null })),
      });
      if (!payload.success) throw new AutomationError('invalid_input');
      const result = await call.requests.send(id => client.sendRequest<ChatMessage>(MessageType.POLL_CREATE, payload.data, id, 30_000));
      call.ensureCurrent();
      if (result.channelId !== channelId || !result.poll) throw new AutomationError('failed');
      return { message: automationMessage(call.sessionRef, result, call.me) };
    }
  }
}
