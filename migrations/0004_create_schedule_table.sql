-- Migration number: 0004 	 2026-12-08T22:00:00.000Z
-- What the scheduled checks run on, as the last one saw it: the page states this instead of a number
-- kept beside the deployment's triggers.crons by hand.
CREATE TABLE IF NOT EXISTS schedule (
    id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
    cron TEXT NOT NULL,
    seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);
