-- The third source of rates (VAL-05@accounts FR 6, FR 7): a blended average of central banks' rates for about 160
-- currencies against the euro, 1 EUR = `rate` `currency` on `rate_date`. Its own tables, so the official ones
-- (`rates`, `eur_rates`) and the code of the previous release are untouched (ARC-03 FR 4). Reference data of the
-- platform, not of a space: no household_id (schema-exemptions.json). NUMERIC(38,18), never floats. The primary key
-- starts with the currency: the nearest earlier date of one currency is an index lookup among about a million rows.
CREATE TABLE blended_rates (
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$' AND currency <> 'EUR'),
  rate_date date NOT NULL,
  rate numeric(38,18) NOT NULL CHECK (rate > 0),
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 32),
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY (currency, rate_date)
);

-- Each successful update of the third source, apart from the official rates' `updates`: their freshness is their own.
CREATE TABLE blended_updates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  requested_date date NOT NULL,
  currencies integer NOT NULL CHECK (currencies > 0),
  completed_at timestamptz NOT NULL
);
CREATE INDEX blended_updates_completed_at ON blended_updates (completed_at);
