-- ENG-09@engine FR 7, FR 13: which account format a file of an applied batch confirmed, so that a corrected rule can
-- show the imports it may have affected.
--
-- `batch_format_uses`: one row for a file of a batch and a format. `fields` — the names of the memory fields the file
-- confirmed; `corrected` — those of them whose earlier remembered value its confirmation replaced. Names of fields only:
-- no value, column name or word of the file. A row goes with its file.
-- Expand only: a new table; earlier code never reads or writes it. Row-level security on household_id is added by the
-- migration runner (ARC-03 FR 2).
CREATE TABLE batch_format_uses (
  household_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  file_id uuid NOT NULL,
  account_id uuid NOT NULL,
  format_id uuid NOT NULL,
  format_version integer NOT NULL CHECK (format_version >= 1),
  fields text[] NOT NULL,
  corrected text[] NOT NULL,
  PRIMARY KEY (household_id, file_id, format_id),
  FOREIGN KEY (household_id, batch_id, file_id) REFERENCES batch_files (household_id, batch_id, id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX batch_format_uses_batch ON batch_format_uses (household_id, batch_id);
CREATE INDEX batch_format_uses_format ON batch_format_uses (household_id, format_id);
