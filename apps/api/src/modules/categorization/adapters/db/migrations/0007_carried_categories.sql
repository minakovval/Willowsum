-- FIN-03@PoC FR 11, edge case 4 (owner, 2026-11-28, question 1 — a): the category a manual transaction gave the bank's
-- one it was merged into («Об'єднати», IMP-04 FR 5 on import), so «Роз'єднати» can take it off again — back to what the
-- bank's row had before the merge, unless it changed since (its category row's version moved on: the user's choice).
-- One row per pair (the bank's transaction, the manual one), by their opaque ids (no foreign key across schemas).
-- `merge_version` — the manual one's row version of the latest event applied: the events of a pair apply in that
-- order, whatever order their jobs run in. Ids and versions only.
--
-- Expand only: a new table; earlier code never reads it. Row-level security on household_id is added by the migration
-- runner (ARC-03 FR 2).
CREATE TABLE carried_categories (
  household_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  duplicate_id uuid NOT NULL,
  merged boolean NOT NULL,
  merge_version integer NOT NULL CHECK (merge_version >= 0),
  -- The bank's category row version the carry wrote; null — nothing carried, or taken off already.
  carried_version integer CHECK (carried_version >= 1),
  -- The bank's category before the carry (as `transaction_categories`); null with `carried_version`.
  before_category_id uuid,
  before_source text CHECK (before_source IN ('manual', 'rule', 'merchant', 'bank', 'dictionary', 'none')),
  before_rule_id uuid,
  -- The bank's category row version the unmerge wrote taking the category off; null — none written.
  reverted_version integer CHECK (reverted_version >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, transaction_id, duplicate_id),
  CHECK ((carried_version IS NULL) = (before_source IS NULL)),
  CHECK (before_source IS NULL OR (before_category_id IS NULL) = (before_source = 'none'))
);
