import {
  MessageType, Permission, ProtocolErrorCode, SERVER_FILES_FEATURE, SERVER_FILES_LIMITS, serverFilesDeletedSchema, serverFilesPageSchema,
  type ServerDetails, type ServerFilesDeletePayload, type ServerFilesDeletedPayload, type ServerFilesListPayload,
  type ServerFilesPagePayload, type UserSummary,
} from '@monky/shared';
import { abortError, ProtocolRequestError } from '../errors';
import type { ProtocolClient } from '../connection/ProtocolClient';
import { BoundRequests, SessionBinding, type SessionBindingFailure } from '../session/sessionBinding';
import type { CoreTextKey } from '../i18n/text';

export type ServerFilesFailure = SessionBindingFailure | 'permissionDenied' | 'updateRequired' | 'unavailable' | 'invalidResponse';

export class ServerFilesError extends Error {
  constructor(public readonly reason: ServerFilesFailure) {
    super(reason);
    this.name = 'ServerFilesError';
  }
}

/** What each reason the list stopped is called. */
export const SERVER_FILES_FAILURE_KEYS: Readonly<Record<ServerFilesFailure, CoreTextKey>> = {
  permissionDenied: 'serverFiles.permissionDenied',
  disconnected: 'serverFiles.disconnected',
  serverChanged: 'serverFiles.serverChanged',
  updateRequired: 'serverFiles.updateRequired',
  unavailable: 'serverFiles.unavailable',
  invalidResponse: 'serverFiles.invalidResponse',
};

type FilesClient = Pick<ProtocolClient, 'getStatus' | 'getConnectionId' | 'cancelRequest'> & {
  sendRequest(type: MessageType.SERVER_FILES_LIST, payload: ServerFilesListPayload, requestId: string, timeoutMs: number): Promise<unknown>;
  sendRequest(type: MessageType.SERVER_FILES_DELETE, payload: ServerFilesDeletePayload, requestId: string, timeoutMs: number): Promise<unknown>;
};

export interface ServerFilesStore {
  readonly serverDetails: Pick<ServerDetails, 'id' | 'protocol'> | null;
  readonly currentUser: Pick<UserSummary, 'id' | 'sessionId' | 'isBot'> | null;
  hasPermission(permission: Permission): boolean;
}

/** Whether the server lists and removes its files (server-files); older ones show the list unavailable. */
export function serverHasFileList(store: Pick<ServerFilesStore, 'serverDetails'>): boolean {
  return store.serverDetails?.protocol?.features.includes(SERVER_FILES_FEATURE) === true;
}

/** Whether this member may list and remove the server's files there: a person who manages the server. */
export function canManageServerFiles(store: ServerFilesStore): boolean {
  return serverHasFileList(store) && !!store.currentUser && !store.currentUser.isBot && store.hasPermission(Permission.MANAGE_SERVER);
}

/**
 * Reads and removes the files of one server, for one connection and member;
 * any change makes it refuse instead of mixing servers (#490).
 */
export class ServerFilesSource {
  private readonly binding: SessionBinding;
  private readonly requests: BoundRequests;
  private disposed = false;

  constructor(
    private readonly client: FilesClient,
    private readonly store: ServerFilesStore,
    isActive: () => boolean,
  ) {
    this.binding = new SessionBinding(client, store, isActive);
    this.requests = new BoundRequests(client);
  }

  public assertCurrent(): void {
    if (this.disposed) throw abortError('Server files closed');
    const lost = this.binding.failure();
    if (lost) throw new ServerFilesError(lost);
    if (!serverHasFileList(this.store)) throw new ServerFilesError('updateRequired');
    if (!canManageServerFiles(this.store)) throw new ServerFilesError('permissionDenied');
  }

  public async list(query: ServerFilesListPayload): Promise<ServerFilesPagePayload> {
    const parsed = serverFilesPageSchema.safeParse(await this.send((requestId) => this.client.sendRequest(
      MessageType.SERVER_FILES_LIST, query, requestId, SERVER_FILES_LIMITS.REQUEST_TIMEOUT_MS)));
    if (!parsed.success) throw new ServerFilesError('invalidResponse');
    return parsed.data;
  }

  public async remove(ids: readonly string[]): Promise<ServerFilesDeletedPayload> {
    const parsed = serverFilesDeletedSchema.safeParse(await this.send((requestId) => this.client.sendRequest(
      MessageType.SERVER_FILES_DELETE, { ids: [...ids] }, requestId, SERVER_FILES_LIMITS.REQUEST_TIMEOUT_MS)));
    if (!parsed.success || parsed.data.removed.some((id) => !ids.includes(id))) throw new ServerFilesError('invalidResponse');
    return parsed.data;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.requests.cancel();
  }

  private async send(request: (requestId: string) => Promise<unknown>): Promise<unknown> {
    this.assertCurrent();
    const result = await this.requests.send(async (requestId) => {
      try {
        return await request(requestId);
      } catch (error) {
        if (error instanceof ProtocolRequestError) {
          if (error.code === ProtocolErrorCode.PERMISSION_DENIED || error.code === ProtocolErrorCode.UNAUTHORIZED) {
            throw new ServerFilesError('permissionDenied');
          }
          if (error.code === ProtocolErrorCode.FEATURE_REQUIRES_UPDATE) throw new ServerFilesError('updateRequired');
          if (error.code === ProtocolErrorCode.FEATURE_UNAVAILABLE) throw new ServerFilesError('unavailable');
        }
        throw error;
      }
    });
    // An answer for a server, connection or member no longer on screen is dropped.
    this.assertCurrent();
    return result;
  }
}
