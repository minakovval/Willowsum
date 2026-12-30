// What may still carry the working name. Each entry says why.

/** Technical identifiers: they stay when the product is renamed. */
export const ALLOWED_TEXT = [
  { pattern: /@willowsum\//g, reason: 'workspace package names' },
  { pattern: /willowsum-space/gi, reason: 'the HTTP header Willowsum-Space, part of the API contract' },
  { pattern: /\/(?:opt|var\/lib|var\/log|etc)\/willowsum\b/g, reason: 'paths on the server' },
  { pattern: /^willowsum$|(?<=:\d+\/)willowsum\b/g, reason: 'the database name and the telemetry namespace, lower case' },
  // Lower case only: a written name has its capital letter.
  { pattern: /(?<![A-Za-z])willowsum(?:[-_.:/][a-z0-9_.-]*)+/g, reason: 'storage keys, database, event and file names' },
];

/** Whole files that have to write it, by path, each with the reason. */
export const EXCEPTIONS = {
  'apps/api/src/platform/adapters/kms/local.ts':
    'the key label of the local test KMS; changing it changes the derived key',
  'apps/api/test/sec86-origin-cookies.test.ts':
    'a made-up mixed-case origin, to test host comparison',
  'apps/web/src/server-headers.test.ts':
    'temporary: reads the site block of infra/Caddyfile, which PR B moves to the brand source',
};

/** TEMPORARY: apps/api files whose texts (letters, alerts, API description) the next PR moves to the brand source. */
export const PENDING_API = [
  'apps/api/scripts/lib/backup-alert.test.ts',
  'apps/api/scripts/lib/backup-alert.ts',
  'apps/api/scripts/lib/drill-alert.test.ts',
  'apps/api/scripts/lib/drill-alert.ts',
  'apps/api/scripts/lib/log-alert.ts',
  'apps/api/scripts/lib/log-scan.test.ts',
  'apps/api/scripts/lib/ops-alert.test.ts',
  'apps/api/scripts/lib/ops-alert.ts',
  'apps/api/scripts/local-dev.ts',
  'apps/api/src/modules/fx-rates/domain/rates.test.ts',
  'apps/api/src/modules/fx-rates/domain/rates.ts',
  'apps/api/src/modules/identity/acc04-new-device.it.test.ts',
  'apps/api/src/modules/identity/acc05-profile.it.test.ts',
  'apps/api/src/modules/identity/domain/device.test.ts',
  'apps/api/src/modules/identity/domain/mail.ts',
  'apps/api/src/modules/identity/domain/rules.test.ts',
  'apps/api/src/modules/identity/domain/step-up.test.ts',
  'apps/api/src/modules/identity/identity.it.test.ts',
  'apps/api/src/modules/identity/password-reset.it.test.ts',
  'apps/api/src/modules/identity/sign-up-allowlist.it.test.ts',
  'apps/api/src/modules/ledger/application/integrity-alert.test.ts',
  'apps/api/src/modules/ledger/application/integrity-alert.ts',
  'apps/api/src/modules/transactions/adapters/http/routes.ts',
  'apps/api/src/modules/transfer-matching/adapters/http/routes.ts',
  'apps/api/src/platform/adapters/erasure-log/live.test.ts',
  'apps/api/src/platform/adapters/kms/key-file.ts',
  'apps/api/src/platform/adapters/kms/nfr01-key-file.test.ts',
  'apps/api/src/platform/adapters/kms/sec726-key-file.test.ts',
  'apps/api/src/platform/adapters/mail/evaluator-sink.test.ts',
  'apps/api/src/platform/adapters/mail/mail.test.ts',
  'apps/api/src/platform/config/config-acc01-allowlist.test.ts',
  'apps/api/src/platform/config/config-acc01.test.ts',
  'apps/api/src/platform/config/config-evaluator-sink.test.ts',
  'apps/api/src/platform/config/config-nfr14.test.ts',
  'apps/api/src/platform/config/config-val05.test.ts',
  'apps/api/src/platform/config/config-vault.test.ts',
  'apps/api/src/platform/config/config.test.ts',
  'apps/api/src/platform/http/openapi.ts',
  'apps/api/test/local-dev.it.test.ts',
  'apps/api/test/nfr15-ec1-signed-link.it.test.ts',
  'apps/api/test/process.it.test.ts',
];
