import {
  MessageType, Permission,
  type BotSettingsSummary, type BotSelectorPublic, type CommandFinishedPayload, type CommandInvokedPayload, type CommandSubmitPayload,
  type SlashCommand, type UserSummary,
} from '@monky/shared';
import { coreText as t, type CoreTextKey } from '../i18n/text';
import type { ProtocolClient } from '../connection/ProtocolClient';
import type { BotInvocation, ChatStore, CommandDraft } from '../chat/ChatStore';
import type { ServerStore } from '../state/ServerStore';
import { botInputError, botRequestError, commandValuesFromInputs, formValuesFromInputs, type BotInputField } from '../chat/botInputs';

type ChannelAccess = Pick<ServerStore, 'serverDetails' | 'hasPermission'>;

/**
 * Why this person cannot use bot commands in a channel, if they cannot: the
 * channel turned them off, a permission is missing, or the forum post is shut.
 */
export function commandDeniedReason(server: ChannelAccess, channelId: string): string | undefined {
  const channel = server.serverDetails?.channels.find((candidate) => candidate.id === channelId);
  if (!channel || (channel.type !== 'TEXT' && channel.type !== 'VOICE') || !channel.botCommandsEnabled) {
    return t('botChat.commandsDisabledInChannel');
  }
  if (!server.hasPermission(Permission.USE_BOT_COMMANDS, channelId)) return t('botChat.commandsPermissionDenied');
  if (channel.forumLocked) return t('forum.lockedPlaceholder');
  if (channel.forumClosed) return t('forum.closedPlaceholder');
  if (!server.hasPermission(Permission.SEND_MESSAGES, channelId)) return t('chat.sendPermissionDenied');
  return undefined;
}

/** Why an online bot offers no command here: it declared none, waits for review, or was not granted them. */
export function commandsUnavailableReason(bot: Pick<BotSettingsSummary, 'permissions'>): string {
  const permissions = bot.permissions;
  const key: CoreTextKey = permissions?.requested === null ? 'botChat.commandsUndeclared'
    : permissions?.reviewRequired ? 'botChat.commandsReviewRequired'
      : permissions && !permissions.granted.includes('commands') ? 'botChat.commandsNotGranted'
        : 'botChat.commandsUnavailable';
  return t(key);
}

/** "+1 option", "+3 options": the optional parameters not added yet. */
export function optionalParameterLabel(count: number): string {
  return t(count === 1 ? 'botChat.optionalCountOne' : 'botChat.optionalCountMany', { count });
}

/** The name a parameter is shown with. */
export function commandParameterLabel(command: Pick<SlashCommand, 'options'>, name: string): string {
  return command.options?.find((option) => option.name === name)?.label ?? name;
}

/** What a parameter asks for, its limits, and whether it is required. */
export function commandParameterHint(field: BotInputField): string {
  const parts = [field.description ?? field.label];
  if (field.type === 'integer') {
    if (field.min !== undefined) parts.push(t('botChat.minimum', { value: field.min }));
    if (field.max !== undefined) parts.push(t('botChat.maximum', { value: field.max }));
  }
  parts.push(t(field.required ? 'botChat.required' : 'botChat.optional'));
  return parts.join(' · ');
}

/** What is wrong with a parameter already filled in or touched; nothing while it is untouched and empty. */
export function commandParameterError(
  draft: CommandDraft, field: BotInputField, members: Pick<UserSummary, 'id'>[],
): string | undefined {
  const value = draft.values[field.name];
  const touched = draft.touchedFields?.includes(field.name);
  if (!touched && (field.type === 'autocomplete' || value === undefined || value === '')) return undefined;
  const option = draft.command.options?.find((entry) => entry.name === field.name);
  if (!option) return undefined;
  const result = commandValuesFromInputs(
    { ...draft.command, options: [option] }, value === undefined ? {} : { [field.name]: value },
    members, draft.autocomplete, draft.visibleOptionalNames,
  );
  return result.success ? undefined : botInputError([field], result.field, result.reason);
}

const FINISH_KEYS: Record<Exclude<BotInvocation['status'], 'active'>, CoreTextKey> = {
  completed: 'botChat.completed',
  cancelled: 'botChat.cancelled',
  expired: 'botChat.expired',
  bot_disconnected: 'botChat.botDisconnected',
  caller_disconnected: 'botChat.callerDisconnected',
  failed: 'botChat.failed',
};

/** The steps of a command still worth showing: a form already answered leaves its card. */
export function visibleInvocationForms(invocation: BotInvocation): BotInvocation['forms'] {
  return invocation.forms.filter((state) => state.status !== 'submitted');
}

