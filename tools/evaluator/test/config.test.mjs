// tools/evaluator/playwright.config.ts: picks up every *.spec.ts under the scenario folder (`evaluator/` by default)
// and nothing outside it. Lists the fixture scenarios with the real config (`playwright test --list`); no browser.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { findScenarios } from '../lib/run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const config = path.join(repoRoot, 'tools/evaluator/playwright.config.ts');
const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
const BASE = { WS_EVALUATOR_BASE_URL: 'http://127.0.0.1:1' }; // never contacted: --list runs nothing

function withoutEvaluatorEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('WS_EVALUATOR_')));
}

/** The spec files the real config lists, relative to the repository root. */
function listed(env) {
  const r = spawnSync(process.execPath, [cli, 'test', '--config', config, '--list', '--reporter=json'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...withoutEvaluatorEnv(), ...env },
    timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  const files = new Set();
  const walk = (suites, dir) => {
    for (const s of suites ?? []) {
      if (s.file) files.add(path.relative(repoRoot, path.join(dir, s.file)).split(path.sep).join('/'));
      walk(s.suites, dir);
    }
  };
  walk(report.suites, report.config.rootDir);
  return [...files].sort();
}

/** The config's resolved settings, loaded the way Playwright loads it. */
async function loadConfig(env) {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith('WS_EVALUATOR_')) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return (await import(`${config}?${Math.random()}`)).default;
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

describe('evaluator Playwright config', () => {
  it('runs evaluator/ at the repository root by default, every *.spec.ts in it', async () => {
    const c = await loadConfig(BASE);
    assert.equal(c.testDir, path.join(repoRoot, 'evaluator'));
    assert.equal(c.testMatch, '**/*.spec.ts');
  });

  it('lists the scenarios of the folder, nested ones too, and ignores helpers and specs in other folders', () => {
    const scenarios = 'tools/evaluator/test/fixtures/scenarios';
    const files = listed({ ...BASE, WS_EVALUATOR_DIR: path.join(repoRoot, scenarios, 'evaluator') });
    assert.deepEqual(files, [`${scenarios}/evaluator/first.spec.ts`, `${scenarios}/evaluator/nested/second.spec.ts`]);
    assert.ok(!files.some((f) => f.includes('/outside/')), 'a spec outside the scenario folder is not listed');
    assert.ok(!files.some((f) => f.startsWith('apps/')), 'apps/web/e2e specs are not listed');
  });

  it('lists exactly the files pnpm evaluator counts as scenarios (the no-scenarios check agrees with Playwright)', () => {
    const dir = path.join(repoRoot, 'tools/evaluator/test/fixtures/scenarios/evaluator');
    const files = listed({ ...BASE, WS_EVALUATOR_DIR: dir }).map((f) => path.relative(dir, path.join(repoRoot, f)));
    assert.deepEqual(files, findScenarios(dir));
  });

  it('refuses to run without the app address of pnpm evaluator', () => {
    const r = spawnSync(process.execPath, [cli, 'test', '--config', config, '--list'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: withoutEvaluatorEnv(),
      timeout: 60_000,
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /WS_EVALUATOR_BASE_URL is not set: run the scenarios with `pnpm evaluator`/);
  });
});
