-- BUD-21@PoC FR 30: when «оброблено X з N рядків» of a derivation last changed. A running derivation whose progress has
-- not changed for 5 minutes counts as failed; null — no change since `created_at`.
--
-- Expand only: a nullable column. The previous code never reads or writes it (its rows keep null).
ALTER TABLE history_derivations ADD COLUMN progress_at timestamptz;
