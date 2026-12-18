// Створено: 2026-12-18
// Мікрореліз dev-analytics, A5 (АН-6, АН-15): нові необов'язкові поля журналу без зміни схеми (лишається 2) і картки
// «про запас» з логів (Q-077: А7…А10, В8, В9, Г7). Один тест на критерій «готово». Журнали й логи — синтетичні.
// Run: node --test 'tools/token-report/test/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { directionOfPath } from "../../pr-rules/lib/directions.mjs";
import { EXTRA_FIELDS, activeMinutes, extraErrors, leadFacts, prDirection, prRunFields, round2Reason, rulesVersion, runFacts, sessionDirection } from "../extras.mjs";
import { recordsErrors } from "../journal.mjs";
import { leadDayRecord, parseRecords, prRecord } from "../records.mjs";
import { localSessionRecords } from "../owner.mjs";

const j = (o) => JSON.stringify(o);
const text = (...rows) => `${rows.map(j).join("\n")}\n`;
const OLD_PR = { schema: 2, kind: "pr", pr: 100, at: "2026-12-10T10:00:00.000Z", type: "код", work: "робота", tokens: [], days: [{ date: "2026-12-10" }] };
const NEW_PR = { schema: 2, kind: "pr", pr: 101, at: "2026-12-11T10:00:00.000Z", work: "накладні", tokens: [], days: [{ date: "2026-12-11" }], dir: "Інструменти обліку", dirLines: { "Інструменти обліку": 300, "Планування": 20 }, syncs: 2, dur: 340, round2: "ci", turns: 40, ctx: 150000, empty: 0, brief: 2400, rules: "0a1b2c3d", rulesRead: ["AGENTS.md", ".claude/references/process-limits.md"] };
const DAY = { schema: 2, kind: "lead-day", date: "2026-12-11", tokens: [], compactions: 1, restarts: 0, waitMin: 95 };
const SESSION = { schema: 2, kind: "owner-session", date: "2026-12-11", source: "local", session: "abc", tokens: [], dir: "Дашборд розробки", activeMin: 42 };

describe("АН-6: journal-check перевіряє нові поля", () => {
  it("записи з усіма новими полями проходять; схема лишається 2", () => {
    assert.deepEqual(recordsErrors(text(NEW_PR, DAY, SESSION)), []);
    assert.equal(NEW_PR.schema, 2);
  });

  it("помилка в кожному полі називає поле: невідомий напрям, відʼємне число, відкрита причина, чужий шлях правил", () => {
    const bad = { ...NEW_PR, dir: "Вигаданий", dirLines: { "Вигаданий": 5 }, syncs: -1, dur: 1.5, round2: "лінь", turns: "багато", rules: "XYZ", rulesRead: ["/home/user/secret.txt"] };
    const errs = recordsErrors(text(bad)).join("\n");
    for (const f of ["dir", "dirLines", "syncs", "dur", "round2", "turns", "rules", "rulesRead"]) assert.match(errs, new RegExp(`${f}: invalid value`), f);
    assert.match(recordsErrors(text({ ...DAY, waitMin: -3 })).join("\n"), /waitMin: invalid value/);
    assert.match(recordsErrors(text({ ...SESSION, dir: "Вигаданий" })).join("\n"), /dir: invalid value/);
  });

  it("поле чужого виду запису — помилка: `compactions` у PR, `syncs` у дні ведучого", () => {
    assert.match(recordsErrors(text({ ...NEW_PR, compactions: 1 })).join("\n"), /compactions: not a field of a pr record/);
    assert.match(recordsErrors(text({ ...DAY, syncs: 1, dir: "Планування" })).join("\n"), /syncs: not a field of a lead-day record/);
  });

  it("з --base перевіряються лише нові рядки: помилка нового рядка названа з номером", () => {
    const old = text(OLD_PR);
    const errs = recordsErrors(old + text({ ...NEW_PR, syncs: 500 }), "t.jsonl", { newFrom: 1 });
    assert.equal(errs.length, 1);
    assert.match(errs[0], /^t\.jsonl:2:.*syncs: invalid value/);
  });

  it("виправлення (correction) із записом дня з новими полями перевіряється так само", () => {
    const rec = { ...DAY, waitMin: "x" };
    const line = { schema: 2, kind: "correction", target: "lead-day 2026-12-11", rev: 1, reason: "retro-step-split", record: rec };
    assert.match(recordsErrors(text(line)).join("\n"), /record\.waitMin: invalid value/);
  });
});

