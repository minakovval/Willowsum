-- BUD-14@main-flows FR 5, FR 6 (row G8, part 2): the groups of category rules the person closed with «×», and the merges
-- «Об'єднано N правил» can still take back with «Відмінити».
--
-- Expand only: two new tables, nothing of the earlier ones changes; the previous code neither reads nor writes them
-- (ARC-03 FR 4). Row-level security on household_id is added by the migration runner (ARC-03 FR 2).

-- FR 5: a closed group — its rules (the key is their ids in order) and what they were when it was closed (`signature`:
-- conditions, category, tags and «Увімкнено» of each). The group is offered again when its signature differs.
CREATE TABLE rule_merge_dismissals (
  household_id uuid NOT NULL,
  group_key text NOT NULL,
  rule_ids uuid[] NOT NULL,
  signature text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, group_key)
);

-- FR 6: one merge — the rules before it (order, conditions, accounts, category, tags, «Увімкнено», creation time) and the
-- order and the kept rule's version right after it: «Відмінити» works only while nothing of that has changed.
CREATE TABLE rule_merges (
  household_id uuid NOT NULL,
  id uuid NOT NULL,
  actor_account_id uuid NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, id)
);
