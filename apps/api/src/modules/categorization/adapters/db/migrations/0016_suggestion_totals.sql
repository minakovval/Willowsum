-- BUD-21@main-flows FR 7 (G7 part 2): the total amount of the transactions a suggestion's rule matches, one entry per
-- currency: [{"currency":"UAH","amount":"1234.50"}] (decimal strings, never a number). The rule's count is `matched`.
--
-- Expand only: a column with a default. The previous code neither reads nor writes it (its INSERT leaves the default,
-- a suggestion written before this migration shows no total).
ALTER TABLE history_suggestions ADD COLUMN totals jsonb NOT NULL DEFAULT '[]'::jsonb;
