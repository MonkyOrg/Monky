import { ChatStore, type CommandUsageStorage } from '@monky/client-core';
import { appEvents } from '../core/EventBus';
import { createActiveProxy } from '../core/activeProxy';
import { accountStorage } from '../utils/accountStorage';

export {
  ChatStore, type BotFormState, type BotInvocation, type CommandDraft, type MessageEditDraft, type MessageEditError,
  type OutgoingMessage,
} from '@monky/client-core';

/**
 * Commands used most often are kept per account, where this renderer keeps its
 * other account data; looked up on each use, as storage may appear later (tests).
 */
const accountUsageStorage: CommandUsageStorage = {
  getItem: key => {
    try {
      return typeof localStorage === 'undefined' ? null : accountStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      if (typeof localStorage !== 'undefined') accountStorage.setItem(key, value);
    } catch {}
  },
};

export function createChatStore(usageStorage: CommandUsageStorage = accountUsageStorage): ChatStore {
  return new ChatStore(appEvents, usageStorage);
}

let activeChatStore = createChatStore();

export function setActiveChatStore(store: ChatStore): void {
  activeChatStore = store;
}

export function getActiveChatStore(): ChatStore {
  return activeChatStore;
}

export const chatStore = createActiveProxy<ChatStore>(() => activeChatStore);
