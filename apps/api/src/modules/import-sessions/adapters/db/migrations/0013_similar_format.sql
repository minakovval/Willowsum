-- «Формат змінився» (IMP-07@PoC FR 8, AC4): a file whose format matched no template but is similar (header similarity
-- from 0.5) to one of the space's keeps that template's id and the similarity (0–1), so the step shows
-- «Формат змінився — перегляньте»; the template is never applied to it automatically. Expand only: nullable columns,
-- the previous code never reads or writes them.
ALTER TABLE file_parses
  ADD COLUMN similar_recipe_id uuid,
  ADD COLUMN similar_score numeric(38, 18) CHECK (similar_score BETWEEN 0 AND 1);
