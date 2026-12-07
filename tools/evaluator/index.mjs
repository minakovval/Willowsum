#!/usr/bin/env node
// `pnpm evaluator [playwright test options…]` (wave-4 rows 5–6; AGENTS.md «Evaluator»): runs the evaluator's scenarios
// (`evaluator/**/*.spec.ts`) with Playwright against the whole app started the way `pnpm local:dev` starts it.
//
//   1. No scenario → a message and exit 2 before anything starts.
//   2. Synthetic bank statements of the fictional family (tools/synthetic/family.ts) into the run's directory;
//      scenarios find them in WS_EVALUATOR_SYNTHETIC_DIR.
//   3. `node tools/local-env/index.mjs dev` (= `pnpm local:dev`: the services, the API, worker, scheduler and web dev
//      server, synthetic providers only) on the run's own throwaway database (`ws_t_evaluator_…`, never ws_dev),
//      state directory, installation key file and web port (WS_EVALUATOR_WEB_PORT, the slot's port; unset: a free one).
//   3a. The run's mail sink (WS_EVALUATOR_MAIL_SINK, mode 0600) for the synthetic mail adapter, and a loopback endpoint
//      with a per-run token that gives scenarios one persona's newest confirmation link (lib/confirm-links.mjs; #1140).
//      Scenarios get WS_EVALUATOR_CONFIRM_URL and WS_EVALUATOR_CONFIRM_TOKEN, never a database URL.
//   4. `playwright test --config tools/evaluator/playwright.config.ts` with WS_EVALUATOR_BASE_URL; extra options pass
//      through (`pnpm evaluator --grep вхід`).
//   5. Stops the app, drops the database, removes the run's directory. Results stay in infra/local/.state/evaluator/.
//
// Exit codes: 0 every scenario passed, 1 a scenario failed, 2 nothing ran (no scenarios, a bad port, the app did not
// start). WS_EVALUATOR_DIR replaces the scenario folder for this tool's own tests only.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXIT_NOT_RUN,
  evaluatorDatabaseName,
  findScenarios,
  localDevEnv,
  noScenariosMessage,
  runningOrigin,
  scenarioEnv,
  webPortFrom,
} from './lib/run.mjs';
import { confirmLinkScenarioEnv, createMailSink, startConfirmLinkServer } from './lib/confirm-links.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const LOCAL_ENV = path.join(REPO_ROOT, 'tools/local-env/index.mjs');
const CONFIG = path.join(REPO_ROOT, 'tools/evaluator/playwright.config.ts');
const RESULTS_DIR = path.join(REPO_ROOT, 'infra/local/.state/evaluator');
const START_TIMEOUT_MS = 300_000;
const STOP_TIMEOUT_MS = 60_000;
const shown = (p) => (p.startsWith(REPO_ROOT + path.sep) ? path.relative(REPO_ROOT, p) : p);

function notRun(message) {
  console.error(message);
  process.exit(EXIT_NOT_RUN);
}

const scenariosDir = path.resolve(process.env.WS_EVALUATOR_DIR || path.join(REPO_ROOT, 'evaluator'));
if (findScenarios(scenariosDir).length === 0) notRun(noScenariosMessage(`${shown(scenariosDir)}/`));

