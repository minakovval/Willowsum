// `pnpm evaluator` (index.mjs): the pure parts and the paths on which nothing starts. No database or browser needed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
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
} from '../lib/run.mjs';
import { isTestDbName } from '../../local-env/lib/db-test.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const fixtures = path.join(here, 'fixtures/scenarios');
const runner = path.join(repoRoot, 'tools/evaluator/index.mjs');
const root = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

function runRunner(env) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('WS_EVALUATOR_')));
  return spawnSync(process.execPath, [runner], { cwd: repoRoot, encoding: 'utf8', env: { ...clean, ...env }, timeout: 30_000 });
}

describe('pnpm evaluator', () => {
  it('is the root script that runs this tool', () => {
    assert.equal(root.scripts.evaluator, 'node tools/evaluator/index.mjs');
  });

  it('finds every *.spec.ts under the scenario folder, nested ones too, and nothing else', () => {
    assert.deepEqual(findScenarios(path.join(fixtures, 'evaluator')), ['first.spec.ts', 'nested/second.spec.ts']);
  });

  it('a missing scenario folder has no scenarios', () => {
    assert.deepEqual(findScenarios(path.join(fixtures, 'no-such-folder')), []);
  });

  it('no scenarios: says so, starts nothing and exits 2', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-evaluator-empty-'));
    fs.writeFileSync(path.join(empty, 'notes.ts'), 'export {};\n'); // a file that is not a scenario
    try {
      const r = runRunner({ WS_EVALUATOR_DIR: empty });
      assert.equal(r.status, EXIT_NOT_RUN);
      assert.match(r.stderr, /no scenarios — .* has no \*\.spec\.ts files, so nothing was started or run/);
      assert.doesNotMatch(r.stdout, /Starting the app/);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });

  it('a bad slot port: says which variable, starts nothing and exits 2', () => {
    const r = runRunner({ WS_EVALUATOR_DIR: path.join(fixtures, 'evaluator'), WS_EVALUATOR_WEB_PORT: '80' });
    assert.equal(r.status, EXIT_NOT_RUN);
    assert.match(r.stderr, /WS_EVALUATOR_WEB_PORT: a port 1024–65535, not «80»/);
    assert.doesNotMatch(r.stdout, /Starting the app/);
  });

  it('the web port is the slot port when given, otherwise none is fixed (a free one is picked)', () => {
    assert.equal(webPortFrom({ WS_EVALUATOR_WEB_PORT: '5174' }), 5174);
    assert.equal(webPortFrom({}), undefined);
    assert.equal(webPortFrom({ WS_EVALUATOR_WEB_PORT: '' }), undefined);
    assert.throws(() => webPortFrom({ WS_EVALUATOR_WEB_PORT: '5174x' }), /1024–65535/);
    assert.throws(() => webPortFrom({ WS_EVALUATOR_WEB_PORT: '70000' }), /1024–65535/);
  });

  it('starts pnpm local:dev on its own throwaway database, directory, key file and web port', () => {
    const name = evaluatorDatabaseName('0a1b2c3d');
    assert.equal(name, 'ws_t_evaluator_0a1b2c3d');
    assert.ok(isTestDbName(name), 'a pnpm db:test name, so `db:test drop` removes it');
    assert.ok(isTestDbName(evaluatorDatabaseName()));
    const env = localDevEnv({ PATH: '/bin' }, { database: name, stateDir: '/tmp/run/dev', webPort: 5174 });
    assert.deepEqual(env, {
      PATH: '/bin',
      WS_LOCAL_DEV_DATABASE: name,
      WS_LOCAL_DEV_STATE_DIR: '/tmp/run/dev',
      WS_LOCAL_DEV_WEB_PORT: '5174',
      WS_LOCAL_DEV_KMS_KEY_FILE: '/tmp/run/dev/kms/local-kms-key.json',
      // BUD-14: a run downloads no base of places.
      WS_PLACES_DOWNLOAD: 'off',
    });
  });

  it('a scenario gets no database admin URL or storage keys, only the run\'s own values', () => {
    const env = scenarioEnv(
      {
        PATH: '/bin',
        DATABASE_URL: 'postgres://admin@127.0.0.1/postgres',
        WS_TEST_PG_ADMIN_URL: 'postgres://admin@127.0.0.1/postgres',
        WS_LOCAL_S3_SECRET_KEY: 'x',
        WS_LOCAL_DEV_DATABASE: 'ws_t_other_0a1b2c3d',
        PGPASSWORD: 'x',
        PGHOST: '127.0.0.1',
        PGSERVICE: 'x',
        WS_LOCAL_PG_PASSWORD: 'x',
        WS_LOCAL_SMTP_PASSWORD: 'x',
        WS_LOCAL_MAIL_UI_PASSWORD: 'x',
      },
      { WS_EVALUATOR_BASE_URL: 'http://localhost:5176' },
    );
    assert.deepEqual(env, { PATH: '/bin', WS_EVALUATOR_BASE_URL: 'http://localhost:5176' });
  });

  it('a scenario gets none of the app\'s runtime secrets or GitHub tokens, and the run\'s own values win', () => {
    const env = scenarioEnv(
      {
        PATH: '/bin',
        CI: 'true',
        WS_E2E_CHROMIUM_PATH: '/opt/chromium',
        WS_DB_CONTEXT_PASSWORD: 'x',
        WS_DB_PROBE_PASSWORD: 'x',
        WS_DB_PASSWORD_LEDGER: 'x',
        WS_MIGRATION_DATABASE_URL: 'postgres://migrator@127.0.0.1/willowsum',
        WS_KMS_KEY_FILE: '/home/owner/.config/willowsum/kms.json',
        WS_S3_SECRET_ACCESS_KEY: 'x',
        WS_MAIL_API_KEY: 'x',
        WS_CAPTCHA_SECRET: 'x',
        WS_FILE_LINK_KEY: 'x',
        GH_TOKEN: 'x',
        GITHUB_TOKEN: 'x',
        WS_EVALUATOR_BASE_URL: 'http://elsewhere.example',
      },
      { WS_EVALUATOR_BASE_URL: 'http://localhost:5176' },
    );
    assert.deepEqual(env, {
      PATH: '/bin',
      CI: 'true',
      WS_E2E_CHROMIUM_PATH: '/opt/chromium',
      WS_EVALUATOR_BASE_URL: 'http://localhost:5176',
    });
  });

  it('a scenario gets only allow-listed caller variables: no other token, key or database URL passes', () => {
    const env = scenarioEnv(
      {
        PATH: '/bin',
        HOME: '/home/dev',
        LANG: 'uk_UA.UTF-8',
        TZ: 'Europe/Kyiv',
        WS_OTLP_AUTHORIZATION: 'x',
        WS_E2E_DATABASE_URL: 'postgres://app@127.0.0.1/ws_t_e2e',
        WS_TEST_S3_ACCESS_KEY: 'x',
        WS_TEST_S3_SECRET_KEY: 'x',
        WS_Q_PASSWORD: 'x',
        AWS_ACCESS_KEY_ID: 'x',
        AWS_SECRET_ACCESS_KEY: 'x',
        POSTGRES_PASSWORD: 'x',
        NPM_TOKEN: 'x',
        PLAYWRIGHT_SERVICE_ACCESS_TOKEN: 'x',
        HTTPS_PROXY: 'http://user:x@proxy.example:8080',
        WS_EVALUATOR_DIR: '/elsewhere',
      },
      { WS_EVALUATOR_BASE_URL: 'http://localhost:5176' },
    );
    assert.deepEqual(env, {
      PATH: '/bin',
      HOME: '/home/dev',
      LANG: 'uk_UA.UTF-8',
      TZ: 'Europe/Kyiv',
      WS_EVALUATOR_BASE_URL: 'http://localhost:5176',
    });
    assert.deepEqual(scenarioEnv({ CI: 'true', PATH: '/bin' }, { CI: '1' }), { CI: '1', PATH: '/bin' });
  });

  it('the allow-list matches whole names only: a name that starts or ends with an allowed one stays out', () => {
    const env = scenarioEnv(
      { PATH: '/bin', CI_JOB_TOKEN: 'x', TERM_SESSION_SECRET: 'x', WS_KMS_KEY_PATH: '/k', VAULT_HOME: '/v' },
      {},
    );
    assert.deepEqual(env, { PATH: '/bin' });
  });

  it('reads the app address from the pnpm local:dev prompt', () => {
    const prompt = '\nWillowsum is running: http://localhost:5174/#/signup  (open it in Chrome)\nLogs: …';
    assert.equal(runningOrigin(prompt), 'http://localhost:5174');
    assert.equal(runningOrigin('Applied 12 migrations.'), undefined);
  });

  it('reads the app address under any product name: the prompt carries the name of brand/brand.json', () => {
    const { name } = JSON.parse(fs.readFileSync(new URL('../../../brand/brand.json', import.meta.url), 'utf8'));
    for (const product of [name, 'Two Words'])
      assert.equal(runningOrigin(`\n${product} is running: http://localhost:5174/#/signup  (open it in Chrome)`), 'http://localhost:5174');
  });

  it('the no-scenarios message names the folder and who writes scenarios', () => {
    assert.match(noScenariosMessage('evaluator/'), /evaluator\/ has no \*\.spec\.ts files/);
    assert.match(noScenariosMessage('evaluator/'), /AGENTS\.md, «Evaluator»/);
  });
});
