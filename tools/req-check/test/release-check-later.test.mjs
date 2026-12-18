// Створено: 2026-12-18
// ПРЛ-13, ПРЛ-14 (docs/plans/release-dev-rules.md): `--release` checks 23 (a dependency on a later release) and 26
// (steps of a UC and stages of a JRN carry requirement IDs). Synthetic requirements only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../index.mjs';

const GENERAL = ['# Загальне', '', '## 0.6 Глосарій', '', '| Термін | Визначення | Не вживати |', '| --- | --- | --- |', '| Простір | Набір даних | |', ''].join('\n');
const PLAN = (keys) => ['# Релізи', '', '| № | Ключ | Реліз |', '| --- | --- | --- |', ...keys.map((k, i) => `| ${i + 1} | ${k} | ${k} |`), ''].join('\n');
const KEYS = ['poc', 'main-flows', 'accounts', 'family'];

const view = (id, key, { deps = '—', scenarios = 'UC-BUD-56' } = {}) =>
  [`# ${id}@${key} · Назва`, `> Згенеровано з [${id}.md](${id}.md) командою \`node tools/req-check/index.mjs --views\`. Не редагувати: змінюйте джерело.`, '', `**Реліз:** ${key}`, '', "**Зв'язки**", `- Залежить від: ${deps}`, `- Сценарії: ${scenarios}`, '- Спільні правила: П-10', '', '**Функціональні вимоги**', '1. Система зберігає запис.', '', '**Критерії приймання**', '1. **Given** a **When** b **Then** запис збережено. (FR 1)', '', '**Граничні випадки**', '- Порожньо. (FR 1)', ''].join('\n');

const uc = (id, { steps = ['Олена натискає «+».', 'Система зберігає витрату.'], reqs = '- **Вимоги:** BUD-11 п. 2, 3.' } = {}) =>
  [`## ${id} · Назва`, '- **Актор:** Owner.', '- **Основний сценарій (клас «Чутливі»):**', ...steps.map((s, i) => `  ${i + 1}. ${s}`), '- **Альтернативні сценарії й винятки:**', '  - 1а. Нічого.', ...(reqs ? [reqs] : []), '- **Екрани:** S-025.', ''].join('\n');

