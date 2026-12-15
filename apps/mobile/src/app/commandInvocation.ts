import {
  LIMITS, MessageType, getCommandPresentation, localizeCommand,
  type CommandAutocompletePayload, type CommandInvokedPayload, type CommandInvokePayload, type SlashCommand,
} from '@monky/shared';
import {
  autocompleteCommandOptions, botInputError, botRequestError, commandDeniedReason, commandInputFields, commandValuesFromInputs,
  isCommandAck, randomId, runInCommandLane, visibleCommandValues, type PreparedAutocompleteRequest,
} from '@monky/client-core';
import { t } from '../i18n';
import { reportError } from '../components/feedback';
import { botLocaleFor, commandVoiceKey, commandVoiceProblem, userSettingsPayload } from './bots';
import type { MobileSession } from './monky';

/** Why a command cannot run on a phone at all: it needs the desktop's local tools or its sound folder. */
export function commandDesktopOnlyReason(command: Pick<SlashCommand, 'downloadsSound' | 'localCapabilities'>): string | undefined {
  if (command.downloadsSound) return t('botChat.downloadDesktopOnly');
  if (command.localCapabilities?.length) return t('desktopOnly.message', { feature: t('desktopOnly.feature.localTools') });
  return undefined;
}

/** Why this command cannot be started here now, in the order the desktop checks it. */
export function commandBlockReason(session: MobileSession, channelId: string, command: SlashCommand): string | undefined {
  return commandDeniedReason(session.stores.server, channelId) ?? commandVoiceProblem(session, command)
    ?? commandDesktopOnlyReason(command);
}

/**
 * Confirms the command being filled in. The composer frees at once; the rest
 * runs in the background, one command at a time per connection, and a failure
 * comes back as a toast naming the command.
 */
export function invokeCommand(session: MobileSession, channelId: string): void {
  const { client, stores: { server, chat } } = session;
  const draft = chat.getCommandDraft(channelId);
  if (!draft || draft.pending) return;
  const { command } = draft;
  const blocked = commandBlockReason(session, channelId, command)
    ?? (chat.isCommandAvailable(command) ? undefined : t('botChat.commandUnavailable'));
  if (blocked) {
    chat.setCommandPending(channelId, draft, false, blocked);
    reportError(null, blocked);
    return;
  }
  const members = server.getHumanMembersInDisplayOrder();
  const result = commandValuesFromInputs(command, visibleCommandValues(command, draft.values, draft.visibleOptionalNames),
    members, draft.autocomplete, draft.visibleOptionalNames);
  if (!result.success) {
    const message = botInputError(commandInputFields(localizeCommand(command, botLocaleFor(session, command.botId))),
      result.field, result.reason);
    chat.touchCommandField(channelId, result.field);
    chat.setCommandPending(channelId, draft, false, message);
    reportError(null, message);
    return;
  }
  const connectionId = client.getConnectionId();
  const voiceKey = commandVoiceKey(session, command);
  const locale = botLocaleFor(session, command.botId);
  const { displayName } = getCommandPresentation(command, locale);
  chat.clearCommand(channelId, draft);
  void runInCommandLane(client, async release => {
    try {
      const current = chat.getCommands().some(entry => entry.botId === command.botId && entry.name === command.name);
      if (client.getStatus() !== 'CONNECTED' || client.getConnectionId() !== connectionId) throw new Error(t('botChat.requestFailed'));
      if (!current || commandDeniedReason(server, channelId)) throw new Error(t('botChat.commandUnavailable'));
      const payload: CommandInvokePayload = {
        commandName: command.name, botId: command.botId, channelId, options: result.values, locale,
        ...userSettingsPayload(session, command.botId),
      };
      const response = client.sendRequest<CommandInvokedPayload>(MessageType.COMMAND_INVOKE, payload);
      // Sent: the server handles this connection's messages in order, so the next command may start.
      release();
      const ack = await response;
      if (!isCommandAck(ack, command, channelId) || client.getConnectionId() !== connectionId || client.getStatus() !== 'CONNECTED') {
        throw new Error(t('botChat.requestFailed'));
      }
      const voice = commandVoiceProblem(session, command)
        ?? (commandVoiceKey(session, command) !== voiceKey ? t('botChat.voiceContextChanged') : undefined);
      if (voice) throw new Error(voice);
      chat.acknowledgeCommand(ack, command);
    } catch (error) {
      reportError(null, t('botChat.backgroundFailure', { command: displayName, reason: botRequestError(error) }));
    }
  });
}

/**
 * Picks a command for the composer, with the text already typed after it. A
 * command without parameters runs at once, as on the desktop.
 */
export function selectCommand(session: MobileSession, channelId: string, command: SlashCommand, text = ''): boolean {
  const { chat } = session.stores;
  const denied = commandBlockReason(session, channelId, command)
    ?? (chat.isCommandAvailable(command) ? undefined : t('botChat.commandUnavailable'));
  if (denied) {
    reportError(null, denied);
    return false;
  }
  chat.selectCommand(channelId, command, text);
  const draft = chat.getCommandDraft(channelId);
  if (!draft || command.options?.length) return true;
  if (text.trim()) {
    chat.setCommandPending(channelId, draft, false, t('botChat.unexpectedText'));
    reportError(null, t('botChat.unexpectedText'));
    return true;
  }
  invokeCommand(session, channelId);
  return true;
}

/**
 * The request behind one search of a command's parameter. It is built at once
 * and sent when the connection's search budget allows; a draft or query that
 * changed meanwhile sends nothing.
 */
export function prepareCommandSearch(
  session: MobileSession, channelId: string, optionName: string, query: string, signal: AbortSignal, page: number, cursor?: string,
): PreparedAutocompleteRequest {
  const { client, stores: { server, chat } } = session;
  const draft = chat.getCommandDraft(channelId);
  if (!draft || signal.aborted || commandVoiceProblem(session, draft.command)) throw new Error('Search closed.');
  const connectionId = client.getConnectionId();
  const payload: CommandAutocompletePayload = {
    botId: draft.command.botId, commandName: draft.command.name, channelId, optionName, query,
    ...(page > 0 ? { page } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    options: autocompleteCommandOptions(draft.command, optionName,
      visibleCommandValues(draft.command, draft.values, draft.visibleOptionalNames), server.getHumanMembersInDisplayOrder(), draft.autocomplete),
    locale: botLocaleFor(session, draft.command.botId),
    ...userSettingsPayload(session, draft.command.botId),
  };
  return async () => {
    if (signal.aborted || chat.getCommandDraft(channelId) !== draft || client.getConnectionId() !== connectionId ||
        draft.autocomplete[optionName]?.query !== query || !chat.isCommandAvailable(draft.command)) {
      throw new Error('Search changed before it was sent.');
    }
    const requestId = randomId();
    const response = client.sendRequest<unknown>(MessageType.COMMAND_AUTOCOMPLETE, payload, requestId, LIMITS.BOT_AUTOCOMPLETE_TIMEOUT_MS);
    // The server keeps one search per connection: it is released as soon as its answer is read.
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal.removeEventListener('abort', release);
      client.cancelRequest(requestId);
      if (client.getStatus() === 'CONNECTED' && client.getConnectionId() === connectionId) {
        client.send(MessageType.COMMAND_AUTOCOMPLETE_CANCEL, { requestId });
      }
    };
    signal.addEventListener('abort', release, { once: true });
    try {
      return await response;
    } finally {
      release();
    }
  };
}