describe("АН-6: старі записи читаються", () => {
  it("запис без нових полів (і зі старим `type`) парситься й проходить перевірку", () => {
    assert.deepEqual(recordsErrors(text(OLD_PR)), []);
    assert.equal(parseRecords(text(OLD_PR, DAY))[0].type, "код");
    assert.deepEqual(extraErrors(OLD_PR), []);
  });

  it("лічильники старого токен-репорту не ламаються: leadDayRecord без нових полів не має їх зовсім", () => {
    const r = leadDayRecord("2026-12-10", []);
    assert.equal(r.compactions, undefined);
    assert.deepEqual(extraErrors(r), []);
  });
});

describe("АН-6: що пишеться в запис", () => {
  const files = [{ filename: "tools/token-report/extras.mjs", additions: 200, deletions: 10 }, { filename: "docs/plans/wave-13.md", additions: 20, deletions: 0 }, { filename: "tools/token-report/test/a.test.mjs", additions: 500, deletions: 0 }];
  const body = "Рядок плану: wave-13.md №7\nВид роботи: накладні\n";
  const make = (extra) => prRecord({ pr: "#9", type: "процес", rounds: 1, ci: 3, at: Date.parse("2026-12-18T10:00:00Z"), events: [], calls: [], meta: { body, files }, extra }).record;

  it("`type` більше не пишеться; `dir` і `dirLines` — за файлами PR без тестів", () => {
    const r = make();
    assert.equal(Object.hasOwn(r, "type"), false);
    assert.equal(r.dir, "Інструменти обліку");
    assert.deepEqual(r.dirLines, { "Інструменти обліку": 210, Планування: 20 });
    assert.deepEqual(extraErrors(r), []);
  });

  it("лічильник синхронізацій, тривалість і причина другого кола входять у запис; неприпустиме значення відкидається", () => {
    const r = make({ syncs: 2, dur: 340, round2: "security" });
    assert.deepEqual([r.syncs, r.dur, r.round2], [2, 340, "security"]);
    const bad = make({ syncs: -1, round2: "будь-що" });
    assert.equal(bad.syncs, undefined);
    assert.equal(bad.round2, undefined);
  });

  it("без файлів (meta немає) напряму в записі немає, запис не ламається", () => {
    const r = prRecord({ pr: "#9", type: "код", rounds: 1, ci: 3, at: NaN, events: [], calls: [] }).record;
    assert.equal(r.dir, undefined);
  });

  it("причина другого кола з тексту автора — закритий перелік", () => {
    assert.equal(round2Reason("security findings"), "security");
    assert.equal(round2Reason("конфлікт з main"), "conflict");
    assert.equal(round2Reason("CI червоний"), "ci");
    assert.equal(round2Reason("зауваження рецензента"), "review");
    assert.equal(round2Reason("щось своє"), undefined);
  });

  it("prDirection: лише тести — напряму немає", () => {
    assert.deepEqual(prDirection([{ filename: "tools/x/test/a.test.mjs", additions: 5, deletions: 0 }]), {});
  });
});

