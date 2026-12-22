-- Receipts entered by hand and their binding to a transaction (BUD-15@import FR 3, FR 12; wave 19 row 13). Row-level
-- security on household_id is added by the migration runner (ARC-03 FR 2). `transaction_id` is the transactions
-- module's opaque id (no foreign key across schemas). `created_by` is the identity module's account.
CREATE TABLE receipts (
  household_id uuid NOT NULL,
  id uuid NOT NULL,
  created_by uuid NOT NULL,
  merchant text NOT NULL CHECK (char_length(merchant) BETWEEN 1 AND 200),
  purchased_on date NOT NULL,
  amount numeric(38,18) NOT NULL CHECK (amount > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3,10}$'),
  restaurant boolean NOT NULL DEFAULT false,
  transaction_id uuid,
  matched_automatically boolean NOT NULL DEFAULT false,
  rejected_transaction_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, id)
);
-- One transaction has at most one receipt, whatever two requests do at once.
CREATE UNIQUE INDEX receipts_transaction ON receipts (household_id, transaction_id) WHERE transaction_id IS NOT NULL;
CREATE INDEX receipts_newest ON receipts (household_id, created_at DESC, id DESC);
