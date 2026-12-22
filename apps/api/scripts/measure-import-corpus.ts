/**
 * Measures the import engine on the world statement corpus (IMP-06@import, IMP-10@import): how many files are read with
 * no question, how many are right after questions, and where the engine is wrong without saying so («тиха помилка»).
 * A report, not a gate: it changes nothing in the engine and never fails on a result.
 *
 *   node apps/api/scripts/measure-import-corpus.ts                      → apps/api/import-corpus/REPORT.md + results.json
 *   node apps/api/scripts/measure-import-corpus.ts --truth <dir>/truth.json --files <dir> --out <dir> [--today YYYY-MM-DD]
 *                                                                       → another set with a truth.json
 *                                                                         ({ "<file>": { rows: [[date, amount, currency, status?]],
 *                                                                            accounts?: n } })
 *
 * The app's context is what an import has before any answer: the account's currency (and whether it holds several) and
 * today's date. No locale, country or template is given, so the engine's own recognition is what is measured.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Decimal } from "@willowsum/domain-kernel";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { prettyJson } from "./lib/corpus/json.ts";

interface TruthRow {
  readonly date: string;
  readonly amount: string;
  readonly currency: string;
  /** The description as written; absent in a truth.json of another set (the text is then not compared). */
  readonly description?: string;
  /** The bank's state of the row when it is not a done operation: pending («processing») or declined («failed»). */
  readonly status?: "processing" | "failed";
}

interface Truth {
  readonly file: string;
  readonly region: string;
  readonly country: string;
  readonly format: string;
  readonly encoding: string;
  readonly accountCurrency: string;
  readonly multiCurrency: boolean;
  readonly heldOut?: boolean;
  /** Accounts the file really holds (several cards in one export); 1 when absent. */
  readonly accounts?: number;
  readonly nuances: readonly string[];
  readonly rows: readonly TruthRow[];
}

type Outcome =
  "clean" | "asked-right" | "flagged-wrong" | "asked-wrong" | "silent-money" | "silent-text" | "refused";
const OUTCOME_TEXT: Record<Outcome, string> = {
  clean: "без питань, правильно",
  "asked-right": "з питаннями, правильно",
  "flagged-wrong": "помилка, кожен хибний рядок позначено",
  "asked-wrong": "помилка, файл питає до імпорту",
  "silent-money": "тиха помилка в грошах чи фактах",
  "silent-text": "тиха помилка лише в тексті",
  refused: "не прочитано (0 рядків або збій)",
};
const SILENT: readonly Outcome[] = ["silent-money", "silent-text"];

type WrongKind =
  "date" | "amount" | "sign" | "currency" | "status" | "text" | "account" | "missing" | "extra";

interface Result {
  readonly file: string;
  readonly region: string;
  readonly country: string;
  readonly format: string;
  readonly encoding: string;
  readonly nuances: readonly string[];
  readonly heldOut: boolean;
  readonly outcome: Outcome;
  readonly expectedRows: number;
  readonly readRows: number;
  /** Rows counted per kind of error (a row count, not money). */
  readonly wrong: Readonly<Record<WrongKind, number>>;
  /** Wrong, missing or extra rows with no flag of their own about the wrong field (missing rows never have one). */
  readonly silentRows: number;
  readonly questions: readonly string[];
  readonly balance: "verified" | "mismatch" | "not-checked";
  readonly error?: string;
}

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
};
const here = dirname(fileURLToPath(import.meta.url));
const corpus = join(here, "..", "import-corpus");
const truthFile = option("--truth");
const filesDir = option("--files") ?? join(corpus, "files");
const outDir = option("--out") ?? corpus;
const today = option("--today") ?? "2025-12-31";

/** The row's state as the truth names it: none for a done operation («» in a truth.json row too), else one of two. */
function statusOf(value: string | undefined, file: string): Pick<TruthRow, "status"> {
  if (value === undefined || value === "") return {};
  if (value === "processing" || value === "failed") return { status: value };
  throw new Error(`truth: unknown row status «${value}» in ${file}`);
}