describe("АН-15: напрям «Дашборд розробки»", () => {
  it("довідник: `tools/progress-dashboard/**` → «Дашборд розробки»", () => {
    assert.equal(directionOfPath("tools/progress-dashboard/levels.mjs").name, "Дашборд розробки");
    assert.equal(prDirection([{ filename: "tools/progress-dashboard/levels.mjs", additions: 9, deletions: 1 }]).dir, "Дашборд розробки");
  });

  it("`dir` сесії: сесія переробки дашборда — напрям дашборда, не ведучого", () => {
    assert.deepEqual(sessionDirection({ "Дашборд розробки": 70, "Координація без PR": 30 }), { dir: "Дашборд розробки" });
    assert.deepEqual(sessionDirection({ "Координація без PR": 60, "Дашборд розробки": 40 }), { dir: "Координація без PR" });
    assert.deepEqual(sessionDirection({ Вимоги: 100 }), {}, "стара категорія напряму не має");
  });

  it("запис сесії власника, що правила файли дашборда, має `dir`; журнал його приймає", () => {
    const edit = (n) => j({ type: "assistant", timestamp: `2026-12-11T10:0${n}:00Z`, message: { id: `m${n}`, model: "claude-opus-4", usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: "tool_use", id: `t${n}`, name: "Edit", input: { file_path: "/x/Willowsum/tools/progress-dashboard/levels.mjs" } }] } });
    const first = j({ type: "user", timestamp: "2026-12-11T10:00:00Z", message: { role: "user", content: "doc" } });
    const recs = localSessionRecords(["s.jsonl"], "abc", { date: "2026-12-11", prices: { version: "t", models: { opus: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 } } }, defects: new Set(), readFile: () => [first, edit(1), edit(2)].join("\n") });
    assert.equal(recs[0].dir, "Дашборд розробки");
    assert.equal(recs[0].activeMin, 3);
    assert.deepEqual(recordsErrors(text(recs[0])), []);
  });
});

