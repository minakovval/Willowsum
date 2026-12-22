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

/**
 * The environment of `pnpm local:dev` for this run: its own database, state directory, key file and web port, and
 * the run's mail sink (lib/confirm-links.mjs) when given; a caller's WS_EVALUATOR_MAIL_SINK never passes through.
 */
export function localDevEnv(env, { database, stateDir, webPort, mailSink }) {
  const { WS_EVALUATOR_MAIL_SINK: _callerSink, WS_CLAMD_ADDRESS: _callerClamd, ...rest } = env;
  return {
    ...rest,
    ...(mailSink ? { WS_EVALUATOR_MAIL_SINK: mailSink } : {}),
    // The run's files are synthetic: the test virus checker, asked for by name (IMP-19@import FR 6).
    WS_FILE_SCANNER: 'test',
    WS_LOCAL_DEV_DATABASE: database,
    WS_LOCAL_DEV_STATE_DIR: stateDir,
    WS_LOCAL_DEV_WEB_PORT: String(webPort),
    // NFR-01@PoC FR 3: the run's own installation key file, never the person's one in ~/.config.
    WS_LOCAL_DEV_KMS_KEY_FILE: path.join(stateDir, 'kms', 'local-kms-key.json'),
  };
}

/**
 * The only caller variables a scenario gets: the process basics (PATH, HOME, user, shell, temp dir, locale, time
 * zone, terminal and colour), CI, the display, and where the browser lives (PLAYWRIGHT_BROWSERS_PATH,
 * WS_E2E_CHROMIUM_PATH). Everything else stays out: database URLs, PG*, WS_LOCAL_*, the app's runtime secrets,
 * cloud and GitHub tokens, proxy URLs with credentials. Scenarios reach the app only through WS_EVALUATOR_BASE_URL.
 */
export const SCENARIO_ENV_ALLOW =
  /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TMP|TEMP|LANG|LANGUAGE|LC_[A-Z]+|TZ|TERM|COLORTERM|NO_COLOR|FORCE_COLOR|CI|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|PLAYWRIGHT_BROWSERS_PATH|WS_E2E_CHROMIUM_PATH)$/;

/** The environment of `playwright test`: the caller's SCENARIO_ENV_ALLOW variables, then the run's own values. */
export function scenarioEnv(env, own) {
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => SCENARIO_ENV_ALLOW.test(k))), ...own };
}
