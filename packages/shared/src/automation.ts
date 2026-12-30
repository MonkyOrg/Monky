import { z } from 'zod';
import { eventDefinitionSchema, eventSaveSchema, serverEventPublicSchema } from './serverCommunity.js';
import { LIMITS } from './constants.js';
import { reactionEmojiSchema } from './reactions.js';
import { DM_MAX_ATTACHMENTS, DM_MAX_FILE_BYTES_LIMIT, DM_MAX_MESSAGE_LENGTH } from './directMessages.js';

const id = z.string().min(1).max(256);
export const AUTOMATION_CAPABILITIES = ['read', 'send_messages', 'create_events', 'control_calls', 'files', 'direct_messages', 'update_status'] as const;
export const automationCapabilitySchema = z.enum(AUTOMATION_CAPABILITIES);
const capabilities = z.array(automationCapabilitySchema).max(AUTOMATION_CAPABILITIES.length);
const serverIds = z.array(id).max(128);
const session = z.object({ sessionRef: id }).strict();
const channel = session.extend({ channelId: id }).strict();
const messageRef = channel.extend({ messageId: id }).strict();
const timestamp = z.number().nonnegative();

/** Largest attachment returned inside an MCP response; bigger files are saved to disk instead. */
export const AUTOMATION_INLINE_MAX_BYTES = 10 * 1024 * 1024;
/** Local files an assistant may attach to one message, each within the DM ceiling; servers apply their own limit. */
export const AUTOMATION_UPLOAD_MAX_FILES = Math.min(LIMITS.MAX_ATTACHMENTS_PER_MESSAGE, DM_MAX_ATTACHMENTS);
export const AUTOMATION_UPLOAD_MAX_BYTES = DM_MAX_FILE_BYTES_LIMIT;
/** Longest a single wait for new messages may last: below the 30 s request deadline of the IPC bridge. */
export const AUTOMATION_WAIT_MAX_SECONDS = 20;

const filePaths = z.array(z.string().min(1).max(4096)).min(1).max(AUTOMATION_UPLOAD_MAX_FILES)
  .describe('Absolute paths of local files to attach. Requires the "files" permission.');

