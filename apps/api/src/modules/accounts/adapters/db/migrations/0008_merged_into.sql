-- «Об'єднати з іншим рахунком» (FIN-12@PoC FR 12, AC8, EC2; wave 2 row 207): the duplicate merged into the account kept
-- is closed on the merge day and points at that account, so it leaves the list — «Показати закриті» too — while its
-- row stays for the history of the audit log and of earlier reports. Expand: a nullable column without a default; the
-- previous code never names it, so its inserts get «not merged» and its reads and updates are unchanged. Its foreign
-- key and the check «a merged account is closed and not merged into itself» are a contract step (ARC-03 FR 4) for a
-- later release; until then the merge writes the column only together with the closing, in one transaction.
ALTER TABLE accounts ADD COLUMN merged_into uuid;
