-- IMP-03@PoC FR 28, FR 29 «Очевидна пара»: a transfer the system joined itself is marked (`joined_by_system`), with the
-- import batch whose search joined it (`joined_batch_id`, for «Результат»; null — «Шукати пари знову»). FR 26: a pair a
-- person took apart («Роз'єднати») is kept in `transfer_unpairs`, so the system never joins it again; it stays a
-- proposal (unlike `transfer_dismissals`). Ids only; no foreign key, so it outlives a delete undone by «Відмінити».
-- Expand only: a column with a default and a new table; earlier code neither reads nor writes them. Row-level security
-- on household_id is added by the migration runner (ARC-03 FR 2).
ALTER TABLE transfers ADD COLUMN joined_by_system boolean NOT NULL DEFAULT false;
ALTER TABLE transfers ADD COLUMN joined_batch_id uuid;
CREATE TABLE transfer_unpairs (
  household_id uuid NOT NULL,
  outflow_id uuid NOT NULL,
  inflow_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, outflow_id, inflow_id),
  CHECK (outflow_id <> inflow_id)
);