const attachment = z.object({
  id, kind: z.enum(['image', 'video', 'file']), name: z.string(), mimeType: z.string(), sizeBytes: z.number().int().nonnegative(),
  width: z.number().nullable(), height: z.number().nullable(), durationMs: z.number().nullable(),
  /** False once the server pruned the file to reclaim space; the message keeps its record. */
  available: z.boolean(),
}).strict();
const reaction = z.object({ emoji: z.string(), count: z.number().int().nonnegative(), reactedByMe: z.boolean() }).strict();
const message = z.object({
  id, channelId: id, userId: id, nickname: z.string(), content: z.string(), createdAt: z.number(),
  editedAt: z.number().nullable(), deleted: z.boolean(), isBot: z.boolean(), forwarded: z.boolean(),
  /** The author or a moderator hid it: readers only see it after choosing to. */
  hidden: z.boolean(),
  replyTo: z.object({ messageId: id, nickname: z.string(), content: z.string() }).strict().nullable(),
  reactions: z.array(reaction), attachments: z.array(attachment), pollId: id.nullable(),
}).strict();
const poll = z.object({
  id, messageId: id, channelId: id, question: z.string(), allowMultiple: z.boolean(),
  options: z.array(z.object({ id, label: z.string(), votes: z.number().int().nonnegative() }).strict()),
  totalVotes: z.number().int().nonnegative(), myVoteOptionIds: z.array(id).nullable(),
  closesAt: z.number().nullable(), closedAt: z.number().nullable(),
}).strict();
const forumPost = z.object({
  channelId: id, title: z.string(), authorId: id, createdAt: z.number(), updatedAt: z.number(),
  pinned: z.boolean(), locked: z.boolean(), closed: z.boolean(), replyCount: z.number().int().nonnegative(),
  preview: z.string(), firstMessageId: id.nullable(),
}).strict();
const dmAttachment = z.object({
  fileId: id, name: z.string(), mimeType: z.string(), sizeBytes: z.number().int().nonnegative(),
  /** Only `ready` (received) and `local` (sent from here) files can be read. */
  state: z.string(),
}).strict();
const dmMessage = z.object({
  id, author: id, fromMe: z.boolean(), content: z.string(), createdAt: z.number(), editedAt: z.number().nullable(),
  deleted: z.boolean(), replyTo: id.nullable(), forwarded: z.boolean(), hidden: z.boolean(),
  reactions: z.array(z.object({ emoji: z.string(), count: z.number().int().nonnegative() }).strict()),
  attachments: z.array(dmAttachment),
}).strict();
const fileInfo = z.object({ name: z.string(), mimeType: z.string(), sizeBytes: z.number().int().nonnegative() }).strict();
const event = serverEventPublicSchema.pick({
  id: true, title: true, description: true, location: true, startsAt: true, endsAt: true,
  timeZone: true, status: true, audience: true,
}).strip();
const call = z.object({ sessionRef: id, channelId: id, isMuted: z.boolean(), health: z.string() }).strict().nullable();
const server = z.object({ sessionRef: id, serverId: id, name: z.string(), nickname: z.string() }).strict();
const attachmentRef = session.extend({
  attachmentId: id.describe('An attachment id returned by read_messages, search_messages or wait_for_messages.'),
}).strict();
const dmAttachmentRef = z.object({ peer: id, messageId: id, fileId: id }).strict();
/** What the renderer resolves for a server attachment; the main process fetches the bytes itself. */
export const automationResolvedAttachmentSchema = z.object({ attachment: fileInfo, url: z.string().url() }).strict();
const messageText = z.string().trim().max(LIMITS.MAX_MESSAGE_LENGTH);

export type AutomationCapability = z.infer<typeof automationCapabilitySchema>;
interface AutomationToolDefinition {
  /** Every one of them must be granted to list and call the tool. */
  capabilities: readonly AutomationCapability[];
  description: string;
  input: z.ZodTypeAny;
  /** Structured result the assistant receives. */
  output: z.ZodTypeAny;
  /** What the renderer answers, when the main process completes the result itself. */
  reply?: z.ZodTypeAny;
}

