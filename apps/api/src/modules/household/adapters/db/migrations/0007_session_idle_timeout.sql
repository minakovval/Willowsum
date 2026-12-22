-- The idle timeout of web sessions of a space's users, in minutes (ACC-04@accounts FR 7; NFR-01@accounts FR 9): the
-- Owner changes it within 5–60; a user of several spaces gets the shortest. Expand only, with a default: the previous
-- code never reads the column and inserts spaces without it.
ALTER TABLE households ADD COLUMN session_idle_minutes smallint NOT NULL DEFAULT 15
  CHECK (session_idle_minutes BETWEEN 5 AND 60);
