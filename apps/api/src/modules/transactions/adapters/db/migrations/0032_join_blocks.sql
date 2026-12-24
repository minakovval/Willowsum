-- IMP-03@PoC FR 33: an operation a bulk action of «Односторонні» changed is never joined by the system afterwards, so the
-- undo of the action cannot bring a pair about («Очевидна пара», the transfers of a table); a person still can. Ids only;
-- no foreign key, as transfer_unpairs, so it outlives a delete undone by «Відмінити».
-- Expand only: a new table; earlier code neither reads nor writes it. Row-level security on household_id is added by the
-- migration runner (ARC-03 FR 2).
CREATE TABLE auto_join_blocks (
  household_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, transaction_id)
);