function run(files, key, keys = KEYS) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prl-later-'));
  try {
    const all = { 'docs/plans/releases.md': PLAN(keys), [`docs/plans/release-${key}.md`]: `# Реліз ${key}\n`, 'docs/requirements/00-general.md': GENERAL, ...files };
    for (const [rel, text] of Object.entries(all)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
    const out = [];
    const code = main(['--root', root, '--release', key], (l) => out.push(l));
    return { code, out: out.join('\n') };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const R = 'docs/requirements/';
const U = 'docs/ux/use-cases/';
/** The requirement BUD-11 with a slice of release `key` (plus the slice to depend on). */
const req = (id, key) => ({ [`${R}bud/${id}.${key}.md`]: view(id, key), [`${R}bud/${id}.md`]: `# ${id}\n` });

test('ПРЛ-13 AC1: a dependency on an earlier release is no error', () => {
  const { code, out } = run({ ...req('BUD-11', 'main-flows'), [`${R}bud/BUD-11.main-flows.md`]: view('BUD-11', 'main-flows', { deps: 'BUD-01@main-flows, FIN-12@poc', scenarios: '—' }) }, 'main-flows');
  assert.doesNotMatch(out, /критерій 23/);
  assert.equal(code, 0);
});

test('ПРЛ-13 AC2: a dependency on a later release is an error «критерій 23»', () => {
  const { code, out } = run({ ...req('ACC-01', 'accounts'), [`${R}acc/ACC-01.accounts.md`]: view('ACC-01', 'accounts', { deps: 'FIN-01@accounts, NOT-01@family', scenarios: '—' }) }, 'accounts');
  assert.equal(code, 1);
  assert.match(out, /ACC-01\.accounts\.md:7 критерій 23: NOT-01@family — пізніший реліз/);
  assert.doesNotMatch(out, /FIN-01@accounts —/);
});

test('ПРЛ-13: the error points at the source line, and an unknown release is an error', () => {
  const src = ['# ACC-01', '', '- [лише accounts] Залежить від: FIN-01@accounts, NOT-01@family, FIN-02@gone', ''].join('\n');
  const { out } = run({ [`${R}acc/ACC-01.md`]: src, [`${R}acc/ACC-01.accounts.md`]: view('ACC-01', 'accounts', { deps: 'FIN-01@accounts, NOT-01@family, FIN-02@gone', scenarios: '—' }) }, 'accounts');
  assert.match(out, /ACC-01\.md:3 критерій 23: NOT-01@family — пізніший реліз/);
  assert.match(out, /критерій 23: FIN-02@gone — реліз «gone» не в плані релізів/);
});

const files = (ucText, extra = {}) => ({ ...req('BUD-11', 'main-flows'), [`${R}bud/BUD-11.main-flows.md`]: view('BUD-11', 'main-flows', { scenarios: 'UC-BUD-56' }), [`${U}UC-BUD.md`]: `# Сценарії\n\n${ucText}`, ...extra });

test('ПРЛ-14 AC1: a UC whose requirement BUD-11 is of this release is no error', () => {
  const { code, out } = run(files(uc('UC-BUD-56')), 'main-flows');
  assert.doesNotMatch(out, /критерій 26/);
  assert.equal(code, 0);
});

test('ПРЛ-14 AC2: a UC step without a requirement ID is an error «крок N без вимоги»', () => {
  const { code, out } = run(files(uc('UC-BUD-56', { reqs: '' })), 'main-flows');
  assert.equal(code, 1);
  assert.match(out, /UC-BUD\.md:6 критерій 26: крок 1 без вимоги \(UC-BUD-56\)/);
  assert.match(out, /UC-BUD\.md:7 критерій 26: крок 2 без вимоги/);
});

test('ПРЛ-14: an ID in the step itself covers it; an ID of a later release does not', () => {
  const own = run(files(uc('UC-BUD-56', { reqs: '', steps: ['Олена додає витрату (BUD-11 п. 2).', 'Система зберігає (BUD-11).'] })), 'main-flows');
  assert.doesNotMatch(own.out, /критерій 26/);
  const later = run(files(uc('UC-BUD-56', { reqs: '- **Вимоги:** NOT-01 п. 1.' }), req('NOT-01', 'family')), 'main-flows');
  assert.match(later.out, /критерій 26: крок 1 NOT-01 — лише пізніший реліз \(UC-BUD-56\)/);
});

test('ПРЛ-14: a UC missing in the catalogue or without steps is an error', () => {
  assert.match(run(files(uc('UC-BUD-99')), 'main-flows').out, /UC-BUD\.md:1 критерій 26: UC-BUD-56: сценарій не знайдено в каталозі/);
  assert.match(run(files(uc('UC-BUD-56', { steps: [] })), 'main-flows').out, /критерій 26: UC-BUD-56: у «Основний сценарій» немає кроків/);
});

const jrn = (rows, deps = '- Залежить від: BUD-11@main-flows') => ['# JRN-05', '', deps, '', '| Етап | Мета | Продукт |', '| --- | --- | --- |', ...rows, ''].join('\n');

test('ПРЛ-14: a JRN stage is covered by its own ID or the «Залежить від» of the JRN', () => {
  const base = { ...req('BUD-11', 'main-flows'), [`${R}bud/BUD-11.main-flows.md`]: view('BUD-11', 'main-flows', { scenarios: 'JRN-05' }) };
  const ok = run({ ...base, [`${R}jrn/JRN-05.md`]: jrn(['| 1. Тригер | Мета | Сайт |', '| 2. Бюджет | Мета | BUD-11 п. 1 |']) }, 'main-flows');
  assert.doesNotMatch(ok.out, /критерій 26/);
  const bad = run({ ...base, [`${R}jrn/JRN-05.md`]: jrn(['| 1. Тригер | Мета | Сайт |'], '- Залежить від: —') }, 'main-flows');
  assert.match(bad.out, /JRN-05\.md:7 критерій 26: етап 1 без вимоги \(JRN-05\)/);
  assert.match(run({ ...base, [`${R}jrn/JRN-06.md`]: jrn(['| 1. Тригер | Мета | BUD-11 |']) }, 'main-flows').out, /критерій 26: JRN-05: шлях не знайдено/);
});