function truths(): Truth[] {
  if (!truthFile) {
    return readdirSync(filesDir)
      .filter((f) => f.endsWith(".expected.json"))
      .sort()
      .map((f) => {
        const truth = JSON.parse(readFileSync(join(filesDir, f), "utf8")) as Truth;
        for (const r of truth.rows) statusOf(r.status, truth.file);
        return truth;
      });
  }
  const raw = JSON.parse(readFileSync(truthFile, "utf8")) as Record<
    string,
    { rows?: readonly (readonly string[])[]; accounts?: number }
  >;
  return Object.entries(raw)
    .filter(([, t]) => Array.isArray(t.rows))
    .map(([file, t]) => {
      // The other set's keys are file names: none may lead outside --files.
      const inside = relative(filesDir, resolve(filesDir, file));
      if (isAbsolute(file) || inside === ".." || inside.startsWith(`..${sep}`))
        throw new Error(`truth.json names a file outside --files: ${file}`);
      const rows = t.rows!.map(([date, amount, currency, status]) => {
        return { date: date!, amount: amount!, currency: currency!, ...statusOf(status, file) };
      });
      const currencies = [...new Set(rows.map((r) => r.currency))];
      const country = /^\d+-([a-z]{2})-/.exec(file)?.[1]?.toUpperCase() ?? "—";
      return {
        file,
        region: "—",
        country,
        format: file.split(".").pop() ?? "",
        encoding: "—",
        accountCurrency: currencies[0] ?? "EUR",
        multiCurrency: currencies.length > 1,
        ...(Number.isInteger(t.accounts) && t.accounts! > 1 ? { accounts: t.accounts } : {}),
        nuances: [],
        rows,
      };
    });
}

const same = (a: string | null | undefined, b: string): boolean => {
  if (a === null || a === undefined) return false;
  try {
    return new Decimal(a).equals(new Decimal(b));
  } catch {
    return false;
  }
};
const negated = (a: string | null | undefined, b: string): boolean =>
  a !== null && a !== undefined && same(a.startsWith("-") ? a.slice(1) : `-${a}`, b) && !same(a, b);

