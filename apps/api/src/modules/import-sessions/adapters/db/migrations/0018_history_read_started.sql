-- BUD-21@PoC FR 30: the progress of a history file's read. `started_at` — when a run of the read job last took the read
-- up («читання»); null — the read waits in the queue since `requested_at`. A pending read whose progress has not changed
-- for 5 minutes counts as failed (`READ_STALLED`).
--
-- Expand only: a nullable column. The previous code never reads or writes it (its rows keep null: «у черзі»).
ALTER TABLE history_parses ADD COLUMN started_at timestamptz;
