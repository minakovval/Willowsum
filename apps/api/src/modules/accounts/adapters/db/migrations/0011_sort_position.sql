-- «Власний порядок» (FIN-12@PoC v2 FR 3, AC1; wave 5 row 13): the position the user dragged an account to within its
-- group, 1-based, kept on the server so every device lists the same order. Expand: one nullable column without a
-- default (PostgreSQL adds it without rewriting the table) and a check that holds for NULL. The previous code never
-- names it, so its inserts get NULL — «never ordered», listed after the ordered accounts in the order of adding, as
-- every account was listed before — and its reads and updates are unchanged. The rows stay under the table's household
-- policy.
ALTER TABLE accounts ADD COLUMN sort_position integer CHECK (sort_position >= 1);
