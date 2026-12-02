import { AutomationError, Permission, type AutomationFile, type ProtocolFeature } from '@monky/shared';
import { sessionManager, type ServerSession } from '../SessionManager';
import { BoundRequests, SessionBinding } from '../sessionBinding';
import { uploadAttachment } from '../AttachmentUploader';
import { accessSignature, type ServerStore } from '../../stores/serverStore';
import type { NetworkClient } from '../NetworkClient';

/** One call on one authorized, connected server session. */
export class AutomationSession {
  readonly store: ServerStore;
  readonly client: NetworkClient;
  readonly sessionRef: string;
  private readonly binding: SessionBinding;
  private readonly access: string;

  constructor(readonly session: ServerSession, readonly requests: BoundRequests, readonly signal: AbortSignal,
    private readonly files: readonly AutomationFile[]) {
    this.store = session.serverStore;
    this.client = session.client;
    this.sessionRef = session.client.getConnectionId();
    this.binding = new SessionBinding(this.client, this.store, () => sessionManager.get(session.key) === session);
    this.access = accessSignature(this.store);
  }

  get me(): string | undefined {
    return this.store.currentUser?.id;
  }

  /** A late answer must not be applied once the session, the server or the user's access changed. */
  ensureCurrent(): void {
    if (this.signal.aborted) throw new AutomationError('cancelled');
    if (this.binding.failure()) throw new AutomationError('disconnected');
    if (accessSignature(this.store) !== this.access) throw new AutomationError('not_authorized');
  }

  requirePermission(permission: Permission, channelId?: string): void {
    if (!this.store.hasPermission(permission, channelId)) throw new AutomationError('not_authorized');
  }

  requireFeature(feature: ProtocolFeature): void {
    if (!this.store.serverDetails?.protocol?.features.includes(feature)) throw new AutomationError('feature_unavailable');
  }

  requireChannel(channelId: string, type: string): void {
    if (!this.store.serverDetails?.channels.some(channel => channel.id === channelId && channel.type === type)) {
      throw new AutomationError('invalid_input');
    }
  }

  /** Uploads the files the main process read, in order; the ids then go with the message. */
  async upload(channelId: string): Promise<string[] | undefined> {
    if (!this.files.length) return undefined;
    this.requirePermission(Permission.ATTACH_FILES, channelId);
    const max = this.store.serverDetails?.attachmentStorage?.maxFileBytes;
    if (max && this.files.some(file => file.data.length > max)) throw new AutomationError('too_large');
    const ids: string[] = [];
    for (const file of this.files) {
      const handle = uploadAttachment(channelId, new File([file.data as BlobPart], file.name, { type: file.mime }), undefined, this.client);
      const cancel = (): void => handle.cancel();
      this.signal.addEventListener('abort', cancel, { once: true });
      try {
        ids.push((await handle.promise).id);
      } catch {
        this.ensureCurrent();
        throw new AutomationError('failed');
      } finally {
        this.signal.removeEventListener('abort', cancel);
      }
      this.ensureCurrent();
    }
    return ids;
  }
}