/** Model-facing descriptions; application UI uses the localized automation catalog. */
export const AUTOMATION_TOOLS = {
  get_state: {
    capabilities: ['read'], description: 'Read the number of authorized connected Monky servers.',
    input: z.object({}).strict(), output: z.object({ connectedServers: z.number().int().nonnegative() }).strict(),
  },
  list_servers: {
    capabilities: ['read'], description: 'List authorized connected servers. Use their sessionRef in subsequent calls; refresh after reconnecting.',
    input: z.object({}).strict(), output: z.object({ servers: z.array(server) }).strict(),
  },
  list_channels: {
    capabilities: ['read'],
    description: 'List channels visible to the signed-in user on one authorized connection, with unread and unread-mention flags and who is in each voice channel. Forum posts are channels whose forumId names their forum.',
    input: session, output: z.object({ channels: z.array(z.object({
      id, name: z.string(), type: z.string(), forumId: id.nullable(), unread: z.boolean(), mentioned: z.boolean(),
      voiceParticipants: z.array(z.object({ id, nickname: z.string() }).strict()),
    }).strict()) }).strict(),
  },
  list_members: {
    capabilities: ['read'], description: 'List members known to this server connection with their roles and custom status, without credentials or device identifiers.',
    input: session, output: z.object({ members: z.array(z.object({
      id, nickname: z.string(), status: z.string(), isBot: z.boolean(), roles: z.array(z.string()), customStatus: z.string().nullable(),
    }).strict()) }).strict(),
  },
  read_messages: {
    capabilities: ['read'],
    description: 'Read a bounded history page (newest first) without opening the channel or marking messages read. Messages include replies, reactions, polls and attachment metadata; fetch attachment contents with read_attachment or save_attachment. A message marked hidden was covered on purpose (spoiler, surprise, sensitive): do not reveal its content unless the user asks for it.',
    input: channel.extend({ limit: z.number().int().min(1).max(50).default(25), beforeTimestamp: timestamp.optional() }).strict(),
    output: z.object({ messages: z.array(message).max(50), nextBeforeTimestamp: z.number().nullable() }).strict(),
  },
  search_messages: {
    capabilities: ['read'],
    description: 'Search messages the signed-in user can read on one server. Words must all match (prefix search). Filters are optional; use nextCursor for the next page.',
    input: session.extend({
      query: z.string().trim().max(200).default(''),
      channelId: id.optional(), authorId: id.optional(), mentionsUserId: id.optional(),
      contains: z.array(z.enum(['image', 'video', 'audio', 'file', 'link'])).max(5).optional(),
      sort: z.enum(['newest', 'oldest']).default('newest'),
      before: timestamp.optional(), after: timestamp.optional(), cursor: z.string().min(1).max(2048).optional(),
    }).strict(),
    output: z.object({ messages: z.array(message), total: z.number().int().nonnegative(), nextCursor: z.string().nullable() }).strict(),
  },
  wait_for_messages: {
    capabilities: ['read'],
    description: `Wait up to timeoutSeconds (max ${AUTOMATION_WAIT_MAX_SECONDS}) for new messages in one channel. Pass afterTimestamp (the createdAt of the newest message already seen) so messages that arrived between calls are not missed. Returns an empty list on timeout; call again to keep listening.`,
    input: channel.extend({
      afterTimestamp: timestamp.optional(),
      timeoutSeconds: z.number().int().min(1).max(AUTOMATION_WAIT_MAX_SECONDS).default(AUTOMATION_WAIT_MAX_SECONDS),
    }).strict(),
    output: z.object({ messages: z.array(message).max(50) }).strict(),
  },
  read_attachment: {
    capabilities: ['read'],
    description: `Return a server attachment's content: images and audio as media, text files as text, up to ${AUTOMATION_INLINE_MAX_BYTES / 1024 / 1024} MB. For videos, documents, archives or larger files use save_attachment.`,
    input: attachmentRef, output: z.object({ attachment: fileInfo }).strict(), reply: automationResolvedAttachmentSchema,
  },
  save_attachment: {
    capabilities: ['read', 'files'],
    description: 'Save a server attachment of any type and size to a Monky folder on this computer and return its absolute path. Files are removed after 7 days.',
    input: attachmentRef, output: z.object({ attachment: fileInfo, path: z.string() }).strict(), reply: automationResolvedAttachmentSchema,
  },
  send_message: {
    capabilities: ['send_messages'],
    description: 'Send a message as the signed-in user, optionally replying to a message and attaching local files. Reuse clientMessageId on retries. An unknown outcome must be reconciled before retrying.',
    input: channel.extend({
      content: messageText.default(''), clientMessageId: z.string().uuid(), replyToMessageId: id.optional(), filePaths: filePaths.optional(),
    }).strict().refine(value => !!value.content || !!value.filePaths?.length, { message: 'Write content or attach files.' }),
    output: z.object({ message }).strict(),
  },
  edit_message: {
    capabilities: ['send_messages'],
    description: 'Replace the text of one of your own messages. The message must have been returned by a previous call in this session.',
    input: messageRef.extend({ content: messageText.min(1) }).strict(), output: z.object({ message }).strict(),
  },
  delete_message: {
    capabilities: ['send_messages'],
    description: 'Delete one of your own messages. The message must have been returned by a previous call in this session. Never retry an unknown outcome automatically.',
    input: messageRef, output: z.object({ message }).strict(),
  },
  react_to_message: {
    capabilities: ['send_messages'],
    description: 'Add or remove your reaction with one Unicode emoji. Repeating the same call is harmless.',
    input: messageRef.extend({ emoji: reactionEmojiSchema, remove: z.boolean().default(false) }).strict(),
    output: z.object({ reacted: z.boolean() }).strict(),
  },
  list_forum_posts: {
    capabilities: ['read'],
    description: 'List posts of a forum channel. Read a post and its replies with read_messages on the post channelId.',
    input: channel.extend({
      query: z.string().trim().max(200).optional(), sort: z.enum(['latest', 'newest', 'oldest']).default('latest'),
      offset: z.number().int().min(0).max(100_000).default(0),
    }).strict(),
    output: z.object({ posts: z.array(forumPost), hasMore: z.boolean(), nextOffset: z.number().int().nonnegative() }).strict(),
  },
  create_forum_post: {
    capabilities: ['send_messages'],
    description: 'Create a post in a forum channel, optionally attaching local files. Never retry an unknown outcome automatically.',
    input: channel.extend({
      title: z.string().trim().min(1).max(100), content: messageText.default(''), filePaths: filePaths.optional(),
    }).strict().refine(value => !!value.content || !!value.filePaths?.length, { message: 'Write content or attach files.' }),
    output: z.object({ post: forumPost }).strict(),
  },
  get_poll: {
    capabilities: ['read'], description: 'Read a poll, its vote counts and your current vote. Poll ids come from messages (pollId).',
    input: session.extend({ pollId: id }).strict(), output: z.object({ poll }).strict(),
  },
  create_poll: {
    capabilities: ['send_messages'],
    description: 'Post a poll in a channel. Give a duration, a voter limit or both. Reuse clientMessageId on retries.',
    input: channel.extend({
      clientMessageId: z.string().uuid(), question: z.string().trim().min(1).max(200),
      options: z.array(z.string().trim().min(1).max(80)).min(2).max(10)
        .refine(values => new Set(values.map(value => value.toLocaleLowerCase())).size === values.length, { message: 'Options must be unique.' }),
      allowMultiple: z.boolean().default(false), anonymousVotes: z.boolean().optional(),
      durationMinutes: z.number().int().min(1).max(43_200).optional(), maxVoters: z.number().int().min(1).max(10_000).optional(),
    }).strict().refine(value => value.durationMinutes !== undefined || value.maxVoters !== undefined, { message: 'Give a duration or a voter limit.' }),
    output: z.object({ message }).strict(),
  },
  vote_poll: {
    capabilities: ['send_messages'],
    description: 'Replace your vote in a poll with the given option ids. An empty list withdraws the vote where the server allows it.',
    input: session.extend({ pollId: id, optionIds: z.array(id).max(10).refine(values => new Set(values).size === values.length) }).strict(),
    output: z.object({ poll }).strict(),
  },
  list_events: {
    capabilities: ['read'], description: 'List visible scheduled and active events; excludes ended event history.',
    input: session, output: z.object({ events: z.array(event).max(200) }).strict(),
  },
  create_event: {
    capabilities: ['create_events'], description: 'Create a single event using explicit epoch milliseconds, IANA timeZone, end time and location. Uses the app default audience. Never automatically retry an unknown outcome.',
    input: session.extend({ event: eventDefinitionSchema.omit({ audience: true, repeat: true })
      .extend({ endsAt: eventDefinitionSchema.shape.endsAt.unwrap() }).strict()
      .refine(event => eventSaveSchema.safeParse({ ...event, repeat: 'none' }).success, { message: 'Invalid event.' }) }).strict(),
    output: z.object({ event }).strict(),
  },
  get_call_state: {
    capabilities: ['read'], description: 'Read the call only if its server is authorized; no audio is exposed.',
    input: z.object({}).strict(), output: z.object({ call }).strict(),
  },
  join_call: {
    capabilities: ['control_calls'], description: 'Join a voice channel muted without capturing the microphone. Another active call must be explicitly left first. No audio reaches the assistant.',
    input: channel, output: z.object({ call }).strict(),
  },
  leave_call: {
    capabilities: ['control_calls'], description: 'Leave exactly the specified call and release local media. Does not wait for a remote leave acknowledgement.',
    input: channel, output: z.object({ left: z.boolean() }).strict(),
  },
  list_dm_conversations: {
    capabilities: ['direct_messages'],
    description: 'List direct-message conversations of this identity with unread counts. A peer is a public key; DMs are not tied to one server.',
    input: z.object({}).strict(), output: z.object({ conversations: z.array(z.object({
      peer: id, nickname: z.string(), relation: z.string(), online: z.boolean(), unread: z.number().int().nonnegative(),
      lastMessageAt: z.number(), lastMessagePreview: z.string(), lastMessageHidden: z.boolean(),
    }).strict()) }).strict(),
  },
  read_dm_messages: {
    capabilities: ['direct_messages'],
    description: 'Read a page of one direct-message conversation (oldest to newest) without marking it read. Pass the first message id as beforeMessageId for older messages.',
    input: z.object({ peer: id, beforeMessageId: id.optional(), limit: z.number().int().min(1).max(50).default(25) }).strict(),
    output: z.object({ messages: z.array(dmMessage).max(50), hasMore: z.boolean() }).strict(),
  },
  send_dm: {
    capabilities: ['direct_messages'],
    description: 'Send an end-to-end encrypted direct message to a friend, optionally replying and attaching local files. Delivery continues in the background. Never retry automatically: a retry sends again.',
    input: z.object({
      peer: id, content: z.string().trim().max(DM_MAX_MESSAGE_LENGTH).default(''), replyToMessageId: id.optional(), filePaths: filePaths.optional(),
    }).strict().refine(value => !!value.content || !!value.filePaths?.length, { message: 'Write content or attach files.' }),
    output: z.object({ sent: z.boolean() }).strict(),
  },
  read_dm_attachment: {
    capabilities: ['direct_messages'],
    description: `Return a direct-message attachment's content: images and audio as media, text files as text, up to ${AUTOMATION_INLINE_MAX_BYTES / 1024 / 1024} MB. For other files use save_dm_attachment.`,
    input: dmAttachmentRef, output: z.object({ attachment: fileInfo }).strict(),
  },
  save_dm_attachment: {
    capabilities: ['direct_messages', 'files'],
    description: 'Save a direct-message attachment to a Monky folder on this computer and return its absolute path. Files are removed after 7 days.',
    input: dmAttachmentRef, output: z.object({ attachment: fileInfo, path: z.string() }).strict(),
  },
  set_status: {
    capabilities: ['update_status'],
    description: 'Change your presence and custom status on every connected server. customStatus null clears it; presence "custom" shows the saved custom status.',
    input: z.object({
      presence: z.enum(['online', 'brb', 'custom', 'invisible']).optional(),
      customStatus: z.object({
        text: z.string().trim().max(LIMITS.MAX_CUSTOM_STATUS_TEXT_LENGTH).optional(), emoji: reactionEmojiSchema.optional(),
      }).strict().refine(value => !!value.text || !!value.emoji, { message: 'Give text or an emoji.' }).nullable().optional(),
    }).strict().refine(value => value.presence !== undefined || value.customStatus !== undefined, { message: 'Nothing to change.' }),
    output: z.object({ presence: z.string(), customStatus: z.string().nullable() }).strict(),
  },
} as const satisfies Record<string, AutomationToolDefinition>;

