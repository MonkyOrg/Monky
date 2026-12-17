import type { WebSocket } from 'ws';
import {
  MessageType, Permission, ProtocolErrorCode, SERVER_FILES_FEATURE, serverFilesDeleteSchema, serverFilesListSchema,
  type ServerFilesDeletePayload, type ServerFilesListPayload, type ServerMessage,
} from '@monky/shared';
import type { AttachmentService } from '../../application/services/AttachmentService';
import type { PermissionService } from '../../application/services/PermissionService';
import { auditRef } from '../../application/services/ServerAuditService';
import type { ServerFilesService } from '../../application/services/ServerFilesService';
import type { AuditRecorder } from './AuditRecorder';
import type { ClientSession, SignedInSession } from './ClientSession';
import { route, type Route } from './routing/MessageRouter';

export interface ServerFilesHost {
  readonly serverFiles?: ServerFilesService;
  readonly attachments: Pick<AttachmentService, 'getStorageInfo'>;
  readonly permissions: Pick<PermissionService, 'getRoleAccessVersion'>;
  readonly auditLog: Pick<AuditRecorder, 'enabled' | 'record' | 'channel' | 'identity'>;
  /** Null while a change to channel access is in progress. */
  channelAccessVersion(): number | null;
  isCurrentSession(session: ClientSession): boolean;
  send(ws: WebSocket, message: ServerMessage): void;
  sendError(ws: WebSocket, code: ProtocolErrorCode, message: string, requestId?: string): void;
}

const ACCESS_CHANGED = 'As permissões mudaram enquanto a lista era lida. Abra a lista de novo.';

/**
 * The chat files the server keeps (server-files): its managers list them and
 * remove the ones they choose. The messages stay, with a placeholder saying a
 * manager removed the file; who has them open sees it at once (the removal
 * listener of AttachmentService).
 */
export class ServerFilesHandler {
  constructor(private readonly host: ServerFilesHost) {}

  routes(): Route[] {
    const unavailable = {
      when: (session: ClientSession) => session.protocol?.features.includes(SERVER_FILES_FEATURE) !== true,
      message: 'A lista de arquivos do servidor exige um cliente atualizado.',
    };
    const service = {
      available: () => this.host.serverFiles !== undefined,
      message: 'A lista de arquivos não está disponível neste servidor.',
    };
    return [
      route({
        types: [MessageType.SERVER_FILES_LIST], unavailable, service, permission: Permission.MANAGE_SERVER,
        schema: { type: serverFilesListSchema, message: 'Pedido de arquivos inválido.' },
        handle: ({ session, payload, requestId }) => this.list(session, payload, requestId),
      }),
      route({
        types: [MessageType.SERVER_FILES_DELETE], unavailable, service, permission: Permission.MANAGE_SERVER,
        schema: { type: serverFilesDeleteSchema, message: 'Arquivos inválidos.' },
        handle: ({ session, payload, requestId }) => this.delete(session, payload, requestId),
      }),
    ];
  }

  /** Whether who may read which channel is as it was when the request arrived. */
  private captureAccess(): () => boolean {
    const channels = this.host.channelAccessVersion();
    const roles = this.host.permissions.getRoleAccessVersion();
    return () => channels !== null && roles !== null
      && channels === this.host.channelAccessVersion() && roles === this.host.permissions.getRoleAccessVersion();
  }

  private async list(session: SignedInSession, payload: ServerFilesListPayload, requestId?: string): Promise<void> {
    const files = this.host.serverFiles;
    if (!files) return;
    const unchanged = this.captureAccess();
    const page = await files.list(session.user.id, payload);
    if (!this.host.isCurrentSession(session)) return;
    if (!unchanged()) {
      this.host.sendError(session.ws, ProtocolErrorCode.PERMISSION_DENIED, ACCESS_CHANGED, requestId);
      return;
    }
    this.host.send(session.ws, { type: MessageType.SERVER_FILES_PAGE, requestId, payload: page });
  }

  private async delete(session: SignedInSession, payload: ServerFilesDeletePayload, requestId?: string): Promise<void> {
    const files = this.host.serverFiles;
    if (!files) return;
    const unchanged = this.captureAccess();
    const removed = await files.remove(session.user.id, payload.ids, () => unchanged() && this.host.isCurrentSession(session));
    if (removed === null) {
      if (this.host.isCurrentSession(session)) {
        this.host.sendError(session.ws, ProtocolErrorCode.PERMISSION_DENIED, ACCESS_CHANGED, requestId);
      }
      return;
    }
    const storage = await this.host.attachments.getStorageInfo();
    if (this.host.isCurrentSession(session)) {
      this.host.send(session.ws, {
        type: MessageType.SERVER_FILES_DELETED, requestId, payload: { removed: removed.map((file) => file.id), storage },
      });
    }
    if (!this.host.auditLog.enabled) return;
    for (const file of removed) {
      this.host.auditLog.record(session, 'attachment.delete', {
        target: auditRef.of('file', file.id, file.originalName),
        related: { channel: await this.host.auditLog.channel(file.channelId), author: await this.host.auditLog.identity(file.userId) },
      });
    }
  }
}
