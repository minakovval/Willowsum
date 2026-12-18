// Створено: 2026-12-17
// АН-1 і АН-15 (docs/plans/release-dev-analytics.md, рядок A1): один довідник «тека → напрям → група» для всіх
// інструментів (docs/process/directions.json), правила 2–7 розділу «Е» data-cards.md.
// Run: node --test tools/pr-rules
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  columnOf, DIRECTIONS, directionNames, directionOfPath, folderOf, groupOf, groupNames, mainDirection, sessionDirectionNames, unmappedFolders,
} from '../lib/directions.mjs';

const ROOT = new URL('../../../', import.meta.url);
const tracked = () => execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean);
const f = (path, lines) => ({ path, lines });

describe('АН-1: the directory «тека → напрям → група»', () => {
  it('has 17 PR directions in 5 groups and 5 directions only for sessions and lead steps', () => {
    assert.equal(directionNames().length, 17);
    assert.deepEqual(groupNames(), ['Продукт', 'Вимоги й плани', 'Процес розробки', 'Ведення проєкту', 'Експлуатація']);
    assert.equal(sessionDirectionNames().length, 5);
    for (const d of DIRECTIONS.directions) assert.ok(groupNames().includes(d.group), d.name);
  });
  it('rule 2: every folder belongs to one direction only (no folder listed twice, names unique)', () => {
    const all = [...DIRECTIONS.directions, ...DIRECTIONS.sessionDirections].flatMap((d) => d.dirs ?? []);
    assert.equal(new Set(all).size, all.length, 'a folder is listed twice');
    const names = [...directionNames(), ...sessionDirectionNames()];
    assert.equal(new Set(names).size, names.length);
  });
  it('every folder of main has exactly one direction (rule 7: a new folder without a direction fails)', () => {
    assert.deepEqual(unmappedFolders(tracked()), []);
    assert.deepEqual(unmappedFolders(['tools/brand-new/a.mjs', 'docs/plans/x.md', 'newtop/a.ts', 'README.md']), ['newtop', 'tools/brand-new']);
  });
  it('the direction of a file is the longest path match, an absolute path is read from the repository root', () => {
    assert.equal(directionOfPath('apps/api/src/a.ts').name, 'Сервер і дані');
    assert.equal(directionOfPath('apps/web/src/a.tsx').name, 'Інтерфейс (екрани продукту)');
    assert.equal(directionOfPath('packages/ui/src/b.tsx').name, 'Дизайн-система (спільні компоненти)', 'a UI component is not a screen (rule 9)');
    assert.equal(directionOfPath('/work/Willowsum/tools/pr-rules/lib/x.mjs').name, 'Перевірки процесу й CI');
    assert.equal(directionOfPath('AGENTS.md').name, 'Правила й навички агентів');
    assert.equal(directionOfPath('docs/plans/wave-1.md').name, 'Планування');
    assert.equal(directionOfPath('docs/unknown/a.md'), null);
    assert.equal(directionOfPath('docs/plansX/a.md'), null, 'a prefix of a name is not a folder match');
  });
  it('the three lead decisions for folders without a direction', () => {
    assert.equal(directionOfPath('docs/reviews/a.md').name, 'Огляди й ретроспективи');
    assert.equal(groupOf('Огляди й ретроспективи'), 'Ведення проєкту');
    assert.match(directionOfPath('docs/adr/0001.md').name, /^Журнал рішень/);
    assert.match(directionOfPath('docs/traceability/x.md').name, /^Вимоги/);
    assert.equal(directionOfPath('package.json').name, 'Перевірки процесу й CI');
    assert.equal(directionOfPath('pnpm-lock.yaml').name, 'Перевірки процесу й CI');
    assert.equal(directionOfPath('README.md').name, 'Перевірки процесу й CI');
  });
  it('a direction has a group and a dashboard column; the groups of the card', () => {
    assert.equal(groupOf('Сервер і дані'), 'Продукт');
    assert.equal(groupOf('Планування'), 'Вимоги й плани');
    assert.equal(columnOf('Інтерфейс (екрани продукту)'), 'dev');
    assert.equal(columnOf('Планування'), 'req');
    assert.equal(columnOf('Дашборд розробки'), 'proc');
    assert.equal(columnOf('Координація без PR'), 'lead');
    assert.equal(columnOf('Невідомий'), null);
  });
  it('folderOf: two segments under apps, packages, docs and tools, else the first segment', () => {
    assert.equal(folderOf('apps/api/src/a.ts'), 'apps/api');
    assert.equal(folderOf('infra/main.tf'), 'infra');
    assert.equal(folderOf('.github/workflows/ci.yml'), '.github');
    assert.equal(folderOf('README.md'), null);
    assert.equal(folderOf('docs/README.md'), null, 'a file directly in docs/ is companion text of the root');
  });
});

