-- BUD-01@PoC FR 4, AC10 (wave 2 row 20, import part): «остання ручна категорія мерчанта» reads the space's manually
-- categorized transactions, newest change first, when `transactions.created` is handled. A partial index on exactly
-- those rows keeps the read short (manual rows are a small part of the table). Expand only: an index, no new column.
CREATE INDEX transaction_categories_manual_recent
  ON transaction_categories (household_id, updated_at DESC)
  WHERE source = 'manual' AND category_id IS NOT NULL;
