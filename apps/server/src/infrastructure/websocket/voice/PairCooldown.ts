/** How long the same person waits before asking something of the same person again. Kept in memory only. */
export class PairCooldown {
  /** `${callerId}:${targetId}` -> earliest time the caller may ask the same person again. */
  private readonly until = new Map<string, number>();

  constructor(private readonly durationMs: number, private readonly now: () => number) {}

  /** Starts the wait for this pair, or returns false when one is still running. */
  public take(callerId: string, targetId: string): boolean {
    const now = this.now();
    for (const [pair, until] of this.until) {
      if (until <= now) this.until.delete(pair);
    }
    const pair = `${callerId}:${targetId}`;
    if (this.until.has(pair)) return false;
    this.until.set(pair, now + this.durationMs);
    return true;
  }
}