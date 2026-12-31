import { MessageType, type OwnIdentitySession, type ServerDetails, type UserSummary } from '@monky/shared';
import type { ProtocolClient } from '../connection/ProtocolClient';
import { BoundRequests, SessionBinding } from '../session/sessionBinding';

/** How often a list of devices on screen is read again. */
export const OWN_SESSIONS_REFRESH_MS = 5000;

type SessionsClient = Pick<ProtocolClient, 'getStatus' | 'getConnectionId' | 'cancelRequest'> & {
  sendRequest(type: MessageType.IDENTITY_SESSIONS_GET, payload: Record<string, never>, requestId: string): Promise<unknown>;
  sendRequest(type: MessageType.IDENTITY_SESSION_DISCONNECT, payload: { sessionId: string }, requestId: string): Promise<unknown>;
};

/** A server this app is signed in to. */
export interface IdentityServer {
  readonly client: SessionsClient;
  readonly serverStore: {
    readonly serverDetails: Pick<ServerDetails, 'id' | 'protocol'> | null;
    readonly currentUser: Pick<UserSummary, 'id' | 'sessionId' | 'isBot' | 'publicKey'> | null;
  };
}

/** A device signed in with the same identity, and where it was seen. */
export interface OwnDevice<S extends IdentityServer> {
  id: string;
  current: boolean;
  connections: Array<{ server: S; session: OwnIdentitySession }>;
}

export interface OwnDeviceList<S extends IdentityServer> {
  devices: OwnDevice<S>[];
  /** Servers that answered. */
  consulted: number;
  /** Connected servers that do not tell, or failed to. */
  unavailable: number;
}

interface OwnSessionsHost<S extends IdentityServer> {
  publicKey: string;
  servers(): readonly S[];
  /** A server that refused or did not answer; the others go on. */
  failed(action: 'read' | 'disconnect', error: unknown): void;
}

/**
 * Where one identity is online, among the servers this app is connected to:
 * there is no central list, so each server answers for its own sessions.
 */
export class OwnIdentitySessions<S extends IdentityServer> {
  private readonly requests = new Map<S, BoundRequests>();
  /** The latest read; an older one that answers later is dropped. */
  private generation = 0;
  private cancellations = 0;

  constructor(private readonly host: OwnSessionsHost<S>) {}

  /** Every device seen now, or null when another read, a disconnect or `cancel` came in the meantime. */
  public async read(): Promise<OwnDeviceList<S> | null> {
    const generation = ++this.generation;
    const reached = this.host.servers().filter(server => this.reaches(server));
    const devices = new Map<string, OwnDevice<S>>();
    let consulted = 0;
    await Promise.all(reached.map(async server => {
      if (!server.serverStore.serverDetails?.protocol?.features.includes('identity-sessions')) return;
      const binding = new SessionBinding(server.client, server.serverStore, () => this.host.servers().includes(server));
      const current = () => generation === this.generation && !binding.failure();
      try {
        const { sessions } = await this.requestsOf(server)
          .send(id => server.client.sendRequest(MessageType.IDENTITY_SESSIONS_GET, {}, id)) as { sessions: OwnIdentitySession[] };
        if (!current()) return;
        consulted++;
        for (const session of sessions) {
          const device = devices.get(session.deviceId) ?? { id: session.deviceId, current: false, connections: [] };
          device.current ||= session.current;
          device.connections.push({ server, session });
          devices.set(device.id, device);
        }
      } catch (error) {
        if (current()) this.host.failed('read', error);
      }
    }));
    if (generation !== this.generation) return null;
    return { devices: [...devices.values()], consulted, unavailable: reached.length - consulted };
  }

  /** Signs a device out of every server it was seen on, one after the other. */
  public async disconnect(device: OwnDevice<S>): Promise<void> {
    const cancellations = this.cancellations;
    // What was being read may still show the device.
    this.generation++;
    for (const { server, session } of device.connections) {
      if (cancellations !== this.cancellations) return;
      if (!this.host.servers().includes(server) || !this.reaches(server)) continue;
      try {
        await this.requestsOf(server)
          .send(id => server.client.sendRequest(MessageType.IDENTITY_SESSION_DISCONNECT, { sessionId: session.sessionId }, id));
      } catch (error) {
        if (cancellations === this.cancellations) this.host.failed('disconnect', error);
      }
    }
  }

  /** Drops what is still out; its answers no longer matter. */
  public cancel(): void {
    this.generation++;
    this.cancellations++;
    for (const requests of this.requests.values()) requests.cancel();
    this.requests.clear();
  }

  private reaches(server: S): boolean {
    return server.client.getStatus() === 'CONNECTED' && server.serverStore.currentUser?.publicKey === this.host.publicKey;
  }

  private requestsOf(server: S): BoundRequests {
    const requests = this.requests.get(server) ?? new BoundRequests(server.client);
    this.requests.set(server, requests);
    return requests;
  }
}