describe("картки «про запас» з логів (Q-077)", () => {
  const u = (i, c = 0, o = 1) => ({ input_tokens: i, cache_creation_input_tokens: 0, cache_read_input_tokens: c, output_tokens: o });
  const asst = (id, at, content, usage = u(10, 90)) => ({ type: "assistant", timestamp: at, message: { id, usage, content } });
  const LOG = text(
    { type: "user", timestamp: "2026-12-11T10:00:00Z", message: { role: "user", content: "Роль: автор\nPR: #5" } },
    asst("a", "2026-12-11T10:00:05Z", [{ type: "tool_use", name: "Read", input: { file_path: "/repo/Willowsum/AGENTS.md" } }]),
    { type: "user", timestamp: "2026-12-11T10:00:06Z", message: { content: [{ type: "tool_result", content: "x" }] } },
    asst("b", "2026-12-11T10:00:09Z", [{ type: "tool_use", name: "Read", input: { file_path: "/repo/Willowsum/.claude/references/process-limits.md" } }, { type: "tool_use", name: "Read", input: { file_path: "/repo/Willowsum/apps/web/secret.ts" } }], u(10, 490)),
    asst("c", "2026-12-11T10:00:20Z", [{ type: "text", text: "Готово" }], u(10, 190)),
  );

  it("А7 ходи й контекст запуску; А9 розмір брифу; А10 прочитані файли правил — лише шляхи правил", () => {
    const f = runFacts(LOG);
    assert.equal(f.turns, 3);
    assert.equal(f.ctx, 500);
    assert.equal(f.brief, "Роль: автор\nPR: #5".length);
    assert.deepEqual(f.rulesRead, [".claude/references/process-limits.md", "AGENTS.md"]);
    assert.equal(JSON.stringify(f).includes("secret"), false, "a non-rule path never leaves the log");
  });

  it("А8 запуск без результату: останній хід без тексту — порожній", () => {
    assert.equal(runFacts(LOG).empty, false);
    assert.equal(runFacts(text(asst("a", "2026-12-11T10:00:05Z", [{ type: "tool_use", name: "Bash", input: {} }]))).empty, true);
    assert.equal(runFacts("").empty, true);
  });

  it("PR: суми ходів і брифів, найбільший контекст, число порожніх запусків, обʼєднання файлів правил", () => {
    const a = runFacts(LOG);
    const b = runFacts(text(asst("z", "2026-12-11T11:00:00Z", [{ type: "tool_use", name: "Bash", input: {} }], u(1, 9))));
    const p = prRunFields([a, b]);
    assert.deepEqual([p.turns, p.ctx, p.empty], [4, 500, 1]);
    assert.deepEqual(p.rulesRead, a.rulesRead);
    assert.deepEqual(prRunFields([]), {});
  });

  it("А9 версія правил: 8 hex від тексту; інший текст — інша версія", () => {
    assert.match(rulesVersion("a"), /^[0-9a-f]{8}$/);
    assert.notEqual(rulesVersion("a"), rulesVersion("b"));
    assert.equal(rulesVersion("a"), rulesVersion("a"));
  });

  it("В8 стискання й перезапуски, В9 очікування ведучого — за вікно часу", () => {
    const lead = text(
      { type: "user", timestamp: "2026-12-11T08:00:00Z", sessionId: "s1", message: { content: "go" } },
      asst("a", "2026-12-11T08:00:10Z", [{ type: "text", text: "ok" }]),
      { type: "user", timestamp: "2026-12-11T08:30:10Z", sessionId: "s1", message: { content: "далі" } },
      { type: "user", isCompactSummary: true, timestamp: "2026-12-11T09:00:00Z", sessionId: "s1", message: { content: "summary" } },
      { type: "user", timestamp: "2026-12-11T09:05:00Z", sessionId: "s2", message: { content: "знову" } },
      { type: "user", timestamp: "2026-12-12T09:05:00Z", sessionId: "s3", message: { content: "інший день" } },
    );
    assert.deepEqual(leadFacts(lead, { since: "2026-12-11T00:00:00Z", until: "2026-12-12T00:00:00Z" }), { compactions: 1, restarts: 1, waitMin: 30 });
  });

  it("lead-day: команда пише ці поля у запис дня ведучого", async () => {
    const { main } = await import("../lib.mjs");
    const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/an6-`);
    const m = (id, at) => j({ type: "assistant", timestamp: at, message: { id, model: "claude-opus-4", usage: u(10, 90), content: [{ type: "text", text: "ok" }] } });
    fs.writeFileSync(`${dir}/lead.jsonl`, [m("l1", "2026-12-11T08:00:00Z"), j({ type: "user", isCompactSummary: true, timestamp: "2026-12-11T08:05:00Z", message: { content: "s" } }), j({ type: "user", timestamp: "2026-12-11T08:10:00Z", message: { content: "ще" } }), m("l2", "2026-12-11T08:10:05Z")].join("\n"));
    const out = [];
    const code = main(["lead-day", `${dir}/lead.jsonl`, "--date", "2026-12-11", "--dry-run"], { stdout: (s) => out.push(s), stderr: () => {} });
    assert.equal(code, 0);
    const rec = JSON.parse(out.join(""));
    assert.equal(rec.compactions, 1);
    assert.equal(rec.waitMin, 10);
    assert.deepEqual(recordsErrors(text(rec)), []);
  });

  it("Г7 час власника: хвилини дня, у яких сесія мала записи", () => {
    const t = (at) => j({ type: "user", timestamp: at, message: { content: "x" } });
    assert.equal(activeMinutes([t("2026-12-11T10:00:05Z"), `${t("2026-12-11T10:00:50Z")}\n${t("2026-12-11T10:07:00Z")}\n${t("2026-12-12T10:07:00Z")}`], "2026-12-11"), 2);
  });
});

describe("АН-6: README описує кожне поле", () => {
  it("кожне нове поле названо в розділі «Нові поля записів»", () => {
    const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const at = readme.indexOf("## Нові поля записів");
    assert.ok(at >= 0, "section exists");
    const section = readme.slice(at, readme.indexOf("\n## ", at + 5) < 0 ? undefined : readme.indexOf("\n## ", at + 5));
    for (const [name, f] of Object.entries(EXTRA_FIELDS)) assert.ok(section.includes(`\`${f.key ?? name}\``), `README: ${f.key ?? name}`);
    assert.ok(section.includes("`type`"), "README says `type` is no longer written");
  });
});
