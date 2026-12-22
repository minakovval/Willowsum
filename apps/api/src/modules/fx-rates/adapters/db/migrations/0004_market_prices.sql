-- Daily closing prices of the market price feed (INV-02@accounts FR 1, FR 3): instruments, crypto-assets and
-- metals. Reference data of the platform, the same for every space, so no household_id (schema-exemptions.json).
-- New tables only: the previous release's code runs on the new schema unchanged.

-- One unit of `symbol` cost `price` `currency` at the close of `price_date`, published by `source`. One price per
-- instrument and date: a later update of the same date replaces it.
CREATE TABLE market_prices (
  kind text NOT NULL CHECK (kind IN ('stock', 'etf', 'fund', 'crypto', 'metal')),
  symbol text NOT NULL CHECK (symbol ~ '^[A-Z0-9][A-Z0-9.:-]{0,31}$'),
  price_date date NOT NULL,
  price numeric(38,18) NOT NULL CHECK (price > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 32),
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY (kind, symbol, price_date)
);

-- Each successful update of the feed, apart from the currency rates' `updates`: their freshness stays their own.
CREATE TABLE market_updates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  feed text NOT NULL CHECK (length(feed) BETWEEN 1 AND 32),
  requested_date date NOT NULL,
  prices integer NOT NULL CHECK (prices > 0),
  completed_at timestamptz NOT NULL
);
CREATE INDEX market_updates_completed_at ON market_updates (completed_at);
