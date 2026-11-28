-- «Об'єднати з іншим рахунком» (FIN-12@PoC FR 12, AC8, EC2; wave 2 row 207): the duplicate merged into the account kept
-- is closed on the merge day and points at that account, so it leaves the list — «Показати закриті» too — while its
-- row stays for the history of the audit log and of earlier reports. Expand: a nullable column without a default; the
-- previous code never names it, so its inserts get «not merged» and its reads and updates are unchanged.
ALTER TABLE accounts ADD COLUMN merged_into uuid;
ALTER TABLE accounts
  ADD CONSTRAINT accounts_merged_into_fk FOREIGN KEY (household_id, merged_into) REFERENCES accounts (household_id, id);
ALTER TABLE accounts
  ADD CONSTRAINT accounts_merged_closed CHECK (merged_into IS NULL OR (status = 'closed' AND merged_into <> id));
