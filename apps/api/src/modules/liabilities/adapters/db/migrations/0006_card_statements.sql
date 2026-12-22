-- A credit card's statement as the user typed it from the bank (FIN-14@accounts FR 3): one row per statement date; typing
-- the same date again replaces it. The latest statement date is the card's current statement. What was paid is not stored:
-- it is read from the journal. Expand only (ARC-03 FR 4): a new table the previous code never names; erasing a space
-- there deletes `liabilities`, which cascades here. Row-level security on household_id is added by the migration runner.
CREATE TABLE card_statements (
  household_id uuid NOT NULL,
  account_id uuid NOT NULL,
  statement_date date NOT NULL,
  due_date date NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z][A-Z0-9]{2,9}$'),
  balance numeric(38, 18) NOT NULL CHECK (balance >= 0),
  minimum_payment numeric(38, 18) NOT NULL CHECK (minimum_payment >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, account_id, statement_date),
  CHECK (due_date >= statement_date),
  CHECK (minimum_payment <= balance),
  -- Checked at commit, like liability_terms: a statement and its card may be loaded together in one transaction.
  FOREIGN KEY (household_id, account_id) REFERENCES liabilities (household_id, account_id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
