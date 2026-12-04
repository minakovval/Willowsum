-- «Приховати» and «Враховувати в net worth» (FIN-12@PoC v2 FR 4 «Показ», FR 10, FR 11; FIN-01@PoC v2 FR 22; wave 5
-- row 12): two display flags only the user sets. A hidden account leaves its group and «Гроші разом» but stays in net
-- worth unless `in_net_worth` is off. Expand: two new columns with constant defaults (PostgreSQL 11+ adds them without
-- rewriting the table); the previous code never names them, so its inserts get «shown, in net worth» — what every
-- account was before — and its reads and updates are unchanged. The rows stay under the table's household policy.
ALTER TABLE accounts ADD COLUMN hidden boolean NOT NULL DEFAULT false;
ALTER TABLE accounts ADD COLUMN in_net_worth boolean NOT NULL DEFAULT true;
