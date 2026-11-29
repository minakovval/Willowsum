-- IMP-03@PoC FR 11, AC7 (hold part): a confirmed «холд → списання» pair — a hold (a pending debit, hidden once the pair is
-- confirmed) and its final charge (a posted debit) of one account and currency. «Роз'єднати» removes the row and shows the
-- hold again (module transactions). A transaction is in one hold pair at most; that it is in no refund pair either is
-- kept by the code under the space's pairing lock (the two tables are checked together). Ids only (no foreign key
-- across schemas). Expand only: a new table; earlier code never reads it. Row-level security on household_id is added by
-- the migration runner (ARC-03 FR 2).
CREATE TABLE hold_pairs (
  household_id uuid NOT NULL,
  hold_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, hold_id),
  UNIQUE (household_id, charge_id),
  CHECK (hold_id <> charge_id)
);
