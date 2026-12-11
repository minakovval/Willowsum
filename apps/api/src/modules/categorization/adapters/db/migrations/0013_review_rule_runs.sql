-- BUD-12@PoC FR 14 (row D4, part 2): «Запам'ятати: <мерчант> → <категорія>» in «До розбору» — one operation that makes the
-- rule (or finds the same one), sets its category on the group's queued transactions that have no category set by hand and
-- confirms them (module transactions), and its one «Скасувати» (24 hours, BUD-12 FR 6).
--
-- Expand only: two new tables, nothing of the earlier ones changes; the previous code neither reads nor writes them.
-- Row-level security on household_id is added by the migration runner (ARC-03 FR 2).

-- A run: the group's merchant (its id in module merchants), the rule, whether this run made the rule («Скасувати» then
-- removes it), the category the rule gives, who and when, the counts. `completed` or `undone`.
CREATE TABLE review_rule_runs (
  household_id uuid NOT NULL,
  id uuid NOT NULL,
  actor_account_id uuid NOT NULL,
  undo_actor_account_id uuid,
  merchant_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  rule_created boolean NOT NULL,
  category_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('completed', 'undone')),
  -- Confirmed transactions, and those among them whose category the run set.
  confirmed_count integer NOT NULL CHECK (confirmed_count >= 0),
  categorized_count integer NOT NULL CHECK (categorized_count >= 0),
  -- «Скасувати»: how many went back to the queue, how many did not (changed since), whether the rule was removed.
  restored_count integer CHECK (restored_count >= 0),
  not_restored_count integer CHECK (not_restored_count >= 0),
  rule_removed boolean,
  created_at timestamptz NOT NULL,
  undone_at timestamptz,
  PRIMARY KEY (household_id, id)
);

-- The confirmed transactions of a run: the version module transactions left (what «Скасувати» expects) and, where the run
-- set the category, what it was before and the version of the category's row after.
CREATE TABLE review_rule_run_items (
  household_id uuid NOT NULL,
  run_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  after_version integer NOT NULL,
  category_changed boolean NOT NULL DEFAULT false,
  before_category_id uuid,
  before_source text,
  before_rule_id uuid,
  after_category_version integer,
  PRIMARY KEY (household_id, run_id, transaction_id),
  FOREIGN KEY (household_id, run_id) REFERENCES review_rule_runs (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
