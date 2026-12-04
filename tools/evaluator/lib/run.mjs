// Pure parts of `pnpm evaluator` (index.mjs): which scenarios exist, which web port, the app's address, the
// throwaway database name and the messages. Unit-tested in test/run.test.mjs; index.mjs starts the processes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** A scenario is any `*.spec.ts` under the scenario folder (the Playwright config's testMatch is the same). */
export const SPEC_SUFFIX = '.spec.ts';

/** Exit codes: 0 every scenario passed, 1 a scenario failed (Playwright's own code), 2 nothing ran. */
export const EXIT_NOT_RUN = 2;

/** Relative paths (with `/`) of every `*.spec.ts` under `dir`, sorted; a missing folder has none. */
export function findScenarios(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(SPEC_SUFFIX))
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .filter((rel) => !rel.split('/').includes('node_modules'))
    .sort();
}

export function noScenariosMessage(shownDir) {
  return (
    `pnpm evaluator: no scenarios — ${shownDir} has no *${SPEC_SUFFIX} files, so nothing was started or run.\n` +
    'Scenarios are written only by the evaluator agent (AGENTS.md, «Evaluator»).'
  );
}

/**
 * The web port of this run: `WS_EVALUATOR_WEB_PORT` (an agent's slot port, .claude/references/own-ports.md), or
 * undefined when unset — then index.mjs takes a free port from the system. Never a fixed default.
 */
export function webPortFrom(env) {
  const raw = env.WS_EVALUATOR_WEB_PORT;
  if (raw === undefined || raw === '') return undefined;
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1024 || port > 65535) {
    throw new Error(`WS_EVALUATOR_WEB_PORT: a port 1024–65535, not «${raw}»`);
  }
  return port;
}

/** The app's address from the `pnpm local:dev` prompt («Willowsum is running: <origin>/#/signup»), or undefined. */
export function runningOrigin(output) {
  return /Willowsum is running: (https?:\/\/[^\s/]+)\/#\/signup/.exec(output)?.[1];
}

/** The run's own throwaway database: a `pnpm db:test` name (`ws_t_…`), so `db:test drop` may remove it. */
export function evaluatorDatabaseName(random = crypto.randomBytes(4).toString('hex')) {
  return `ws_t_evaluator_${random}`;
}

/** The environment of `pnpm local:dev` for this run: its own database, state directory, key file and web port. */
export function localDevEnv(env, { database, stateDir, webPort }) {
  return {
    ...env,
    WS_LOCAL_DEV_DATABASE: database,
    WS_LOCAL_DEV_STATE_DIR: stateDir,
    WS_LOCAL_DEV_WEB_PORT: String(webPort),
    // NFR-01@PoC FR 3: the run's own installation key file, never the person's one in ~/.config.
    WS_LOCAL_DEV_KMS_KEY_FILE: path.join(stateDir, 'kms', 'local-kms-key.json'),
  };
}

/**
 * Variables a scenario never gets: the cluster's superuser URL (the cluster also holds ws_dev), libpq's PG* variables
 * (PGPASSWORD, PGHOST, PGSERVICE…) and every WS_LOCAL_* value (S3 keys, the local PostgreSQL, SMTP and mail UI passwords).
 * Also the app's own runtime values (WS_DB_*, WS_MIGRATION_DATABASE_URL, WS_KMS_*, WS_S3_*, WS_MAIL_*, WS_CAPTCHA_*,
 * WS_FILE_LINK_KEY) and GitHub tokens, should the caller's shell hold them.
 * Scenarios reach the app only through WS_EVALUATOR_BASE_URL.
 */
export const SCENARIO_ENV_DENY =
  /^(DATABASE_URL|WS_TEST_PG_ADMIN_URL|WS_MIGRATION_DATABASE_URL|PG[A-Z]*|WS_LOCAL_.*|WS_DB_.*|WS_KMS_.*|WS_S3_.*|WS_MAIL_.*|WS_CAPTCHA_.*|WS_FILE_LINK_KEY|GH_TOKEN|GITHUB_TOKEN)$/;

/** The environment of `playwright test`: the caller's one without SCENARIO_ENV_DENY, plus the run's own values. */
export function scenarioEnv(env, own) {
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => !SCENARIO_ENV_DENY.test(k))), ...own };
}
