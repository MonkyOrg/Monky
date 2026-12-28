import type { MessageType } from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import type { ServerMessageEvents } from '../connection/events';
import type { EventChannel } from '../events/EventBus';
import type { CoreLogger } from '../log';

/** What the call's transports report, and the server messages the SFU follows. */
export interface VoiceTransportEvents extends Pick<ServerMessageEvents,
  `message.${MessageType.SFU_NEW_PRODUCER}` | `message.${MessageType.SFU_PRODUCER_CLOSED}`> {
  'remote.peer_degraded': { sessionId: string };
  'remote.peer_failed': { sessionId: string };
  'remote.peer_recovered': { sessionId: string };
  'sfu.reconnecting': { reason: string };
  'sfu.reconnected': void;
}

/**
 * The app around a call's transports: where they log, the bus they listen to
 * and report on, and how a message from the call's own server is told apart.
 * The desktop routes every server's messages over one bus (#400); the phone
 * has a bus per server, so every message there is the call's.
 */
export interface VoiceEnv {
  readonly log: CoreLogger;
  readonly events: EventChannel<VoiceTransportEvents>;
  /** Whether the message being handled came from `client`'s server. */
  fromClient(client: ProtocolClient): boolean;
}
