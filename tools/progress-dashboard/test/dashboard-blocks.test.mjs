// PRC-02 (owner, 2026-12-04, docs/decisions/log/2026-12-04-dashboard-publish.md): CI stages dashboard.json and pushes it to
// gh-pages. D7 (Q-085): the page that rendered it (the old index.html, published as legacy.html) is removed; the file stays
// as the input of state.mjs. Synthetic fixtures only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const WF = fs.readFileSync(path.join(ROOT, '.github/workflows/progress-dashboard.yml'), 'utf8').replace(/(^|\s)#.*$/gm, '$1');

describe('PRC-02 (owner, 2026-12-04): CI publishes dashboard.json', () => {
  const build = /^ {2}build:\n((?: {4,}.*\n|\s*\n)*)/m.exec(WF)[1];
  const publish = /^ {2}publish:\n((?: {4,}.*\n|\s*\n)*)/m.exec(WF)[1];
  it('build writes it with token-report dashboard --format json from the repository inputs, into the artifact folder', () => {
    assert.match(build, /node tools\/token-report\/index\.mjs dashboard --format json --jsonl docs\/metrics\/token-report\.jsonl /);
    for (const arg of ['--plans docs/plans', '--plan latest', '--history "$RUNNER_TEMP/site/history.json"', '--events tools/progress-dashboard/events.json',
      '--limits docs/metrics/limit-snapshots.jsonl', '--forecasts docs/metrics/forecast-journal.jsonl', '--coverage "$RUNNER_TEMP/site/coverage.json"',
      '--register docs/plans/owner-questions-later.md', '--releases docs/plans/releases.md', '--github > "$RUNNER_TEMP/site/dashboard.json"']) {
      assert.ok(build.includes(arg), arg);
    }
    // The plan is the newest wave (#1060): the dashboard's own `--plan latest` (poc-wave-N.md and wave-N.md), not a
    // shell pick that sees only one name form.
    assert.doesNotMatch(build, /ls docs\/plans|sort -V|plan="/);
    assert.equal([...build.matchAll(/--plan\b/g)].length, 1);
    // The artifact uploads the whole folder, so the file is in it.
    assert.match(build, /path: \$\{\{ runner\.temp \}\}\/site\/\n/);
    // Full history and tags for the register dates and `release-poc`.
    assert.match(build, /fetch-depth: 0\n/);
  });
  it('publish checks, copies and adds it next to the page', () => {
    assert.match(publish, /test -s "\$RUNNER_TEMP\/site\/dashboard\.json"\n/);
    assert.match(publish, /cp [^\n]*"\$RUNNER_TEMP\/site\/dashboard\.json" [^\n]*pages\/\n/);
    assert.match(publish, /git add [^\n]*\bdashboard\.json\b/);
  });
});
