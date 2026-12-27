-- ENG-08@engine FR 6, FR 7: the person's answers to the new engine's open fields, kept with the file of a batch.
-- `file_engine_answers`: one row for a file. The answers hold words and typed sums of the file, so they are sealed with
-- the space's key (household `SpaceKeys.sealBytes`, purpose `engine-answers:<batch file id>`): the file's, not one
-- parse's, so they outlive a re-parse of the file. A new parse of the whole batch deletes them; a row goes with its file.
-- Expand only: a new table; earlier code never reads or writes it. Row-level security on household_id is added by the
-- migration runner (ARC-03 FR 2).
CREATE TABLE file_engine_answers (
  household_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  batch_file_id uuid NOT NULL,
  answers_sealed bytea NOT NULL CHECK (octet_length(answers_sealed) BETWEEN 1 AND 1048576),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (household_id, batch_file_id),
  FOREIGN KEY (household_id, batch_id, batch_file_id) REFERENCES batch_files (household_id, batch_id, id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX file_engine_answers_batch ON file_engine_answers (household_id, batch_id);
