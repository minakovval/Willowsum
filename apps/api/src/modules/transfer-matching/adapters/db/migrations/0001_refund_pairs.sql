-- IMP-03@PoC FR 10, AC8 (refund part): a confirmed «повернення» pair — a purchase (a debit) and its refund (a credit) of
-- one account and currency. The ledger does not change (a refund pair is no transfer); the refund takes the purchase's
-- category (module categorization), and what it had before is kept here, so «Роз'єднати» restores it.
-- A transaction is in one refund pair at most. Ids and category ids only (no foreign key across schemas).
-- `carried_version` is the refund's category row version the pair wrote; null — the refund kept its own category (it had
-- an expense one) or the purchase had none. `before_*` is the refund's category before (as `transaction_categories`).
-- Expand only: a new table in a new schema; earlier code never reads it. Row-level security on household_id is added by
-- the migration runner (ARC-03 FR 2).
CREATE TABLE refund_pairs (
  household_id uuid NOT NULL,
  refund_id uuid NOT NULL,
  purchase_id uuid NOT NULL,
  carried_version integer CHECK (carried_version >= 1),
  before_category_id uuid,
  before_source text CHECK (before_source IN ('manual', 'rule', 'merchant', 'bank', 'dictionary', 'none')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, refund_id),
  UNIQUE (household_id, purchase_id),
  CHECK (refund_id <> purchase_id),
  CHECK ((carried_version IS NULL) = (before_source IS NULL)),
  CHECK (before_source IS NULL OR (before_category_id IS NULL) = (before_source = 'none'))
);
