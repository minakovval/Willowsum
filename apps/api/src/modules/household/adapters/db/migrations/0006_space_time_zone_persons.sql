-- ACC-08@PoC FR 1, FR 5 (AC1, AC6–AC9): the time zone of a space and its owner person.
--
-- The time zone is an attribute of the space, an IANA name (П-27). Existing spaces get Europe/Kyiv, so that their
-- behaviour does not change (poc-wave-2 row 176, owner decision 2026-11-16); spaces created later, whose browser gave
-- no valid name, get UTC (the default is switched right after the column is added; ACC-08 AC7). The shape check keeps «+02:00», an empty string and free text out whatever the code does; the
-- application checks the name against the IANA database.
ALTER TABLE households
  ADD COLUMN time_zone text NOT NULL DEFAULT 'Europe/Kyiv'
    CONSTRAINT households_time_zone_shape CHECK (
      time_zone = 'UTC' OR (length(time_zone) BETWEEN 3 AND 64 AND time_zone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)+$')
    );
ALTER TABLE households ALTER COLUMN time_zone SET DEFAULT 'UTC';

-- Persons: people and structures that own assets (00-general «Особа (Person)»). A user only has access to them; a
-- person may have no account (a child), so account_id is optional. The first space has one owner person with the
-- name of its Owner (ACC-08 AC1). Under the household policy like every customer-data table (the migration runner
-- enables and forces row-level security); deleted with its space.
CREATE TABLE persons (
  household_id uuid NOT NULL REFERENCES households (household_id) ON DELETE CASCADE,
  person_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  account_id uuid,
  is_owner boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, person_id)
);
-- At most one owner person per space.
CREATE UNIQUE INDEX persons_one_owner ON persons (household_id) WHERE is_owner;
