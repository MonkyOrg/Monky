import type { WebSocket } from 'ws';
import {
  LIMITS, MessageType, Permission, ProtocolErrorCode, serverSoundMimeTypeOf, serverSoundRemoveSchema, serverSoundSetSchema,
  type AppSoundKey, type ServerMessage, type ServerSoundPack, type ServerSoundSetPayload,
} from '@monky/shared';
import type { ServerSoundPackService } from '../../application/services/ServerSoundPackService';
import { Logger } from '../logger/Logger';
import type { AuditRecorder } from './AuditRecorder';
import type { ClientSession, SignedInSession } from './ClientSession';
import { route, type Route } from './routing/MessageRouter';

export const SERVER_SOUND_PACK_FEATURE = 'server-sound-pack';

export interface ServerSoundPackHost {
  readonly serverSounds?: ServerSoundPackService;
  readonly auditLog: Pick<AuditRecorder, 'record'>;
  send(ws: WebSocket, message: ServerMessage): void;
  sendError(ws: WebSocket, code: ProtocolErrorCode, message: string, requestId?: string): void;
  publish(messageFor: (session: SignedInSession) => ServerMessage | undefined, skip?: WebSocket): void;
}

/** Whether this connection is told about the pack: people whose app negotiated it, never bots. */
export function receivesSoundPack(session: ClientSession): boolean {
  return !session.isBot && session.protocol?.features.includes(SERVER_SOUND_PACK_FEATURE) === true;
}

/**
 * The server's sound pack (server-sound-pack): the app sounds a manager of the
 * server replaces for every member, one cue at a time. A cue left out keeps
 * the app's own sound.
 */
export class ServerSoundPackHandler {
  constructor(private readonly host: ServerSoundPackHost) {}

  routes(): Route[] {
    const unavailable = {
      when: (session: ClientSession) => !receivesSoundPack(session),
      message: 'Os sons do servidor exigem um cliente e servidor atualizados.',
    };
    const service = {
      available: () => this.host.serverSounds !== undefined,
      legacyCode: ProtocolErrorCode.INTERNAL_ERROR,
      message: 'Os sons do servidor não estão disponíveis neste servidor.',
    };
    return [
      route({
        types: [MessageType.SERVER_SOUND_SET], unavailable, service, permission: Permission.MANAGE_SERVER,
        schema: { type: serverSoundSetSchema, message: 'Som inválido.' },
        handle: ({ session, payload, requestId }) => this.set(session, payload, requestId),
      }),
      route({
        types: [MessageType.SERVER_SOUND_REMOVE], unavailable, service, permission: Permission.MANAGE_SERVER,
        schema: { type: serverSoundRemoveSchema, message: 'Som inválido.' },
        handle: ({ session, payload, requestId }) => this.update(session, payload.sound, requestId,
          sounds => sounds.remove(payload.sound)),
      }),
    ];
  }

  private async set(session: SignedInSession, payload: ServerSoundSetPayload, requestId?: string): Promise<void> {
    const bytes = Buffer.from(payload.audioBase64, 'base64');
    // Only canonical base64 round-trips, so nothing past the bytes checked is stored.
    if (bytes.toString('base64') !== payload.audioBase64 || bytes.length > LIMITS.MAX_SERVER_SOUND_SIZE) {
      this.host.sendError(session.ws, ProtocolErrorCode.BAD_REQUEST, 'Som inválido ou maior que 1 MB.', requestId);
      return;
    }
    if (serverSoundMimeTypeOf(bytes) !== payload.mimeType) {
      this.host.sendError(session.ws, ProtocolErrorCode.BAD_REQUEST, 'Formato de som não suportado. Use WAV, MP3, OGG ou WebM.', requestId);
      return;
    }
    await this.update(session, payload.sound, requestId, sounds => sounds.set(payload.sound, payload.mimeType, bytes));
  }

  private async update(
    session: SignedInSession, sound: AppSoundKey, requestId: string | undefined,
    change: (sounds: ServerSoundPackService) => Promise<ServerSoundPack>,
  ): Promise<void> {
    const sounds = this.host.serverSounds;
    if (!sounds) return;
    let soundPack: ServerSoundPack;
    try {
      soundPack = await change(sounds);
    } catch (error) {
      Logger.error('SOUNDBOARD', `Could not change the server sound "${sound}".`, error);
      this.host.sendError(session.ws, ProtocolErrorCode.INTERNAL_ERROR, 'Não foi possível salvar o som do servidor.', requestId);
      return;
    }
    this.host.auditLog.record(session, 'server.update', { changes: [{ field: 'soundPack', after: sound }] });
    const message: ServerMessage<MessageType.SERVER_SOUND_PACK_UPDATED> = {
      type: MessageType.SERVER_SOUND_PACK_UPDATED, payload: { soundPack },
    };
    this.host.send(session.ws, { ...message, requestId });
    this.host.publish(recipient => receivesSoundPack(recipient) ? message : undefined, session.ws);
  }
}
