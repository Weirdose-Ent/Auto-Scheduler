-- Changes made on phones while the computer with the lists and Postiz is off.
-- Run once in the D1 database bound to the phone site as WAITING.
CREATE TABLE IF NOT EXISTS waiting (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  grp TEXT NOT NULL,
  kind TEXT NOT NULL,     -- list | post
  who TEXT NOT NULL,      -- the signed-in email, to tell them if it didn't work
  label TEXT NOT NULL,    -- the item's title, for the same
  body TEXT NOT NULL,     -- the change, as JSON
  at TEXT NOT NULL,       -- when it was made
  claimed INTEGER,        -- when a visit started sending it
  problem TEXT            -- why it couldn't go through
);
CREATE INDEX IF NOT EXISTS waiting_grp ON waiting (grp, n);
-- The last lists and posts seen from each group's servers.
CREATE TABLE IF NOT EXISTS seen (grp TEXT PRIMARY KEY, body TEXT NOT NULL);
