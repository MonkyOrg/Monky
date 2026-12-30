import type { DmApi, DmEvent, DmResult } from '@monky/shared';
import type { DmService } from './dmService';

export interface LocalDmApiOptions {
  /** Runs one call on the open engine; a failure (or no identity) comes back as data. */
  withDm<T>(run: (dm: DmService) => T | Promise<T>): Promise<DmResult<T>>;
  /** Gives the person a received file: a download in the browser, the share sheet on the phone. */
  saveFile(file: { name: string; mime: string; data: Uint8Array }): void | Promise<void>;
  /** Where the engine's events go; returns the unsubscribe. */
  onEvent(callback: (event: DmEvent) => void): () => void;
}

/**
 * The DM API answered by an engine running in the same process as the UI: the
 * web version (#858) and the phone. The desktop answers the same calls from
 * its main process, over IPC.
 */
export function localDmApi({ withDm, saveFile, onEvent }: LocalDmApiOptions): DmApi {
  return {
    snapshot: () => withDm(dm => dm.snapshot()),
    conversation: (peer, before, limit) => withDm(dm => dm.getConversation(peer, before ?? null, limit)),
    openConversation: (peer) => withDm(dm => dm.openConversation(peer)),
    closeConversation: (peer) => withDm(dm => dm.closeConversation(peer)),
    sendFriendRequest: (peer, nickname) => withDm(dm => dm.sendFriendRequest(peer, nickname)),
    acceptFriend: (peer) => withDm(dm => dm.acceptFriend(peer)),
    declineFriend: (peer) => withDm(dm => dm.declineFriend(peer)),
    cancelFriendRequest: (peer) => withDm(dm => dm.cancelFriendRequest(peer)),
    removeFriend: (peer) => withDm(dm => dm.removeFriend(peer)),
    block: (peer, nickname) => withDm(dm => dm.block(peer, nickname)),
    unblock: (peer) => withDm(dm => dm.unblock(peer)),
    sendMessage: (input) => withDm(dm => dm.sendMessage(input)),
    editMessage: (peer, id, content) => withDm(dm => dm.editMessage(peer, id, content)),
    concealMessage: (peer, id, conceal) => withDm(dm => dm.concealMessage(peer, id, conceal)),
    resendMessage: (peer, id) => withDm(dm => dm.resendMessage(peer, id)),
    deleteMessage: (peer, id) => withDm(dm => dm.deleteMessage(peer, id)),
    react: (peer, id, emoji, add) => withDm(dm => dm.react(peer, id, emoji, add)),
    markRead: (peer) => withDm(dm => dm.markRead(peer)),
    typing: (peer) => withDm(dm => dm.typing(peer)),
    ingest: (item) => withDm(dm => dm.ingest(item)),
    outgoing: (peers, force) => withDm(dm => dm.outgoing(peers, force === true)),
    hello: (toFriends, announce) => withDm(dm => dm.hello(toFriends, announce !== false)),
    helloTo: (peer) => withDm(dm => dm.helloTo(peer)),
    pendingPeers: () => withDm(dm => dm.pendingPeers()),
    observePeer: (peer) => withDm(dm => dm.observePeer(peer)),
    setSelfNickname: (nickname) => withDm(dm => dm.setSelfNickname(nickname)),
    setSelfProfile: (input) => withDm(dm => dm.setSelfProfile(input)),
    updateSettings: (settings) => withDm(dm => dm.updateSettings(settings)),
    readAttachment: (peer, id, fileId) => withDm(dm => dm.readAttachment(peer, id, fileId)),
    saveAttachment: (peer, id, fileId) => withDm(async dm => {
      await saveFile(dm.readAttachment(peer, id, fileId));
      return true;
    }),
    retryAttachment: (peer, id, fileId) => withDm(dm => dm.retryAttachment(peer, id, fileId)),
    onEvent,
  };
}