const parser = isolatedStatementParser();
const results: Result[] = [];
for (const truth of truths()) {
  const bytes = new Uint8Array(readFileSync(join(filesDir, truth.file)));
  const currencies = [...new Set([truth.accountCurrency, ...truth.rows.map((r) => r.currency)])];
  const base = {
    file: truth.file,
    region: truth.region,
    country: truth.country,
    format: truth.format,
    encoding: truth.encoding,
    nuances: truth.nuances,
    heldOut: truth.heldOut === true,
    expectedRows: truth.rows.length,
  };
  const wrong = {
    date: 0,
    amount: 0,
    sign: 0,
    currency: 0,
    status: 0,
    text: 0,
    account: 0,
    missing: 0,
    extra: 0,
  };
  try {
    const parsed = await parser.parse(
      bytes,
      {},
      {
        account: {
          currencies: truth.multiCurrency ? currencies : [truth.accountCurrency],
          multiCurrency: truth.multiCurrency,
        },
        today,
      },
    );
    const events = parsed.events.events;
    const questions = new Set<string>();
    for (const c of parsed.checks.clarifications) questions.add(`уточнення:${c.kind}`);
    for (const f of parsed.checks.flags)
      if (f.code !== "balance-not-checked") questions.add(`файл:${f.code}`);
    for (const e of events) for (const f of e.flags) questions.add(`рядок:${f}`);
    if (parsed.checks.signs.unconfirmed.length > 0) questions.add("знак не підтверджено");
    // The file warns when it asks something before import: a clarification or a batch flag. A wrong row is «unwarned» when
    // one of its wrong fields has no flag of its own about that field (agreed with the research thread, 2026-12-21: «опис
    // порожній» does not cover a wrong amount; a missing row has no flag; an extra row is covered by any flag). A silent
    // error (the research's «quiet wrong») is a file with an unwarned wrong row and no file-level question: that row is
    // applied unless the person happens to look at it.
    const fileWarns =
      parsed.checks.clarifications.length > 0 ||
      parsed.checks.flags.some((f) => f.code !== "balance-not-checked");
    const unconfirmed = new Set(parsed.checks.signs.unconfirmed);
    const covers = (e: (typeof events)[number], field: WrongKind): boolean => {
      const has = (re: RegExp): boolean => e.flags.some((f) => re.test(f));
      switch (field) {
        case "date":
          return has(/^(date|calendar)-/);
        case "amount":
          return has(/^(amount|precision|fee)-/);
        case "sign":
          return unconfirmed.has(e.row) || has(/^(amount-unreadable|sign-)/);
        case "currency":
          return has(/^currency-/);
        case "extra":
          return e.flags.length > 0 || unconfirmed.has(e.row);
        default:
          return false;
      }
    };
    // Rows spread over more accounts than the file really holds (one, unless the truth says more) are wrong.
    const accounts = new Set(events.map((e) => e.account).filter((a) => a !== undefined));
    // Quotes and dashes a legacy code page lacks are written as their ASCII look-alikes (corpus/encode.ts).
    const squash = (t: string): string =>
      t
        .normalize("NFKC")
        .replace(/[«»“”„]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/[–—]/g, "-")
        .replace(/№/g, "N")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
    // The truth may list rows oldest first while the file is newest first: compare in both orders, keep the closer one.
    const tally = (rows: readonly TruthRow[]) => {
      const w = {
        date: 0,
        amount: 0,
        sign: 0,
        currency: 0,
        status: 0,
        text: 0,
        account: 0,
        missing: 0,
        extra: 0,
      };
      let silent = 0;
      let silentMoney = 0;
      for (let i = 0; i < Math.max(events.length, rows.length); i++) {
        const e = events[i];
        const t = rows[i];
        const bad: WrongKind[] = [];
        if (!e) bad.push("missing");
        else if (!t) bad.push("extra");
        else {
          if (e.date !== t.date) bad.push("date");
          const amount = e.legs[0]?.amount;
          if (negated(amount, t.amount)) bad.push("sign");
          else if (!same(amount, t.amount)) bad.push("amount");
          if ((e.currency ?? e.legs[0]?.currency) !== t.currency) bad.push("currency");
          if (t.description !== undefined && !squash(e.description ?? "").includes(squash(t.description)))
            bad.push("text");
          // A pending or declined row is read right only with that state: the engine keeps a declined row out of the sums.
          if ((e.bankStatus ?? undefined) !== t.status) bad.push("status");
          if (accounts.size > (truth.accounts ?? 1)) bad.push("account");
        }
        for (const k of bad) w[k]++;
        const open = e ? bad.filter((k) => !covers(e, k)) : bad;
        if (open.length > 0) silent++;
        if (open.some((k) => k !== "text")) silentMoney++;
      }
      return { w, silent, silentMoney };
    };
    const sum = (w: typeof wrong): number => Object.values(w).reduce((a, b) => a + b, 0);
    const forward = tally(truth.rows);
    const backward = tally([...truth.rows].reverse());
    const best = sum(backward.w) < sum(forward.w) ? backward : forward;
    Object.assign(wrong, best.w);
    const silentRows = best.silent;
    const silentKind: Outcome = best.silentMoney > 0 ? "silent-money" : "silent-text";
    const controls = parsed.checks.controls;
    const balance = controls.some((c) => c.status === "mismatch")
      ? "mismatch"
      : controls.some((c) => c.status === "verified")
        ? "verified"
        : "not-checked";
    const isWrong = Object.values(wrong).some((n) => n > 0);
    const outcome: Outcome =
      events.length === 0
        ? "refused"
        : !isWrong
          ? questions.size
            ? "asked-right"
            : "clean"
          : fileWarns
            ? "asked-wrong"
            : silentRows === 0
              ? "flagged-wrong"
              : silentKind;
    results.push({
      ...base,
      outcome,
      readRows: events.length,
      wrong,
      silentRows,
      questions: [...questions].sort(),
      balance,
    });
  } catch (error) {
    results.push({
      ...base,
      outcome: "refused",
      readRows: 0,
      wrong,
      silentRows: 0,
      questions: [],
      balance: "not-checked",
      error: String(error).slice(0, 160),
    });
  }
}

// Per region: right with no question, and wrong without a warning (target 0).
// ── report ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const pct = (n: number, of: number): string => (of === 0 ? "—" : `${Math.round((n / of) * 100)} %`);
const count = (list: readonly Result[], o: Outcome): number => list.filter((r) => r.outcome === o).length;
const outcomes = Object.keys(OUTCOME_TEXT) as Outcome[];
const lines: string[] = [];
lines.push("# Замір розпізнавання на світовому наборі вигаданих виписок", "");
lines.push(
  `Файлів: ${results.length}. Контекст імпорту: валюта рахунку і сьогоднішня дата (${today}); мова, країна й шаблон не передаються.`,
  "",
);
const heldOut = results.filter((r) => r.heldOut);
const working = results.filter((r) => !r.heldOut);
if (heldOut.length > 0) {
  lines.push(
    `Робоча група: ${working.length} файлів; відкладена група: ${heldOut.length} (на неї не дивляться, коли змінюють рушій).`,
    "",
    "| Результат | Усі | Частка | Робоча | Відкладена |",
    "|---|---:|---:|---:|---:|",
  );
  for (const o of outcomes)
    lines.push(
      `| ${OUTCOME_TEXT[o]} | ${count(results, o)} | ${pct(count(results, o), results.length)} | ${count(working, o)} | ${count(heldOut, o)} |`,
    );
} else {
  lines.push("| Результат | Файлів | Частка |", "|---|---:|---:|");
  for (const o of outcomes)
    lines.push(`| ${OUTCOME_TEXT[o]} | ${count(results, o)} | ${pct(count(results, o), results.length)} |`);
}
const silentCount = (list: readonly Result[]): number =>
  list.filter((r) => SILENT.includes(r.outcome)).length;
