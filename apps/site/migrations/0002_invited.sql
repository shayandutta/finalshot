-- when an invite email was sent (null = not invited yet)
ALTER TABLE waitlist ADD COLUMN invited_at TEXT;
