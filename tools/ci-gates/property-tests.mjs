// CICD-02@PoC FR 6: property tests for money, the journal of entries and the owners' shares exist and run. Each area
// needs at least one test file in its place (AREAS) with a describe or it title that says «property tests», in a file a
// CI suite runs (unit: *.test.ts; integration on PostgreSQL: *.it.test.ts) and with nothing skipped or left to do.
// That those tests are green is the job of the suites themselves (unit tests in jobs web and api, integration in job api).
import fs from 'node:fs';
import path from 'node:path';

// Where each area's tests live: the module's own folder, or apps/api/test for a test that needs several modules
// (the accounts module may not import household, ARC-01), named after the area.
export const AREAS = [
  { area: 'money', match: /^packages\/domain-kernel\/src\// },
  { area: 'journal of entries', match: /^apps\/api\/(?:src\/modules\/ledger\/|test\/[^/]*(?:ledger|journal))/ },
  { area: 'ownership shares', match: /^apps\/api\/(?:src\/modules\/accounts\/|test\/[^/]*owner-shares)/ },
];
const WALK = ['packages/domain-kernel/src/', 'apps/api/src/modules/ledger/', 'apps/api/src/modules/accounts/', 'apps/api/test/'];

const TITLE = /\b(?:describe|it|test)\(\s*(["'`])((?:(?!\1).)*property tests?(?:(?!\1).)*)\1/i;
const DISABLED = /\b(?:describe|it|test)\.(?:skip|todo|only|fixme|skipIf|runIf)\b|^\s*x(?:it|describe|test)\(/m;
// Run by a suite: a unit or integration test file of the vitest configs (the S3 suite is a separate job step).
const RUN = /\.test\.ts$/;
const NOT_RUN = /\.s3\.test\.ts$|\/fixtures\//;

/** Files of one area: path relative to the repository root and text. Returns, per area, the files that qualify. */
export function propertyTestsByArea(files) {
  const found = Object.fromEntries(AREAS.map((a) => [a.area, []]));
  for (const { path: rel, text } of files) {
    const area = AREAS.find((a) => a.match.test(rel));
    if (!area || !RUN.test(rel) || NOT_RUN.test(rel)) continue;
    if (!TITLE.test(text) || DISABLED.test(text)) continue;
    found[area.area].push(rel);
  }
  return found;
}

/** Areas without a property test that runs; empty when the gate passes. */
export function missingAreas(files) {
  return Object.entries(propertyTestsByArea(files))
    .filter(([, list]) => list.length === 0)
    .map(([area]) => area);
}

/** The test files under the areas' folders of a checkout (fixtures excepted). */
export function repoFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'fixtures' || e.name.startsWith('.')) continue;
      const rel = `${dir}${e.name}`;
      if (e.isDirectory()) walk(`${rel}/`);
      else if (RUN.test(rel)) out.push({ path: rel, text: fs.readFileSync(path.join(root, rel), 'utf8') });
    }
  };
  for (const dir of WALK) walk(dir);
  return out;
}
