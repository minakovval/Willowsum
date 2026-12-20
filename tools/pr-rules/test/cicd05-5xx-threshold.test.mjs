// Release cloud C5e part 3 (CICD-05@cloud FR 4): the owner's decision on the 5xx threshold is in the requirement text,
// its view, the decision log and the ops guide; the scripts that run it are tested in tools/infra-check and apps/api
// (those tests never read docs/, tools/pr-rules/test/ci-paths.test.mjs). Synthetic values only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const fr4 = (text) => text.split('\n').find((l) => /smoke-тести перевіряють вхід/.test(l)) ?? '';

test('CICD-05@cloud FR 4: the requirement and its view state the threshold — 10 minutes, at least 5 % of the requests and at least 5 errors', () => {
  for (const file of ['docs/requirements/cicd/CICD-05.md', 'docs/requirements/cicd/CICD-05.cloud.md']) {
    const line = fr4(read(file));
    assert.match(line, /протягом 10 хв після перемикання/, file);
    assert.match(line, /щонайменше 5 % запитів і таких помилок щонайменше 5/, file);
    assert.match(line, /рішення власника 2026-12-20, «5 % і не менше 5 помилок»/, file);
    assert.match(line, /автоматично повертається на попередню версію/, file);
  }
});

test('CICD-05@cloud FR 4: the decision log records the owner decision as the card gave it, the technical decisions wait for the reviewer', () => {
  const log = read('docs/decisions/log/2026-12-20-c5e-5xx-threshold.md');
  assert.match(log, /^- Рішення власника \(2026-12-20\): на картці «Яку частку помилок сервера вважати приводом для автовідкату\?» власник\s+обрав «5 % і не менше 5 помилок»\./m);
  assert.match(log, /Технічне рішення \(2026-12-20; чекає незалежного рецензента\)/);
});

test('CICD-05@cloud FR 4: the ops guide names smoke.env, the watch and the optional alert hook', () => {
  const guide = read('docs/ops/server-base.md');
  assert.match(guide, /`WS_SMOKE_EMAIL=` і `WS_SMOKE_PASSWORD=`/);
  assert.match(guide, /\/opt\/willowsum\/watch/);
  assert.match(guide, /\/opt\/willowsum\/app\/alert/);
});