export const automationCommandSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('get_state'), args: AUTOMATION_TOOLS.get_state.input }),
  z.object({ tool: z.literal('list_servers'), args: AUTOMATION_TOOLS.list_servers.input }),
  z.object({ tool: z.literal('list_channels'), args: AUTOMATION_TOOLS.list_channels.input }),
  z.object({ tool: z.literal('list_members'), args: AUTOMATION_TOOLS.list_members.input }),
  z.object({ tool: z.literal('read_messages'), args: AUTOMATION_TOOLS.read_messages.input }),
  z.object({ tool: z.literal('search_messages'), args: AUTOMATION_TOOLS.search_messages.input }),
  z.object({ tool: z.literal('wait_for_messages'), args: AUTOMATION_TOOLS.wait_for_messages.input }),
  z.object({ tool: z.literal('read_attachment'), args: AUTOMATION_TOOLS.read_attachment.input }),
  z.object({ tool: z.literal('save_attachment'), args: AUTOMATION_TOOLS.save_attachment.input }),
  z.object({ tool: z.literal('send_message'), args: AUTOMATION_TOOLS.send_message.input }),
  z.object({ tool: z.literal('edit_message'), args: AUTOMATION_TOOLS.edit_message.input }),
  z.object({ tool: z.literal('delete_message'), args: AUTOMATION_TOOLS.delete_message.input }),
  z.object({ tool: z.literal('react_to_message'), args: AUTOMATION_TOOLS.react_to_message.input }),
  z.object({ tool: z.literal('list_forum_posts'), args: AUTOMATION_TOOLS.list_forum_posts.input }),
  z.object({ tool: z.literal('create_forum_post'), args: AUTOMATION_TOOLS.create_forum_post.input }),
  z.object({ tool: z.literal('get_poll'), args: AUTOMATION_TOOLS.get_poll.input }),
  z.object({ tool: z.literal('create_poll'), args: AUTOMATION_TOOLS.create_poll.input }),
  z.object({ tool: z.literal('vote_poll'), args: AUTOMATION_TOOLS.vote_poll.input }),
  z.object({ tool: z.literal('list_events'), args: AUTOMATION_TOOLS.list_events.input }),
  z.object({ tool: z.literal('create_event'), args: AUTOMATION_TOOLS.create_event.input }),
  z.object({ tool: z.literal('get_call_state'), args: AUTOMATION_TOOLS.get_call_state.input }),
  z.object({ tool: z.literal('join_call'), args: AUTOMATION_TOOLS.join_call.input }),
  z.object({ tool: z.literal('leave_call'), args: AUTOMATION_TOOLS.leave_call.input }),
  z.object({ tool: z.literal('list_dm_conversations'), args: AUTOMATION_TOOLS.list_dm_conversations.input }),
  z.object({ tool: z.literal('read_dm_messages'), args: AUTOMATION_TOOLS.read_dm_messages.input }),
  z.object({ tool: z.literal('send_dm'), args: AUTOMATION_TOOLS.send_dm.input }),
  z.object({ tool: z.literal('read_dm_attachment'), args: AUTOMATION_TOOLS.read_dm_attachment.input }),
  z.object({ tool: z.literal('save_dm_attachment'), args: AUTOMATION_TOOLS.save_dm_attachment.input }),
  z.object({ tool: z.literal('set_status'), args: AUTOMATION_TOOLS.set_status.input }),
]);
export const automationErrorSchema = z.enum([
  'invalid_input', 'not_authorized', 'not_ready', 'disconnected', 'cancelled', 'unknown_outcome',
  'call_conflict', 'feature_unavailable', 'failed', 'port_unavailable', 'storage_failed',
  'not_found', 'too_large', 'inline_unavailable',
]);
export type AutomationErrorCode = z.infer<typeof automationErrorSchema>;
export class AutomationError extends Error {
  constructor(readonly code: AutomationErrorCode) { super(code); }
}
export type AutomationCommand = z.infer<typeof automationCommandSchema>;
export type AutomationTool = AutomationCommand['tool'];
type ToolTable = typeof AUTOMATION_TOOLS;
type ReplySchema<T> = T extends { reply: infer R extends z.ZodTypeAny } ? R : never;
export type AutomationData = { [K in AutomationTool]: z.infer<ToolTable[K]['output']> | z.infer<ReplySchema<ToolTable[K]>> }[AutomationTool];
/** Media the main process adds to an MCP answer; never part of the structured result. */
export type AutomationContent =
  | { type: 'image' | 'audio'; data: string; mimeType: string }
  | { type: 'text'; text: string };