let webPort;
try {
  webPort = webPortFrom(process.env) ?? (await freePort());
} catch (error) {
  notRun(`pnpm evaluator: ${error.message}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// Ctrl+C reaches every child (one process group): Playwright and the app stop themselves, this script cleans up.
process.on('SIGINT', () => {});
// `kill <pid>` or a closed window (SIGHUP): stop Playwright and the app, then the `finally` below drops the database.
let stopping = false;
let playwright;
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
for (const signal of ['SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    console.error(`pnpm evaluator: ${signal}, stopping the run…`);
    playwright?.kill('SIGTERM');
    void app?.stop();
  });
}
const stopped = () => {
  if (stopping) throw new Error('stopped by a signal');
};

const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-evaluator-'));
const database = evaluatorDatabaseName();
fs.rmSync(RESULTS_DIR, { recursive: true, force: true });
fs.mkdirSync(RESULTS_DIR, { recursive: true, mode: 0o700 });
const logFile = path.join(RESULTS_DIR, 'local-dev.log');

let status = EXIT_NOT_RUN;
let app;
let confirmLinks;
try {
  const syntheticDir = path.join(runDir, 'synthetic');
  const family = spawnSync(process.execPath, [path.join(REPO_ROOT, 'tools/synthetic/family.ts'), '--out', syntheticDir], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  stopped();
  if (family.status !== 0) throw new Error(`the synthetic statements were not generated:\n${family.stderr}`);

  console.log(`Starting the app (pnpm local:dev) on port ${webPort}, database ${database}…`);
  const mailSink = createMailSink(path.join(runDir, 'mail-sink.jsonl'));
  app = startApp(localDevEnv(process.env, { database, stateDir: path.join(runDir, 'dev'), webPort, mailSink }));
  const origin = await app.running;
  stopped();
  console.log(`The app is running at ${origin}. Running ${shown(scenariosDir)}/**/*.spec.ts…`);

  confirmLinks = await startConfirmLinkServer({ sinkFile: mailSink });
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  // Async, not spawnSync: a blocked event loop would never run the SIGTERM/SIGHUP handler above.
  playwright = spawn(process.execPath, [cli, 'test', '--config', CONFIG, ...process.argv.slice(2)], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: scenarioEnv(process.env, {
      WS_EVALUATOR_DIR: scenariosDir,
      WS_EVALUATOR_BASE_URL: origin,
      WS_EVALUATOR_SYNTHETIC_DIR: syntheticDir,
      WS_EVALUATOR_OUTPUT_DIR: path.join(RESULTS_DIR, 'test-results'),
      ...confirmLinkScenarioEnv(confirmLinks),
    }),
  });
  const [code] = await once(playwright, 'exit');
  status = code ?? 1;
} catch (error) {
  console.error(`pnpm evaluator: ${error.message}`);
} finally {
  await confirmLinks?.close();
  if (app) await app.stop();
  const drop = spawnSync(process.execPath, [LOCAL_ENV, 'db-test', 'drop', database], { cwd: REPO_ROOT, encoding: 'utf8' });
  // DROP DATABASE IF EXISTS: also when the app stopped before it created the database.
  if (drop.status === 0) console.log(`Database ${database} dropped.`);
  else console.error(`Could not drop ${database} (pnpm db:test drop ${database}): ${drop.stderr}`);
  fs.rmSync(runDir, { recursive: true, force: true });
  console.log(`Results: ${shown(RESULTS_DIR)}/ (local-dev.log, test-results/)`);
}
process.exit(status);

/** `pnpm local:dev` with its prompt kept open (its stdin closing stops it); resolves `running` with the app's origin. */
function startApp(env) {
  const log = fs.openSync(logFile, 'w', 0o600);
  const child = spawn(process.execPath, [LOCAL_ENV, 'dev'], { cwd: REPO_ROOT, stdio: ['pipe', 'pipe', 'pipe'], env });
  let output = '';
  let exited = false;
  const exit = new Promise((resolve) => child.once('exit', (code) => ((exited = true), resolve(code))));
  const onData = (chunk) => {
    output += chunk.toString();
    fs.writeSync(log, chunk);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  const running = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the app was not running within ${START_TIMEOUT_MS / 1000} s; see ${shown(logFile)}`)), START_TIMEOUT_MS);
    child.stdout.on('data', () => {
      const origin = runningOrigin(output);
      if (origin) (clearTimeout(timer), resolve(origin));
    });
    exit.then((code) => {
      clearTimeout(timer);
      reject(new Error(`pnpm local:dev exited (${code}) before the app was running:\n${output.trim().split('\n').slice(-20).join('\n')}`));
    });
  });
  running.catch(() => {});
  let stopping;
  return {
    running,
    // Once only: the signal handler and the `finally` both call it.
    stop: () =>
      (stopping ??= (async () => {
        if (!exited) {
          child.stdin.end(); // the prompt closes: local:dev stops every process it started
          const timer = setTimeout(() => child.kill('SIGTERM'), STOP_TIMEOUT_MS);
          await exit;
          clearTimeout(timer);
        }
        fs.closeSync(log);
      })()),
  };
}
