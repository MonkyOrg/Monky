import type { AuthSuccessPayload, ServerToClientPayloads } from '@monky/shared';
import type { ConnectionStatus, NetworkDisconnectedPayload, ServerShutdownNotice } from './ProtocolClient';

/** `message.<TYPE>`: a message the server sent, as the client received it. */
export type ServerMessageEvents = {
  [K in keyof ServerToClientPayloads as `message.${K}`]: ServerToClientPayloads[K];
};

/** What a connection tells the app about itself and relays from its server. */
export interface ProtocolClientEvents extends ServerMessageEvents {
  /** A message type the protocol map leaves out (SERVER_STATE) or that is newer than this client. */
  [event: `message.${string}`]: unknown;
  'network.connected': AuthSuccessPayload;
  'network.disconnected': NetworkDisconnectedPayload;
  'network.disposed': void;
  'network.reconnecting': { attempt: number; delay: number };
  'network.server_shutdown': ServerShutdownNotice;
  'network.status': ConnectionStatus;
}
