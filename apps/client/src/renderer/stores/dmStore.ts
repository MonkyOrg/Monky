import { DmStore as CoreDmStore, type DmComposerDraft as CoreDmComposerDraft } from '@monky/client-core';
import { clientLog } from '../core/ClientLogService';
import { rendererDmRelay } from '../core/DmTransport';
import { sessionManager } from '../core/SessionManager';
import { platformSupports } from '../platform/capabilities';

export type { DmAttachmentProgressEvent, DmConversationState, DmEvents } from '@monky/client-core';
export type DmComposerDraft = CoreDmComposerDraft<File>;

/** Friends and direct messages in the renderer (#743), on the store every Monky app shares. */
export class DmStore extends CoreDmStore<File> {
  constructor() {
    super({
      relay: rendererDmRelay, places: () => sessionManager.getAll(), hasFocus: () => document.hasFocus(), log: clientLog,
    });
  }

  async init(): Promise<void> {
    // Outside Electron (tests, a page opened without the preload) there is no bridge.
    const api = window.api?.dm;
    if (!api || !platformSupports('directMessages')) return;
    await this.start(api);
  }
}

export const dmStore = new DmStore();
