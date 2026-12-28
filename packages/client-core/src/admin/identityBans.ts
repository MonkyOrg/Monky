import {
  MessageType, identityBanHistoryPageSchema,
  type ClientMessageArgs, type IdentityBanHistoryEntry, type IdentityBanSummary,
} from '@monky/shared';

/** One ban as the bans list shows it; servers with ban history also send who did and undid it. */
export interface ListedIdentityBan {
  ban: IdentityBanSummary;
  history?: IdentityBanHistoryEntry;
}

/** Bans still in force, or every ban ever made (servers with `identity-ban-history`). */
export type IdentityBanScope = 'active' | 'all';
export type IdentityBanStatus = IdentityBanHistoryEntry['status'];

export interface IdentityBanPage {
  rows: ListedIdentityBan[];
  /** Where the next page starts, or null at the end. */
  nextCursor: number | null;
}

/** Sends one request through the view that lists the bans. */
export type BanRequest = (...message: ClientMessageArgs) => Promise<unknown>;

export function listedBanKey(row: ListedIdentityBan): string {
  return row.history ? String(row.history.id) : row.ban.publicKey;
}

export function listedBanStatus(row: ListedIdentityBan): IdentityBanStatus {
  return row.history?.status ?? 'active';
}

function isBanSummary(value: unknown): value is IdentityBanSummary {
  return typeof value === 'object' && value !== null
    && 'publicKey' in value && typeof value.publicKey === 'string'
    && 'nickname' in value && typeof value.nickname === 'string'
    && 'reason' in value && typeof value.reason === 'string'
    && 'showReason' in value && typeof value.showReason === 'boolean'
    && 'createdAt' in value && typeof value.createdAt === 'number'
    && 'expiresAt' in value && (value.expiresAt === null || typeof value.expiresAt === 'number');
}

/**
 * Reads a page of bans. Servers with ban history page through it, active bans
 * or all of them; older ones only list the bans in force, all at once.
 */
export async function readIdentityBans(
  request: BanRequest, options: { history: boolean; scope: IdentityBanScope; before: number | null },
): Promise<IdentityBanPage> {
  if (options.history) {
    const result = await request(MessageType.IDENTITY_BAN_HISTORY_GET,
      { scope: options.scope, ...(options.before !== null ? { beforeId: options.before } : {}) });
    const page = identityBanHistoryPageSchema.parse(result);
    return { rows: page.entries.map(history => ({ ban: history, history })), nextCursor: page.nextCursor };
  }
  const result = await request(MessageType.IDENTITY_BANS_GET, {});
  const bans = typeof result === 'object' && result !== null && 'bans' in result && Array.isArray(result.bans) ? result.bans : null;
  if (!bans || !bans.every(isBanSummary)) throw new Error('Invalid identity ban list');
  return { rows: bans.map(ban => ({ ban })), nextCursor: null };
}

/** Lifts a ban; with history, exactly the ban listed, not a newer one of the same identity. */
export function unbanRequest(row: ListedIdentityBan): ClientMessageArgs {
  return [MessageType.IDENTITY_UNBAN, { publicKey: row.ban.publicKey, ...(row.history ? { banId: row.history.id } : {}) }];
}
