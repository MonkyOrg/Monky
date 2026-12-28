-- server-files. Who removed a chat file whose message stays: 'storage' for the
-- automatic cleanup of a full storage, 'admin' for a server manager. Only rows
-- with evicted = 1 have one; the ones evicted before it came from the cleanup.
ALTER TABLE message_attachments ADD COLUMN removed_by TEXT DEFAULT NULL
  CHECK (removed_by IS NULL OR removed_by IN ('storage', 'admin'));
UPDATE message_attachments SET removed_by = 'storage' WHERE evicted = 1;

-- The managers' list orders the files kept by size too.
CREATE INDEX IF NOT EXISTS idx_attachments_size ON message_attachments(evicted, size_bytes);
