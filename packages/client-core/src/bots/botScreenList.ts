import { BOT_SCREEN_LIMITS, type BotScreen, type BotScreenRemoved } from '@monky/shared';

/**
 * The miniapps a client knows in its voice rooms, in the order a server can deliver them: a snapshot may overtake
 * the list answer, and an instance ended before the list arrived must not come back.
 */
export class BotScreenList {
  /** Moves with every change, so a list answer asked before one is recognised as old. */
  public version = 0;
  private screens = new Map<string, BotScreen>();
  private dismissedInvitations = new Set<string>();

  get(id: string): BotScreen | undefined { return this.screens.get(id); }
  list(channelId: string): BotScreen[] {
    return [...this.screens.values()].filter((screen) => screen.channelId === channelId);
  }

  isInvitationDismissed(id: string): boolean { return this.dismissedInvitations.has(id); }

  // Local view controls publish their own update; this must not invalidate an in-flight snapshot load.
  setInvitationDismissed(id: string, dismissed: boolean): void {
    if (!this.screens.has(id)) return;
    if (dismissed) this.dismissedInvitations.add(id);
    else this.dismissedInvitations.delete(id);
  }

  upsert(screen: BotScreen): void {
    const previous = this.screens.get(screen.id);
    if (previous && (previous.channelId !== screen.channelId || previous.botId !== screen.botId ||
        (previous.instanceId === screen.instanceId ? previous.revision >= screen.revision : previous.createdAt > screen.createdAt))) return;
    if (previous && previous.instanceId !== screen.instanceId) this.dismissedInvitations.delete(screen.id);
    if (!previous && this.screens.size >= BOT_SCREEN_LIMITS.activePerServer) {
      const oldest = this.screens.keys().next().value;
      if (oldest !== undefined) {
        this.screens.delete(oldest);
        this.dismissedInvitations.delete(oldest);
      }
    }
    this.screens.set(screen.id, screen);
    this.bump(screen.channelId);
  }

  replace(channelId: string, screens: BotScreen[]): void {
    for (const screen of screens) {
      if (this.screens.get(screen.id)?.instanceId !== screen.instanceId) this.dismissedInvitations.delete(screen.id);
    }
    for (const screen of this.list(channelId)) this.screens.delete(screen.id);
    for (const screen of screens) {
      if (screen.channelId === channelId && this.screens.size < BOT_SCREEN_LIMITS.activePerServer) this.screens.set(screen.id, screen);
    }
    for (const id of this.dismissedInvitations) {
      if (!this.screens.has(id)) this.dismissedInvitations.delete(id);
    }
    this.bump(channelId);
  }

  remove(removed: BotScreenRemoved): void {
    const current = this.screens.get(removed.id);
    if (current && (current.channelId !== removed.channelId || current.instanceId !== removed.instanceId)) return;
    this.screens.delete(removed.id);
    this.dismissedInvitations.delete(removed.id);
    // Even an unseen removal invalidates a list response already in flight.
    this.bump(removed.channelId, current ? removed : undefined);
  }

  clear(): void {
    if (!this.screens.size && !this.dismissedInvitations.size) return;
    this.screens.clear();
    this.dismissedInvitations.clear();
    this.bump(null);
  }

  /** `removed` only when the list had it; `channelId` null when everything changed. */
  protected changed(_channelId: string | null, _removed?: BotScreenRemoved): void {}

  protected bump(channelId: string | null, removed?: BotScreenRemoved): void {
    this.version++;
    this.changed(channelId, removed);
  }
}
