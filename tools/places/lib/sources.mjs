// Створено: 2026-12-31
// The two sources, pinned by release, and the SQL that takes their raw rows into files partitioned by country. DuckDB
// only copies: names are never folded here, and no value of a row is part of a statement.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { COUNTRY } from './format.mjs';

export const OVERTURE_RELEASE = '2026-12-16.0';
export const FOURSQUARE_RELEASE = '2025-02-06';
const FOURSQUARE_FILES = 81;

/** Overture types whose coarse `basic_category` would put them under another product category: taken as they are. */
const FINE_TYPES = [
  ...['bakery', 'candy_store', 'chocolatier', 'tobacco_shop', 'jewelry_store', 'eyewear_store', 'drugstore'],
  ...['nursery_and_gardening_store', 'mobile_phone_store', 'car_rental_service', 'medical_supply_store'],
  ...['hearing_aid_store', 'party_supply_store', 'souvenir_store', 'cards_and_stationery_store'],
];
const OVERTURE_TYPE = `CASE WHEN taxonomy.primary IN (${FINE_TYPES.map((t) => `'${t}'`).join(', ')}) THEN taxonomy.primary ELSE basic_category END`;

/** Control characters become spaces (a tab or a line break would split a line); `shopKey` reads them as spaces too. */
const clean = (column) => `regexp_replace(coalesce(${column}, ''), '[\\x00-\\x1f\\x7f]+', ' ', 'g')`;

export const SOURCES = {
  overture: {
    name: 'Overture Maps Places',
    release: OVERTURE_RELEASE,
    licence: 'CDLA-Permissive-2.0',
    licenceUrl: 'https://cdla.dev/permissive-2-0/',
    attribution: 'Overture Maps Foundation, overturemaps.org',
    columns: { name: 'names.primary', type: OVERTURE_TYPE, lat: 'bbox.ymin', lon: 'bbox.xmin', cc: 'addresses[1].country' },
    where: 'names.primary IS NOT NULL AND confidence >= 0.5',
    from: `read_parquet('s3://overturemaps-us-west-2/release/${OVERTURE_RELEASE}/theme=places/type=place/*')`,
  },
  foursquare: {
    name: 'Foursquare OS Places',
    release: FOURSQUARE_RELEASE,
    licence: 'Apache-2.0',
    licenceUrl: 'https://www.apache.org/licenses/LICENSE-2.0',
    attribution: '© 2026 Foursquare Labs, Inc. All rights reserved.',
    columns: { name: 'name', type: 'fsq_category_labels[1]', lat: 'latitude', lon: 'longitude', cc: 'country' },
    where: 'name IS NOT NULL AND date_closed IS NULL',
    from: `read_parquet([${Array.from(
      { length: FOURSQUARE_FILES },
      (_, i) => `'https://data.source.coop/fused/fsq-os-places/${FOURSQUARE_RELEASE}/places/${i}.parquet'`,
    ).join(', ')}])`,
  },
};

const quoted = (value) => {
  if (/['\x00-\x1f]/.test(value)) throw new Error('a path with a quote or a control character');
  return `'${value}'`;
};

/** Reading is bound by the network, not the CPU: DuckDB fetches one part of the data per thread. */
export function extractSql(source, { rawDir, tempDir, memory = '5GB', threads = 16, countries }) {
  if (!/^[1-9]\d?GB$/.test(memory)) throw new Error('--memory is whole gigabytes, e.g. 5GB');
  if (!Number.isInteger(threads) || threads < 1) throw new Error('--threads is a positive number');
  if (countries?.some((cc) => !COUNTRY.test(cc))) throw new Error('--countries takes two-letter codes');
  const { columns, where, from } = SOURCES[source];
  const country = `upper(coalesce(${columns.cc}, ''))`;
  const only = countries ? `WHERE cc IN (${countries.map((cc) => `'${cc}'`).join(', ')})` : '';
  return `SET allow_persistent_secrets = false;
INSTALL httpfs;
LOAD httpfs;
SET s3_region = 'us-west-2';
SET memory_limit = '${memory}';
SET threads = ${threads};
SET temp_directory = ${quoted(tempDir)};
SET preserve_insertion_order = false;
SET http_timeout = 600;
SET http_retries = 8;
COPY (SELECT * FROM (
  SELECT ${clean(columns.name)} AS name, ${clean(columns.type)} AS type, ${columns.lat} AS lat, ${columns.lon} AS lon,
    CASE WHEN regexp_full_match(${country}, '[A-Z]{2}') THEN ${country} ELSE 'ZZ' END AS cc
  FROM ${from}
  WHERE ${where}) ${only}
) TO ${quoted(path.join(rawDir, source))}
(FORMAT csv, PARTITION_BY (cc), DELIMITER '\\t', QUOTE '', ESCAPE '', HEADER false, COMPRESSION gzip);
`;
}

/** What DuckDB needs of the environment: programs, its extension directory, temporary files, the network's way out. */
const DUCKDB_ENV = /^(PATH|HOME|TMPDIR|SystemRoot|(HTTPS?|NO)_PROXY|(https?|no)_proxy|SSL_CERT_(FILE|DIR)|CURL_CA_BUNDLE|NODE_EXTRA_CA_CERTS)$/;

/**
 * Runs the DuckDB CLI. The buckets are public: nothing of the machine goes with the requests — no keys of its
 * environment, no `~/.duckdbrc`, no secrets DuckDB had saved.
 */
export function extract(source, { duckdb = 'duckdb', ...options }) {
  fs.rmSync(path.join(options.rawDir, source), { recursive: true, force: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => DUCKDB_ENV.test(name)));
  execFileSync(duckdb, ['-init', '/dev/null', '-bail', ':memory:'], {
    input: extractSql(source, options),
    env,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
}
