// Створено: 2026-12-03
// PRC-02, дашборд «В»: чек-лист умов завершення PoC 2–6 зі статусами (рішення власника 2026-12-03,
// docs/decisions/log/2026-12-03-owner-versioning-and-waves.md). Умови — docs/plans/poc-wave-2.md, «Умова завершення PoC»;
// умова 1 (усі рядки PoC злито) — «Залишок» частини а). Pure functions: the coverage summary of
// `req-check --coverage-json` (its `features`), the PR records (their «Рядок плану») and the git tags are passed in.
// A condition that the repository cannot show is «вручну» with the source to check; nothing is guessed. README.md.
import { planKey } from "./dashboard.mjs";

export const EXIT_TAG = "release-poc";

/**
 * Conditions 2–6. `ids`: PoC slices whose test coverage is the evidence; `rows`: rows of poc-wave-2.md; `manual`: what only
 * a person can confirm (null — the coverage of `ids` is the condition itself).
 */
export const EXIT_CONDITIONS = [
  {
    n: 2,
    title: "Власник локально проходить наскрізні сценарії рядків 144–150",
    ids: ["FLW-01", "FLW-02", "BUD-11", "FLW-17", "FLW-10", "FLW-19", "FLW-35", "FLW-41", "FLW-34", "FLW-37", "FLW-38", "FLW-44", "JRN-05", "JRN-06"],
    rows: [144, 145, 146, 147, 148, 149, 150],
    manual: "проходження власником на `pnpm local:dev` (лише 127.0.0.1): його підтвердження в журналі рішень",
  },
  {
    n: 3,
    title: "Незалежні подорожі агента-оцінювача проходять на локальному стеку",
    ids: [],
    rows: [195],
    manual: "звіт прогону подорожей агента-оцінювача на локальному стеку (рядок 195 б)); вони не є пунктами вимог",
  },
  {
    n: 4,
    title: "Справжні виписки банків родини імпортовано, залишки збігаються",
    ids: ["IMP-10"],
    rows: [55],
    manual: "звірка власника: залишки рахунків після імпорту виписок monobank, Revolut, BBVA, Raiffeisen Україна; дашборд цих даних не читає",
  },
  {
    n: 5,
    title: "Немає відкритих follow-up про гроші чи втрату даних; перевірка цілісності журналу без порушень",
    ids: ["FIN-04"],
    rows: [184],
    manual: "відкриті issues на GitHub із follow-up про гроші або втрату даних; вивід щоденної перевірки цілісності журналу на даних власника (рядок 184 а))",
  },
  {
    n: 6,
    title: "Локальну базу можна зберегти і відновити",
    ids: [],
    rows: [173],
    manual: "пробне `pnpm local:backup` і `pnpm local:restore` на базі `pnpm local:dev` (рядок 173); тести команд — `tools/local-env/test/backup.test.mjs`, CI-job `local-env`. Пункти CICD-04@PoC описують середовища, а не копію бази: їхнє покриття не доказ",
  },
];

/**
 * Status of each condition: «виконано» / «у роботі» / «не розпочато» / «вручну».
 * - tag `release-poc` present → «виконано» (the tag is set only when the PoC exits);
 * - no slices, no coverage file or a slice absent from it → «вручну»;
 * - nothing covered and no PR of the rows → «не розпочато»;
 * - all covered and no manual part → «виконано»; otherwise «у роботі» (`manualLeft` when only the manual part is left).
 * `coverage`: req-check coverage JSON or null; `tags`: tag names or null (not read).
 * `confirmed`: the owner's confirmations, `[{ n, at: "YYYY-MM-DD", issue }]` (docs/plans/poc-exit-confirmed.json): a confirmed
 * condition is «виконано», source «підтвердив власник DD.MM (#N)»; the tag still wins.
 */
