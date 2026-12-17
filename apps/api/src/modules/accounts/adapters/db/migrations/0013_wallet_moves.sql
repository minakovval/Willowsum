-- IMP-02@main-flows FR 2, AC2: a wallet (subaccount) moved between accounts — «Винести в окремий рахунок» and «Приєднати
-- рахунок як гаманець». The wallet keeps its id and its ledger account, so its balance and transactions go with it; this
-- row is what «Скасувати» (within 7 days) reads. The runner adds the household row policy (ARC-03 FR 2). Old code ignores
-- the table (ARC-03 FR 4).
CREATE TABLE wallet_moves (
  household_id uuid NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('split', 'join')),
  subaccount_id uuid NOT NULL,
  -- The account the wallet left (and position it had there) and the account it went to.
  from_account_id uuid NOT NULL,
  from_position integer NOT NULL CHECK (from_position BETWEEN 0 AND 9),
  to_account_id uuid NOT NULL,
  actor_account_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  PRIMARY KEY (household_id, id),
  CHECK (from_account_id <> to_account_id)
);
CREATE INDEX wallet_moves_by_wallet ON wallet_moves (household_id, subaccount_id);