const rowsAll = results.reduce((a, r) => a + r.expectedRows, 0);
const sum = (k: keyof Result["wrong"]): number => results.reduce((a, r) => a + r.wrong[k], 0);
lines.push(
  "",
  `Рядків: ${rowsAll}. Хибна дата: ${sum("date")}, хибна сума: ${sum("amount")}, хибний знак: ${sum("sign")}, хибна валюта: ${sum("currency")}, хибний стан: ${sum("status")}, пропущено: ${sum("missing")}, зайвих: ${sum("extra")}.`,
);
const silentAll = results.reduce((a, r) => a + r.silentRows, 0);
lines.push(
  `Хибних, пропущених чи зайвих рядків без позначки на самому рядку: ${silentAll}. Хибний текст: ${sum("text")}, рядки розкидано по кількох рахунках: ${sum("account")}.`,
);
lines.push(
  `Звірка залишків: зійшлася в ${results.filter((r) => r.balance === "verified").length}, не зійшлася в ${results.filter((r) => r.balance === "mismatch").length}, не перевірялась у ${results.filter((r) => r.balance === "not-checked").length} файлах.`,
  "",
);
const groups = (by: (r: Result) => string, title: string): void => {
  lines.push(
    `## ${title} (робоча група)`,
    "",
    `| ${title} | Файлів | ${outcomes.map((o) => OUTCOME_TEXT[o]).join(" | ")} |`,
    `|---|---:|${outcomes.map(() => "---:").join("|")}|`,
  );
  // Working group only: a region or encoding with one held-out file would show that file's result.
  const keys = [...new Set(working.map(by))].sort();
  for (const k of keys) {
    const list = working.filter((r) => by(r) === k);
    lines.push(`| ${k} | ${list.length} | ${outcomes.map((o) => count(list, o) || "").join(" | ")} |`);
  }
  lines.push("");
};
lines.push(
  "## Два числа за регіонами (робоча група)",
  "",
  "| Регіон | Файлів | Правильно без питань | Тиха помилка (мета 0) | з неї в грошах чи фактах | Хибних рядків без позначки |",
  "|---|---:|---:|---:|---:|---:|",
);
for (const k of [...new Set(working.map((r) => r.region))].sort()) {
  const list = working.filter((r) => r.region === k);
  lines.push(
    `| ${k} | ${list.length} | ${count(list, "clean")} | ${silentCount(list)} | ${count(list, "silent-money")} | ${list.reduce((a, r) => a + r.silentRows, 0)} |`,
  );
}
lines.push("");
groups((r) => r.region, "Регіон");
groups((r) => r.format, "Формат");
groups((r) => r.encoding, "Кодування");
// The held-out group shows only its sums above: a per-file line would tell the engine's authors what to fix there.
lines.push("## Файли", "");
if (heldOut.length > 0)
  lines.push(`Відкладені файли (${heldOut.length}) тут не показано, лише їхні суми вище.`, "");
lines.push(
  "| Файл | Країна | Результат | Рядки (прочитано/є) | Помилки | Хибних рядків без позначки | Питання | Залишки | Особливості |",
  "|---|---|---|---|---|---:|---|---|---|",
);
for (const r of working) {
  const w = Object.entries(r.wrong)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k} ${n}`)
    .join(", ");
  lines.push(
    `| ${r.file} | ${r.country} | ${OUTCOME_TEXT[r.outcome]} | ${r.readRows}/${r.expectedRows} | ${w || r.error || ""} | ${r.silentRows || ""} | ${r.questions.join(", ")} | ${r.balance} | ${r.nuances.join("; ")} |`,
  );
}
writeFileSync(join(outDir, "REPORT.md"), `${lines.join("\n")}\n`);
writeFileSync(join(outDir, "results.json"), prettyJson(working));
console.log(lines.slice(0, 14).join("\n"));
process.exit(0);