export type AutomationResult = { ok: true; data: AutomationData; content?: AutomationContent[] } | { ok: false; code: AutomationErrorCode };

/** Tools whose only grant is `read` change nothing, so a lost answer can simply be asked for again. */
export function isReadOnlyAutomationTool(tool: AutomationTool): boolean {
  const required: readonly AutomationCapability[] = AUTOMATION_TOOLS[tool].capabilities;
  return required.every(capability => capability === 'read');
}

/** Grants a call needs: the tool's own, plus `files` when it reads local files. */
export function automationCapabilitiesFor(command: AutomationCommand): AutomationCapability[] {
  const required: AutomationCapability[] = [...AUTOMATION_TOOLS[command.tool].capabilities];
  if ('filePaths' in command.args && command.args.filePaths?.length) required.push('files');
  return required;
}

/** The schema the renderer's answer must satisfy before the main process completes it. */
export function automationReplySchema(tool: AutomationTool): z.ZodTypeAny {
  const definition: AutomationToolDefinition = AUTOMATION_TOOLS[tool];
  return definition.reply ?? definition.output;
}

export const automationConnectionSchema = z.object({
  id: z.string().uuid(), name: z.string().trim().min(1).max(80), serverIds, capabilities,
}).strict();
export type AutomationConnection = z.infer<typeof automationConnectionSchema>;
export const automationGrantSchema = z.object({ serverIds, capabilities }).strict();
export type AutomationGrant = z.infer<typeof automationGrantSchema>;
/** A local file the main process read for an upload; the renderer never touches the file system. */
export const automationFileSchema = z.object({
  name: z.string().min(1).max(255), mime: z.string().min(1).max(255), data: z.instanceof(Uint8Array),
}).strict();
export type AutomationFile = z.infer<typeof automationFileSchema>;
export const automationRequestSchema = z.object({
  requestId: z.string().uuid(), command: automationCommandSchema, grant: automationGrantSchema,
  files: z.array(automationFileSchema).max(AUTOMATION_UPLOAD_MAX_FILES).optional(),
}).strict();
export type AutomationRequest = z.infer<typeof automationRequestSchema>;
export interface AutomationReply { requestId: string; result: AutomationResult }
export const automationMutationSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('enable'), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal('change_port') }).strict(),
  z.object({ action: z.literal('save'), connection: automationConnectionSchema.omit({ id: true }).extend({ id: z.string().uuid().optional() }) }).strict(),
  z.object({ action: z.literal('revoke'), id: z.string().uuid() }).strict(),
  z.object({ action: z.literal('rotate'), id: z.string().uuid() }).strict(),
]);
export type AutomationMutation = z.infer<typeof automationMutationSchema>;
export const automationAuditSchema = z.object({
  connection: z.string(), tool: z.enum(Object.keys(AUTOMATION_TOOLS) as [AutomationTool, ...AutomationTool[]]),
  destination: z.string(), timestamp: z.number(), result: z.enum(['completed', 'rejected', 'unknown']),
}).strict();
export interface AutomationSnapshot {
  enabled: boolean;
  url: string | null;
  error: AutomationErrorCode | null;
  connections: AutomationConnection[];
  audit: z.infer<typeof automationAuditSchema>[];
}
export interface AutomationMutationResult {
  snapshot: AutomationSnapshot;
  credential?: { id: string; token: string };
  error?: AutomationErrorCode;
}