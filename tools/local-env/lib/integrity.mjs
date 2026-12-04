// `pnpm local:integrity` (FIN-04@PoC FR 9; wave-4 row 17): the ledger integrity checks on the `pnpm local:dev`
// database, read-only, counts only. The checks themselves are the app's (apps/api/scripts/ledger-integrity.ts).
import path from 'node:path';
import { DEV_DATABASE } from './backup.mjs';
import { databaseUrl } from './db-test.mjs';

/** The exit codes of the command (the same as the script's): clean, violations found, could not run. */
export const INTEGRITY_EXIT = Object.freeze({ clean: 0, findings: 1, notRun: 2 });

export const INTEGRITY_USAGE = 'usage: pnpm local:integrity   (no arguments; prints only the number of violations per kind)';

/** No arguments: the command always checks ws_dev and never takes a URL or a database name on the command line. */
export function parseIntegrityArgs(args) {
  return args.length === 0 ? {} : { error: `${INTEGRITY_USAGE}\nunexpected argument(s): ${args.length}` };
}

/** The script and its environment: the superuser URL of ws_dev; the URL is passed in the environment, never in argv. */
export function integrityCommand(repoRoot, adminUrl, env = process.env) {
  return {
    cmd: process.execPath,
    args: [path.join(repoRoot, 'apps/api/scripts/ledger-integrity.ts')],
    cwd: path.join(repoRoot, 'apps/api'),
    env: { ...env, DATABASE_URL: databaseUrl(adminUrl, DEV_DATABASE) },
  };
}
