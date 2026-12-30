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
  'apps/api/src/platform/adapters/kms/nfr01-key-file.test.ts':
    'derives the local test KMS key from its label, written out to pin the derivation',
  'apps/api/test/sec86-origin-cookies.test.ts':
    'a made-up mixed-case origin, to test host comparison',
};
