import { MessageType, type CommandSoundDownloadReceivedPayload, type CommandSoundDownloadCancelPayload } from '@monky/shared';
import { appEvents, type AppEventBus } from './EventBus';
import { chatStore } from '../stores/chatStore';
import { serverStore } from '../stores/serverStore';
import { bindBotCommandState } from '@monky/client-core';
import { getActiveNetworkClient, type ConnectionStatus } from './NetworkClient';
import { localSoundDownloads } from './LocalSoundDownloadService';

/** SessionManager routes these synchronous mutations to the originating stores. */
export function bindBotChatEvents(events: AppEventBus = appEvents): () => void {
  const unbind = [
    events.on(`message.${MessageType.COMMAND_SOUND_DOWNLOAD}`, (payload: CommandSoundDownloadReceivedPayload) => {
      localSoundDownloads.receive(getActiveNetworkClient(), payload);
    }),
    events.on(`message.${MessageType.COMMAND_SOUND_DOWNLOAD_CANCEL}`, (payload: CommandSoundDownloadCancelPayload) => {
      localSoundDownloads.cancelRequest(getActiveNetworkClient(), payload);
    }),
    events.on('network.status', (status: ConnectionStatus) => {
      if (status !== 'CONNECTED') localSoundDownloads.disconnect(getActiveNetworkClient());
    }),
    bindBotCommandState(events, { server: serverStore, chat: chatStore }),
  ];
  return () => {
    for (const remove of unbind) remove();
  };
}
