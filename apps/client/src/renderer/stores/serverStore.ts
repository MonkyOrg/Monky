import { ServerStore as CoreServerStore } from '@monky/client-core';
import { appEvents, type AppEventBus } from '../core/EventBus';
import { createActiveProxy } from '../core/activeProxy';
import { clientLog } from '../core/ClientLogService';
import { accountStorage } from '../utils/accountStorage';

export { accessSignature, channelViewSignature } from '@monky/client-core';

/** The core's server state, on the app bus: views also hear app events (community) through the store's bus. */
export class ServerStore extends CoreServerStore {
  declare public bus: AppEventBus;

  constructor() {
    super({ bus: appEvents, storage: accountStorage, log: clientLog });
  }
}

export function createServerStore(): ServerStore {
  return new ServerStore();
}

let activeServerStore = createServerStore();

export function setActiveServerStore(store: ServerStore): void {
  activeServerStore = store;
}

export function getActiveServerStore(): ServerStore {
  return activeServerStore;
}

export const serverStore = createActiveProxy<ServerStore>(() => activeServerStore);
