-- owner-claim. The SHA-256 of the one-time secret in the owner link printed by
-- `monky create` and `monky owner-link`, never the secret itself. While it is set
-- and the server has no owner, only the identity presenting that secret becomes
-- the owner, and the hash is cleared in the same step.
ALTER TABLE server_meta ADD COLUMN owner_claim_hash TEXT DEFAULT NULL;
