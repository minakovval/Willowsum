-- Saved views of the lists (DAT-01@PoC v2 FR 7) and the user's own columns of each list (FR 9); wave 5 row 8.
-- Both belong to one user in one space: `account_id` is the identity module's account (by its opaque id, no foreign
-- key across schemas). Another user of the space never reads or changes them (the code filters by the caller's
-- account); row-level security on household_id is added by the migration runner (ARC-03 FR 2), so another space's
-- rows are never visible at all.
CREATE TABLE views (
  household_id uuid NOT NULL,
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  -- The list (DAT-01 FR 1): transactions, accounts, assets, liabilities, documents, contacts, policies.
  list_key text NOT NULL CHECK (list_key ~ '^[a-z][a-z-]{0,31}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  -- The name as compared for «a view with this name already exists» (case-insensitive; set by the module).
  name_key text NOT NULL CHECK (char_length(name_key) BETWEEN 1 AND 240),
  -- Filters, sorting, columns with widths and the display mode, as the list's client sent them (checked by the module).
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object' AND octet_length(state::text) <= 65536),
  is_default boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, id)
);
CREATE UNIQUE INDEX views_name ON views (household_id, account_id, list_key, name_key);
-- «Зробити типовим» (FR 7): at most one default view per user and list.
CREATE UNIQUE INDEX views_default ON views (household_id, account_id, list_key) WHERE is_default;

-- The user's columns of a list and their widths (FR 9): one row per user and list, written when the user changes them.
CREATE TABLE list_columns (
  household_id uuid NOT NULL,
  -- The entity of the row's audit entries.
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  list_key text NOT NULL CHECK (list_key ~ '^[a-z][a-z-]{0,31}$'),
  columns jsonb NOT NULL CHECK (jsonb_typeof(columns) = 'array' AND octet_length(columns::text) <= 16384),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, account_id, list_key),
  UNIQUE (household_id, id)
);
