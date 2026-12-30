-- Only WAV used to be recognized as audio. Files already sent keep the generic
-- type (or, for M4A, the type of a video), so the chat showed them without a
-- player and the search for audio left them out.
UPDATE message_attachments SET mime_type = CASE
    WHEN lower(original_name) LIKE '%.mp3' THEN 'audio/mpeg'
    WHEN lower(original_name) LIKE '%.flac' THEN 'audio/flac'
    WHEN lower(original_name) LIKE '%.aac' THEN 'audio/aac'
    ELSE 'audio/ogg'
  END
  WHERE kind = 'file' AND mime_type = 'application/octet-stream'
    AND (lower(original_name) LIKE '%.mp3' OR lower(original_name) LIKE '%.flac' OR lower(original_name) LIKE '%.aac'
      OR lower(original_name) LIKE '%.ogg' OR lower(original_name) LIKE '%.oga' OR lower(original_name) LIKE '%.opus');
UPDATE message_attachments SET kind = 'file', mime_type = 'audio/mp4'
  WHERE kind = 'video' AND mime_type = 'video/mp4' AND lower(original_name) LIKE '%.m4a';
