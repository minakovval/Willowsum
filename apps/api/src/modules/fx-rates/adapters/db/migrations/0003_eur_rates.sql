-- ECB reference rates (VAL-05@PoC v2 FR 3): ECB for the major currencies, NBU for the hryvnia. The ECB publishes
-- rates against the euro, so they are kept in their own table exactly as published: 1 EUR = `rate` `currency` on
-- `rate_date` (never inverted on the way in: an inverted rate is rounded). A table of its own, not a column of
-- `rates`, so the code of the previous release keeps working on the new schema (ARC-03 FR 4). Reference data of the
-- platform, not of a space: no household_id (schema-exemptions.json). NUMERIC(38,18), never floats.
CREATE TABLE eur_rates (
  rate_date date NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3,5}$' AND currency <> 'EUR'),
  rate numeric(38,18) NOT NULL CHECK (rate > 0),
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 32),
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY (rate_date, currency)
);
