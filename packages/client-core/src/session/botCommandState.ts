import { MessageType } from '@monky/shared';
import { botCommandMessage } from '../chat/botInputs';
import type { ProtocolClientEvents } from '../connection/events';
import type { EventChannel } from '../events/EventBus';
import type { SessionStores } from './sessionState';

/**
 * Keeps one session's bot commands in step with its connection: the catalog of
 * commands and bots, the invocations this person started, the forms bots ask
 * them to fill in and the private answers bots send them.
 */
export function bindBotCommandState(
  events: EventChannel<ProtocolClientEvents>, stores: Pick<SessionStores, 'server' | 'chat'>,
): () => void {
  const { server, chat } = stores;
  const unbind = [
    events.on('network.status', status => {
      if (status !== 'CONNECTED') chat.setCommandBots(null);
    }),
    events.on(`message.${MessageType.COMMANDS_LIST_RESPONSE}`, payload => {
      server.setSlashCommands(payload.commands ?? []);
      chat.setCommands(payload.commands ?? []);
    }),
    events.on(`message.${MessageType.BOT_SETTINGS_LIST_RESPONSE}`, payload => chat.setCommandBots(payload.bots)),
    events.on(`message.${MessageType.COMMAND_RESPONSE}`, payload => chat.addMessage(botCommandMessage(payload))),
    events.on(`message.${MessageType.COMMAND_INVOKED}`, payload => { chat.acknowledgeCommand(payload); }),
    events.on(`message.${MessageType.COMMAND_PROMPT}`, payload => chat.receivePrompt(payload)),
    events.on(`message.${MessageType.COMMAND_SUBMITTED}`, payload => chat.acknowledgeForm(payload)),
    events.on(`message.${MessageType.COMMAND_FINISHED}`, payload => chat.finishInvocation(payload)),
    events.on(`message.${MessageType.BOT_REVOKED}`, payload => {
      chat.finishBotInvocations(payload.botId);
      chat.removeCommandBot(payload.botId);
      server.removeMember(payload.botId);
    }),
  ];
  return () => unbind.forEach(off => off());
}
