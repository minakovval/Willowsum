-- IMP-03@PoC FR 10, FR 11, FR 12 «Не пара» for a refund pair and a hold pair: a proposed pair the user rejected is never
-- proposed again, even after a confirmation is undone («Роз'єднати»). One row per rejected pair: `kind` `refund`
-- (`first_id` the purchase, `second_id` its refund) or `hold` (`first_id` the hold, `second_id` its charge). The transfers'
-- own «Не пара» is module transactions' (`transfer_dismissals`). Ids only (no foreign key across schemas). Expand only:
-- a new table; earlier code never reads it. Row-level security on household_id is added by the migration runner
-- (ARC-03 FR 2).
CREATE TABLE pair_dismissals (
  household_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('refund', 'hold')),
  first_id uuid NOT NULL,
  second_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, kind, first_id, second_id),
  CHECK (first_id <> second_id)
);
