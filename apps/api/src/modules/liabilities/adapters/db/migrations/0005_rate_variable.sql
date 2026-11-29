-- «Ставка змінна» of a loan (BUD-19@PoC FR 9, EC3; FIN-01@PoC FR 3; owner decision 2026-11-29): a separate field of the
-- liability, off by default; the rate itself stays in `annual_rate`. Expand only (ARC-03 FR 4): a column with a default,
-- so the previous code writes rows without it (false) and reads rows it does not know. No CHECK ties it to the kind: the
-- previous code's kind change would not reset it; the domain (`checkTerms`, `termsAsKind`) keeps a card's value false.
-- The dated history keeps the field with the other terms.
ALTER TABLE liabilities ADD COLUMN rate_variable boolean NOT NULL DEFAULT false;
ALTER TABLE liability_terms ADD COLUMN rate_variable boolean NOT NULL DEFAULT false;
