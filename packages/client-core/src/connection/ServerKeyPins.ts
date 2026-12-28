import type { ServerKeyExpectation } from '@monky/shared';
import { serverAddressKey, sameServerAddress, type ServerAddress } from '../address/serverAddress';
import { silentLogger, type CoreLogger } from '../log';
import type { ServerKeyBook } from './ProtocolClient';

/** A server the person saved, with the key pinned for it, if any. */
export interface PinnedServer extends ServerAddress {
  serverKey?: string;
}

/** Where the app keeps its saved servers; the pins live on them. */
export interface SavedServerRecords {
  find(address: ServerAddress): PinnedServer | undefined;
  all(): readonly PinnedServer[];
  /** Writes `serverKey` on that saved server and persists the list. */
  savePin(server: PinnedServer, serverKey: string): void;
}

/**
 * The server keys this app expects per address (server-key-auth, #821): pinned
 * on saved servers, held for an address being accepted before it is saved,
 * named by an invitation, and the one-time owner claims of owner links.
 */
export class ServerKeyPins implements ServerKeyBook {
  /** Keys a protected sign-in pinned at an address not saved yet (an invitation being accepted). */
  private readonly unsaved = new Map<string, string>();
  private readonly invited = new Map<string, string>();
  private readonly ownerClaims = new Map<string, string>();

  constructor(private readonly records: SavedServerRecords, private readonly log: CoreLogger = silentLogger) {}

  public expectation(address: ServerAddress): ServerKeyExpectation {
    const key = serverAddressKey(address);
    return { pinned: this.records.find(address)?.serverKey ?? this.unsaved.get(key), invited: this.invited.get(key) };
  }

  public pinnedElsewhere(serverKey: string, address: ServerAddress): boolean {
    return this.records.all().some((server) => server.serverKey === serverKey && !sameServerAddress(server, address))
      || [...this.unsaved].some(([key, pinned]) => pinned === serverKey && key !== serverAddressKey(address));
  }

  /**
   * Accepting an invitation that names the server's key: its sign-in at this
   * address expects that key instead of a pinned one, until it ends. Remote
   * pins are replaced only this way.
   */
  public expectInvited(address: ServerAddress, serverKey: string): () => void {
    const key = serverAddressKey(address);
    this.invited.set(key, serverKey);
    return () => {
      if (this.invited.get(key) === serverKey) this.invited.delete(key);
    };
  }

  /** Accepting an owner link (owner-claim): the sign-in at this address carries its claim, until it ends. Never saved. */
  public expectOwnerClaim(address: ServerAddress, ownerClaim: string): () => void {
    const key = serverAddressKey(address);
    this.ownerClaims.set(key, ownerClaim);
    return () => {
      if (this.ownerClaims.get(key) === ownerClaim) this.ownerClaims.delete(key);
    };
  }

  public ownerClaimFor(address: ServerAddress): string | undefined {
    return this.ownerClaims.get(serverAddressKey(address));
  }

  /** Pins the key a protected sign-in at this address just used. A server not saved yet keeps it until it is. */
  public pin(address: ServerAddress, serverKey: string): void {
    const key = serverAddressKey(address);
    this.invited.delete(key);
    const server = this.records.find(address);
    if (!server) {
      this.unsaved.set(key, serverKey);
      return;
    }
    if (server.serverKey === serverKey) return;
    this.log.info('STORE', `Pinning the server key of ${server.host}:${server.port}`, { replaced: Boolean(server.serverKey) });
    this.records.savePin(server, serverKey);
  }

  /** The key held for an address that is being saved now; it moves onto the saved server. */
  public takeUnsaved(address: ServerAddress): string | undefined {
    const key = serverAddressKey(address);
    const pinned = this.unsaved.get(key);
    this.unsaved.delete(key);
    return pinned;
  }

  /** "Add address": another address of a saved server signs in bound to the key that server pinned. */
  public carry(address: ServerAddress, serverKey: string | undefined): void {
    const key = serverAddressKey(address);
    this.unsaved.delete(key);
    if (serverKey) this.unsaved.set(key, serverKey);
  }

  /** Another account signed in: nothing held for the previous one applies. */
  public clearUnsaved(): void {
    this.unsaved.clear();
  }
}
