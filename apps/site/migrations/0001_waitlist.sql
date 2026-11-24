-- the public waitlist (Cloudflare D1). Same fields as the app's WaitlistEntry.
CREATE TABLE IF NOT EXISTS waitlist (
  email TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'site',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- per-IP rate limit (hashed IP, never the raw address)
CREATE TABLE IF NOT EXISTS waitlist_hits (ip_hash TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS waitlist_hits_ip ON waitlist_hits (ip_hash, at);
