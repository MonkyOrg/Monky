-- Hidden messages (message-conceal): the reason shown on the cover, as JSON;
-- NULL means the message is shown. Deleting a message keeps it, so undoing the
-- deletion does not publish what was hidden.
ALTER TABLE messages ADD COLUMN conceal_json TEXT;