export function exitChecklist({ coverage, records, tags, confirmed = [] }) {
  const exitTag = tags ? tags.includes(EXIT_TAG) : null;
  const byId = new Map((coverage?.features ?? []).map((x) => [x.id, x]));
  const conditions = EXIT_CONDITIONS.map((c) => {
    const keys = new Set(c.rows.map((r) => `poc-wave-2.md №${r}`));
    const prs = [...new Set((records ?? []).filter((r) => r.kind === "pr" && keys.has(planKey(r.plan))).map((r) => r.pr))].sort((a, b) => a - b);
    const missing = coverage ? c.ids.filter((id) => !byId.has(id)) : [];
    const found = c.ids.filter((id) => byId.has(id)).map((id) => byId.get(id));
    const covered = coverage ? found.reduce((a, x) => a + x.items.covered, 0) : null;
    const total = coverage ? found.reduce((a, x) => a + x.items.total, 0) : null;
    let status;
    let basis;
    let manualLeft = false;
    const own = (confirmed ?? []).find((x) => x.n === c.n);
    if (exitTag) {
      status = "виконано";
      basis = `тег \`${EXIT_TAG}\``;
    } else if (own) {
      status = "виконано";
      basis = `підтвердив власник ${own.at.slice(8, 10)}.${own.at.slice(5, 7)} (#${own.issue})`;
    } else if (c.ids.length === 0 || !coverage || missing.length) {
      status = "вручну";
    } else if (covered === 0 && prs.length === 0) {
      status = "не розпочато";
    } else if (covered === total && total > 0 && !c.manual) {
      status = "виконано";
    } else {
      status = "у роботі";
      manualLeft = covered === total && total > 0;
    }
    return { n: c.n, title: c.title, ids: c.ids, rows: c.rows, manual: c.manual, status, basis: basis ?? null, covered, total, missing, prs, manualLeft };
  });
  return { conditions, exitTag, coverageSha: coverage?.sha ?? null, hasCoverage: Boolean(coverage) };
}

const rowsText = (rows) => (rows.length === 1 ? `рядка ${rows[0]}` : `рядків ${rows[0]}–${rows[rows.length - 1]}`);

/** The Markdown block of the checklist. */
export function renderExitChecklist(list) {
  const L = ["## Чек-лист умов завершення PoC 2–6", ""];
  L.push("Умови — `docs/plans/poc-wave-2.md`, «Умова завершення PoC»; умова 1 (усі рядки PoC злито) — у «Залишку» вище.", "");
  if (!list.hasCoverage) L.push("Немає даних: покриття (`--coverage`, файл `req-check --coverage-json`) не задано — статуси за тестами не обчислено.", "");
  L.push("| Умова | Статус | Звідки статус | Перевірити вручну |", "| --- | --- | --- | --- |");
  for (const c of list.conditions) {
    const ev = [];
    if (c.basis) ev.push(c.basis);
    if (c.ids.length && c.covered !== null) ev.push(`тести: ${c.covered} з ${c.total} пунктів (${c.ids.join(", ")})`);
    if (c.missing.length) ev.push(`немає в покритті: ${c.missing.join(", ")}`);
    if (!c.ids.length) ev.push("тестами не обчислюється");
    ev.push(c.prs.length ? `PR рядків плану: ${c.prs.map((p) => `#${p}`).join(", ")}` : `PR ${rowsText(c.rows)} у записах немає`);
    const manual = c.manual ? (c.manualLeft ? `лишилось лише це: ${c.manual}` : c.manual) : "—";
    L.push(`| ${c.n}. ${c.title} | ${c.status} | ${ev.join("; ")} | ${manual} |`);
  }
  L.push("");
  if (list.exitTag === null) L.push("Теги: тегів не прочитано (git недоступний) — тег виходу не перевірено.", "");
  else L.push(`Тег \`release-poc\`: ${list.exitTag ? "є — PoC завершено" : "немає"}.`, "");
  if (list.coverageSha) L.push(`Покриття — на коміті ${list.coverageSha}.`, "");
  L.push("«PR рядків плану» — лише PR із записом у JSONL; раніші PR тут не видно.", "");
  return L;
}
