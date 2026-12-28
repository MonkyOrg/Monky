import { CHAT_TYPING_INTERVAL_MS, MessageType } from '@monky/shared';
import type { ChatHost } from './ChatHandler';
import type { ClientSession, SignedInSession } from './ClientSession';

/** At most one transient composing channel per connection; nothing is stored in the database. */
export class ChatTyping {
  private readonly active = new Map<string, { session: ClientSession; channelId: string; sentAt: number }>();

  constructor(private readonly host: Pick<ChatHost, 'isCurrentSession' | 'captureChannelOperation' | 'broadcastToChannel'>) {}

  async update(session: SignedInSession, channelId: string, typing: boolean): Promise<void> {
    if (!this.host.isCurrentSession(session) || !session.sessionId) return;
    if (!typing || session.invisible) {
      await this.stop(session, channelId);
      return;
    }
    const previous = this.active.get(session.sessionId);
    if (previous?.session === session && previous.channelId === channelId && Date.now() - previous.sentAt < CHAT_TYPING_INTERVAL_MS) return;
    const canSend = this.host.captureChannelOperation(session);
    if (previous && previous.channelId !== channelId) await this.stop(session);
    if (!canSend()) return;
    const entry = { session, channelId, sentAt: Date.now() };
    const sessionId = session.sessionId;
    this.active.set(sessionId, entry);
    await this.host.broadcastToChannel(channelId, {
      type: MessageType.CHAT_TYPING,
      payload: { channelId, userId: session.user.id, sessionId: session.sessionId, typing: true },
    }, session.ws, () => canSend() && this.active.get(sessionId) === entry);
  }

  async stop(session: ClientSession, channelId?: string): Promise<void> {
    if (!session.user || !session.sessionId) return;
    const sessionId = session.sessionId;
    const entry = this.active.get(sessionId);
    if (entry?.session !== session || (channelId && entry.channelId !== channelId)) return;
    this.active.delete(sessionId);
    await this.host.broadcastToChannel(entry.channelId, {
      type: MessageType.CHAT_TYPING,
      payload: { channelId: entry.channelId, userId: session.user.id, sessionId: session.sessionId, typing: false },
    }, session.ws, () => this.active.get(sessionId)?.channelId !== entry.channelId);
  }
}
