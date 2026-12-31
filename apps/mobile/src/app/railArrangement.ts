import { parseRailLayout, serverAddressKey, syncRailLayout, type RailNode, type ServerAddress } from '@monky/client-core';
import { keyValueStorage, readJson, writeJson } from '../platform/storage';

const LAYOUT_KEY = 'monky_server_rail';
const FAVORITES_KEY = 'monky_favorite_servers';

/** How this phone arranges the saved servers: their order, their folders and which are favorites. */
export class RailArrangement {
  private nodes: RailNode[];
  private favorites: Set<string>;

  constructor(private readonly servers: () => readonly ServerAddress[], private readonly changed: () => void) {
    this.nodes = syncRailLayout(parseRailLayout(readJson(LAYOUT_KEY)), servers());
    const stored = readJson(FAVORITES_KEY);
    this.favorites = new Set(Array.isArray(stored) ? stored.filter((key): key is string => typeof key === 'string') : []);
  }

  public get layout(): readonly RailNode[] {
    return this.nodes;
  }

  public update(change: (layout: readonly RailNode[]) => RailNode[]): void {
    this.nodes = syncRailLayout(change(this.nodes), this.servers());
    writeJson(LAYOUT_KEY, this.nodes);
    this.changed();
  }

  /** The saved servers changed: new ones go to the end, removed ones leave the rail and the favorites. */
  public sync(): void {
    this.nodes = syncRailLayout(this.nodes, this.servers());
    writeJson(LAYOUT_KEY, this.nodes);
    const saved = new Set(this.servers().map(serverAddressKey));
    const favorites = [...this.favorites].filter(key => saved.has(key));
    if (favorites.length === this.favorites.size) return;
    this.favorites = new Set(favorites);
    writeJson(FAVORITES_KEY, favorites);
  }

  public isFavorite(server: ServerAddress): boolean {
    return this.favorites.has(serverAddressKey(server));
  }

  public toggleFavorite(server: ServerAddress): void {
    const key = serverAddressKey(server);
    if (!this.favorites.delete(key)) this.favorites.add(key);
    writeJson(FAVORITES_KEY, [...this.favorites]);
    this.changed();
  }

  /** Signing out: the arrangement was of servers that are no longer here. */
  public clear(): void {
    this.nodes = [];
    this.favorites = new Set();
    keyValueStorage.removeItem(LAYOUT_KEY);
    keyValueStorage.removeItem(FAVORITES_KEY);
  }
}