describe('АН-1: the main direction of a PR (rules 3, 4, 6)', () => {
  it('rule 4: the direction with the most lines, not counting tests and generated files', () => {
    const r = mainDirection([f('apps/api/src/a.ts', 100), f('apps/api/src/a.test.ts', 900), f('packages/api-contract/openapi.json', 800), f('apps/web/src/b.tsx', 40)]);
    assert.equal(r.direction, 'Сервер і дані');
    assert.equal(r.group, 'Продукт');
    assert.equal(r.by, 'files');
  });
  it('rule 3: companion files (requirements, decisions, adr, dependency files) decide only when nothing else is in the PR', () => {
    const mixed = mainDirection([f('docs/requirements/bud/BUD-03.md', 500), f('docs/decisions/log/x.md', 200), f('apps/web/src/a.tsx', 30), f('apps/web/package.json', 20)]);
    assert.equal(mixed.direction, 'Інтерфейс (екрани продукту)');
    assert.match(mainDirection([f('docs/requirements/bud/BUD-03.md', 50), f('docs/decisions/log/x.md', 20)]).direction, /^Вимоги/);
    assert.match(mainDirection([f('docs/adr/0001.md', 5), f('docs/decisions/log/x.md', 20)]).direction, /^Журнал рішень/);
    assert.equal(mainDirection([f('package.json', 3), f('pnpm-lock.yaml', 400), f('tsconfig.base.json', 2)]).direction, 'Перевірки процесу й CI');
    assert.equal(mainDirection([f('AGENTS.md', 200), f('tools/pr-rules/lib/x.mjs', 50)]).direction, 'Правила й навички агентів', 'AGENTS.md has its own direction: it is no companion file');
    assert.equal(mainDirection([f('README.md', 200), f('tools/pr-rules/lib/x.mjs', 10), f('apps/web/src/a.tsx', 90)]).direction, 'Інтерфейс (екрани продукту)', 'a root file without a direction stays companion');
  });
  it('rule 6: when no direction has 60 % of the lines, the author line decides', () => {
    const files = [f('apps/api/src/a.ts', 50), f('apps/web/src/b.tsx', 50)];
    assert.deepEqual(pick(mainDirection(files)), { direction: null, by: 'none' });
    assert.deepEqual(pick(mainDirection(files, { authorLine: 'Інтерфейс (екрани продукту)' })), { direction: 'Інтерфейс (екрани продукту)', by: 'author' });
    assert.equal(mainDirection(files, { authorLine: 'вигадка' }).by, 'none', 'an author line that is no direction is no decision');
    assert.equal(mainDirection([f('apps/api/src/a.ts', 60), f('apps/web/src/b.tsx', 40)]).by, 'files', '60 % is enough');
  });
  it('files without a direction and PRs with no counted lines have no main direction', () => {
    assert.equal(mainDirection([f('docs/unknown/a.md', 10)]).direction, null);
    assert.equal(mainDirection([]).direction, null);
    assert.equal(mainDirection([f('apps/api/src/a.test.ts', 10)]).direction, null);
  });
});

describe('АН-1: tools keep no own lists of categories', () => {
  const sources = (dir) => fs.readdirSync(new URL(dir, ROOT), { recursive: true })
    .filter((p) => /\.mjs$/.test(p) && !/(^|\/)test\//.test(p) && !/node_modules/.test(p))
    .map((p) => [`${dir}${p}`, fs.readFileSync(new URL(`${dir}${p}`, ROOT), 'utf8')]);
  for (const dir of ['tools/pr-rules/', 'tools/token-report/']) {
    it(`${dir} defines no STEP_CATEGORIES, categoryOf or pathCategory`, () => {
      for (const [file, text] of sources(dir)) assert.doesNotMatch(text, /\b(?:STEP_CATEGORIES|categoryOf|pathCategory)\b/, file);
    });
  }
  it('the lists of folder names exist in one place: docs/process/directions.json', () => {
    for (const dir of ['tools/pr-rules/', 'tools/token-report/']) {
      for (const [file, text] of sources(dir)) {
        if (file.endsWith('lib/directions.mjs')) continue;
        assert.doesNotMatch(text, /\ba === ["'](?:apps|packages|tools)["']|\bdocs\/(?:plans|decisions|reviews)["']/, file);
      }
    }
  });
});

const pick = ({ direction, by }) => ({ direction, by });
