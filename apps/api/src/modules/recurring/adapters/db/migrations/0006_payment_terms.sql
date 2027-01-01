-- «Змінити платіж» (BUD-07@PoC FR 23): «Зміни діють для майбутніх списань. Уже сплачені лишаться як були.» Charges are
-- projections of a payment's terms (FR 17), so the terms it had are kept, each up to the day before the change that
-- ended them; the charges up to that day stay projections of them. Rows are only added, never changed, but for a merge
-- of categories. Row-level security on household_id is added by the migration runner (ARC-03 FR 2). Old code does not
-- read this table.
CREATE TABLE payment_terms (
  household_id uuid NOT NULL,
  id uuid NOT NULL,
  payment_id uuid NOT NULL,
  -- The last day these terms rule, included; they rule from the day after the span before (or from the start).
  until_on date NOT NULL,
  type text NOT NULL CHECK (type IN ('expense', 'income')),
  frequency text NOT NULL CHECK (frequency IN ('week', 'two-weeks', 'month', 'quarter', 'year')),
  expected_amount numeric(38, 18) NOT NULL CHECK (expected_amount > 0),
  expected_currency text NOT NULL CHECK (expected_currency ~ '^[A-Z][A-Z0-9]{2,9}$'),
  variable boolean NOT NULL,
  anchor_date date NOT NULL,
  end_date date,
  category_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, id),
  -- One span ends on a day: two changes never overlap.
  UNIQUE (household_id, payment_id, until_on),
  -- Checked at commit (DEFERRABLE): rows of one transaction may come in any order (the synthetic loader, ARC-03 FR 6).
  FOREIGN KEY (household_id, payment_id) REFERENCES payments (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
-- BUD-01 FR 8, FR 12: a category the former terms name is in use, and a merge moves them too.
CREATE INDEX payment_terms_by_category ON payment_terms (household_id, category_id) WHERE category_id IS NOT NULL;
