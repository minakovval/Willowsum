-- IMP-03@PoC «Очевидна пара» (FR 26, FR 28, FR 29): the refund pairs the system joined are marked, with the import batch
-- whose search joined them; a refund pair a person took apart («Роз'єднати») is remembered and never joined again by the
-- rule (it stays a proposal). Ids only (no foreign key across schemas). Expand only: new columns with a default and a new
-- table; earlier code never reads them. Row-level security on household_id is added by the migration runner (ARC-03 FR 2).
ALTER TABLE refund_pairs
  ADD COLUMN joined_by_system boolean NOT NULL DEFAULT false,
  ADD COLUMN joined_batch_id uuid;

CREATE TABLE pair_unpairs (
  household_id uuid NOT NULL,
  purchase_id uuid NOT NULL,
  refund_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, purchase_id, refund_id),
  CHECK (purchase_id <> refund_id)
);
