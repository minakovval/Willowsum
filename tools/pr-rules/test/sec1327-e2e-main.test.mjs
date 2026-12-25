// Security review of PR #1327 (CICD-02, pipeline): the e2e run on main executes repository and dependency code
// (pnpm install scripts, the build, the specs). That job keeps a read-only token; only the `alert` job, which runs
// no repository code, may write issues. Mutants this file kills: `issues: write` back on the e2e job, a workflow-level
// write grant, `github.token` in the e2e job, a checkout / node / pnpm step in `alert`, an alert on a non-main ref.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const wf = fs.readFileSync(`${ROOT}.github/workflows/e2e-main.yml`, 'utf8');
const job = (name) => new RegExp(`^ {2}${name}:\\n((?: {4,}.*\\n|\\s*\\n)*)`, 'm').exec(wf)?.[1] ?? '';
const perms = (block) => {
  const m = /^ {4}permissions:\s*(\{\})?\n((?: {6}.*\n)*)/m.exec(block);
  if (!m) return null;
  return Object.fromEntries(
    m[2].split('\n').filter(Boolean).map((l) => /^\s*([\w-]+):\s*(\w+)/.exec(l)).map((x) => [x[1], x[2]]),
  );
};

test('sec1327: the workflow default token is empty and the e2e job reads contents only, with no token in its steps', () => {
  assert.match(wf, /^permissions: \{\}$/m);
  const e2e = job('e2e');
  assert.ok(e2e.length > 0);
  assert.deepEqual(perms(e2e), { contents: 'read' });
  assert.doesNotMatch(e2e.replace(/#.*$/gm, ''), /secrets\.|github\.token|GITHUB_TOKEN|GH_TOKEN/);
  assert.match(e2e, /uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n {8}with:\n {10}persist-credentials: false/);
});

test('sec1327: `decide` reads actions and contents only and writes nothing', () => {
  const decide = job('decide');
  assert.ok(decide.length > 0);
  assert.deepEqual(perms(decide), { contents: 'read', actions: 'read' });
  assert.match(decide, /uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n {8}with:\n(?: {10}.*\n)*? {10}persist-credentials: false/);
});

test('sec1327: only `alert` writes issues, after e2e failed on main, and it runs no repository code', () => {
  const alert = job('alert').replace(/#.*$/gm, '');
  assert.deepEqual(perms(alert), { issues: 'write' });
  assert.match(alert, /^ {4}needs: \[decide, e2e\]\n/m);
  assert.match(alert, /^ {4}if: always\(\) && \(needs\.decide\.result == 'failure' \|\| needs\.decide\.result == 'cancelled' \|\| needs\.e2e\.result == 'failure' \|\| needs\.e2e\.result == 'cancelled'\) && github\.ref == 'refs\/heads\/main'\n/m);
  assert.doesNotMatch(alert, /uses:|setup-node|\bnode |pnpm|npm |checkout/);
  assert.equal([...wf.replace(/#.*$/gm, '').matchAll(/:\s*write\b/g)].length, 1, 'one write grant in the file');
  // Untrusted values never reach `run:` by interpolation: only env, and only run metadata.
  for (const m of wf.matchAll(/\$\{\{([^}]*)\}\}/g)) {
    assert.match(m[1], /^\s*(github\.(token|server_url|repository|run_id|sha)|needs\.decide\.outputs\.(needed|base)|runner\.os|steps\.[\w-]+\.outputs\.\w+|hashFiles\('pnpm-lock\.yaml'\))\s*$/, m[0]);
  }
  assert.doesNotMatch(wf, /pull_request|workflow_run/);
});
