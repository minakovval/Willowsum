-- BUD-13@import FR 4: the files attached to a transaction. The bytes and the file's name, type and size are the
-- module file-storage's (kind «attachment»); this is the link alone. One file may be attached to several transactions
-- (the same bytes are stored once, EC6).
--
-- No foreign key to `transactions` on purpose: a deletion that can be undone («Відмінити», DS-03 AC10) takes the row
-- out and puts it back with the same id, and its attachments must still be there then. A link of a row that is not
-- there is never read.
--
-- Expand only: a new table; earlier code never reads or writes it. Row-level security on household_id is added by the
-- migration runner (ARC-03 FR 2).
CREATE TABLE transaction_attachments (
  household_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  file_id uuid NOT NULL,
  attached_by uuid NOT NULL,
  attached_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, transaction_id, file_id)
);
-- Whether a file is still attached anywhere, before it is removed from the storage.
CREATE INDEX transaction_attachments_by_file ON transaction_attachments (household_id, file_id);