/** A finished text-only command is represented by its attributed reply, so its card leaves the conversation. */
export function isInvocationCardShown(invocation: BotInvocation): boolean {
  return !(invocation.status === 'completed' && visibleInvocationForms(invocation).length === 0 &&
    invocation.hasResponse && !invocation.soundDownload);
}

/** A running command with nothing to fill in or watch: the card says it waits for the bot. */
export function isInvocationWaiting(invocation: BotInvocation): boolean {
  return invocation.status === 'active' && !invocation.soundDownload &&
    !invocation.forms.some((form) => form.status === 'editing' || form.status === 'submitting');
}

/** How a finished command ended, as its card says it. */
export function invocationStatusText(status: Exclude<BotInvocation['status'], 'active'>): string {
  return t(FINISH_KEYS[status]);
}

/** Whether the server's answer to an invocation is about the command that was sent, on this channel. */
export function isCommandAck(
  ack: CommandInvokedPayload | null | undefined, command: Pick<SlashCommand, 'botId' | 'name'>, channelId: string,
): ack is CommandInvokedPayload {
  return !!ack && typeof ack.invocationId === 'string' && !!ack.invocationId && ack.invocationId.length <= 128 &&
    ack.botId === command.botId && ack.commandName === command.name && ack.channelId === channelId;
}

/** A bot form step that could not be sent: why, and the field to correct when it is one. */
export type BotFormFailure = { message: string; field?: string };

/**
 * Sends a form a bot asked for. A late answer only lands while the same
 * invocation is still the one kept, so a reconnect never revives an old card.
 */
export async function submitBotForm(
  client: Pick<ProtocolClient, 'sendRequest'>, chat: ChatStore, invocationId: string, interactionId: string,
): Promise<BotFormFailure | null> {
  const invocation = chat.getInvocation(invocationId);
  const form = invocation?.forms.find((state) => state.interactionId === interactionId);
  if (!invocation || !form || form.status !== 'editing') return null;
  const result = formValuesFromInputs(form.form, form.values);
  if (!result.success) {
    const message = botInputError(form.form.fields, result.field, result.reason);
    chat.failFormSubmit(invocationId, interactionId, message);
    return { message, field: result.field };
  }
  if (!chat.beginFormSubmit(invocationId, interactionId)) return null;
  const payload: CommandSubmitPayload = { invocationId, interactionId, values: result.values };
  try {
    const ack = await client.sendRequest<CommandSubmitPayload>(MessageType.COMMAND_SUBMIT, payload);
    if (chat.getInvocation(invocationId) === invocation) chat.acknowledgeForm(ack);
    return null;
  } catch (error) {
    if (chat.getInvocation(invocationId) !== invocation) return null;
    const message = botRequestError(error);
    chat.failFormSubmit(invocationId, interactionId, message);
    return { message };
  }
}

/**
 * Cancels a running command; resolves with why it could not be cancelled, if it could not.
 * `cancelling` runs once the card shows the cancellation, before the request leaves.
 */
export async function cancelBotInvocation(
  client: Pick<ProtocolClient, 'sendRequest'>, chat: ChatStore, invocationId: string, cancelling?: () => void,
): Promise<string | null> {
  const invocation = chat.getInvocation(invocationId);
  if (!invocation || !chat.setCancelPending(invocationId, true)) return null;
  cancelling?.();
  try {
    const ack = await client.sendRequest<CommandFinishedPayload>(MessageType.COMMAND_CANCEL, { invocationId });
    if (chat.getInvocation(invocationId) === invocation) chat.finishInvocation(ack);
    return null;
  } catch (error) {
    if (chat.getInvocation(invocationId) !== invocation) return null;
    const message = botRequestError(error);
    chat.setCancelPending(invocationId, false, message);
    return message;
  }
}

/** Whether a bot's public choice no longer takes answers: closed by the bot, or past its deadline. */
export function isSelectorClosed(selector: Pick<BotSelectorPublic, 'closedAt' | 'expiresAt'>, now = Date.now()): boolean {
  return selector.closedAt !== null || (selector.expiresAt !== undefined && selector.expiresAt <= now);
}

/** Whether this person may answer bots' public choices in a channel: what commands there need. */
export function canAnswerSelectors(
  server: ChannelAccess, channelId: string, connected: boolean,
): boolean {
  const channel = server.serverDetails?.channels.find((entry) => entry.id === channelId);
  return connected && channel?.botCommandsEnabled !== false &&
    server.hasPermission(Permission.READ_MESSAGES, channelId) &&
    server.hasPermission(Permission.SEND_MESSAGES, channelId) && server.hasPermission(Permission.USE_BOT_COMMANDS, channelId);
}
