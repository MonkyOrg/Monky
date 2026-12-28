import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The secret of an owner link (owner-claim): 16 random bytes in lowercase hex.
 * Only its SHA-256 reaches the database, so a copy of `server.db` cannot be
 * turned into a working owner link.
 */
export function createOwnerClaim(): { claim: string; hash: string } {
  const claim = randomBytes(16).toString('hex');
  return { claim, hash: hashOwnerClaim(claim) };
}

export function hashOwnerClaim(claim: string): string {
  return createHash('sha256').update(claim, 'utf8').digest('hex');
}

/** Whether `claim` is the secret behind the stored hash, compared in constant time. */
export function ownerClaimMatches(claim: string, storedHash: string): boolean {
  const presented = Buffer.from(hashOwnerClaim(claim), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  return stored.length === presented.length && timingSafeEqual(presented, stored);
}
