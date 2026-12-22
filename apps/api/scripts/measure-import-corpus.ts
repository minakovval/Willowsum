/**
 * Measures the import engine on the world statement corpus (IMP-06@import, IMP-10@import): how many files are read with
 * no question, how many are right after questions, and where the engine is wrong without saying so («тиха помилка»).
 * A report, not a gate: it changes nothing in the engine and never fails on a result.
 *
 *   node apps/api/scripts/measure-import-corpus.ts                      → apps/api/import-corpus/REPORT.md + results.json
 *   node apps/api/scripts/measure-import-corpus.ts --truth <dir>/truth.json --files <dir> --out <dir> [--today YYYY-MM-DD]
 *                                                                       → another set with a truth.json
 *                                                                         ({ "<file>": { rows: [[date, amount, currency, status?, booked?]],
 *                                                                            accounts?: n } })
 *                                                                         booked: the booking date where the file has one
 *                                                                         that differs; when given, the date is compared
 *                                                                         with it (stage-0 letter), else with the
 *                                                                         operation date (IMP-18 FR 4).
 *   … --view answered                                                   → the second view: the import also waits for an
 *                                                                         answer about the date order, a number, a sign
 *                                                                         and a currency (owner's decision, not in code
 *                                                                         yet); the right answer is put in. Default
 *                                                                         --view product: today's product, where those
 *                                                                         are flags.
 * Outcome 4 «правильна відмова» is never given yet: no file of these sets should be refused, so a file with no row is 6.
 *
 * The app's context is what an import has before any answer: the account's currency (and whether it holds several) and
 * today's date. No locale, country or template is given, so the engine's own recognition is what is measured.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Decimal } from "@willowsum/domain-kernel";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { fileRows } from "../src/modules/import-sessions/application/apply.ts";
import type { FilePlan } from "../src/modules/import-sessions/application/review.ts";
import { prettyJson } from "./lib/corpus/json.ts";

interface TruthRow {
  readonly date: string;
  readonly amount: string;
  readonly currency: string;
  /** The description as written; absent in a truth.json of another set (the text is then not compared). */
  readonly description?: string;
  /** The bank's state of the row when it is not a done operation: pending («processing») or declined («failed»). */
  readonly status?: "processing" | "failed";
  /**
   * The booking date when the file also prints another date (`date` is then the operation date). The stage-0 protocol
   * requires the booking date; the operation date is extra and its absence counts in completeness, not as a wrong date.
   */
  readonly booked?: string;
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

// The eight results of a file in the stage-0 protocol (file-recognition programme, «Вісім результатів файлу»), and one
// more outside them. A question stops the import until it is answered: «Підтвердити рахунки» of a wide file and the
// balance choice of a control-sum mismatch (IMP-05@main-flows FR 5, FR 6). Everything else the engine says — a
// clarification with its chosen reading, an unconfirmed sign, a row or batch flag — is a flag: it does not stop the import.
type Outcome =
  | "clean"
  | "flagged-right"
  | "asked-right"
  | "refused-right"
  | "flagged-wrong"
  | "refused"
  | "silent-text"
  | "silent-money"
  | "undetermined";
const OUTCOME_TEXT: Record<Outcome, string> = {
  clean: "1 правильно без запитань",
  "flagged-right": "2 правильно із зайвою позначкою",
  "asked-right": "3 правильно після запитань",
  "refused-right": "4 правильна відмова",
  "flagged-wrong": "5 помилка з попередженням",
  refused: "6 не прочитано",
  "silent-text": "7 тиха помилка в тексті",
  "silent-money": "8 тиха помилка в грошах чи фактах",
  undetermined: "не визначено: питання, відповідь на яке скрипт не підставляє",
};
const SILENT: readonly Outcome[] = ["silent-money", "silent-text"];

type WrongKind =
  "date" | "amount" | "sign" | "currency" | "status" | "pending" | "text" | "account" | "missing" | "extra";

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
const view = option("--view") ?? "product";
if (view !== "product" && view !== "answered")
  throw new Error(`--view is product or answered, not «${view}»`);
const answered = view === "answered";

/** The same day with day and month swapped (YYYY-MM-DD), or null when that is no date. */
const swapped = (date: string | null | undefined): string | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  return m && Number(m[3]) <= 12 ? `${m[1]}-${m[3]}-${m[2]}` : null;
};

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
      const rows = t.rows!.map(([date, amount, currency, status, booked]) => {
        return {
          date: date!,
          amount: amount!,
          currency: currency!,
          ...statusOf(status, file),
          ...(booked ? { booked } : {}),
        };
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

/** The date the engine must give: the booking date where the file prints it apart from the operation date. */
const dateOf = (t: TruthRow): string => t.booked ?? t.date;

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
    pending: 0,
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
    // What the engine says about the file, for the report: flags and the questions that stop the import.
    const questions = new Set<string>();
    for (const c of parsed.checks.clarifications) questions.add(`уточнення:${c.kind}`);
    for (const f of parsed.checks.flags)
      if (f.code !== "balance-not-checked") questions.add(`файл:${f.code}`);
    for (const e of events) for (const f of e.flags) questions.add(`рядок:${f}`);
    if (parsed.checks.signs.unconfirmed.length > 0) questions.add("знак не підтверджено");
    // The rows the product does not write and shows in the error file of the import (IMP-01 FR 16: no single amount, no
    // date, a currency, fee or amount that does not read, too many decimals): each is a warning that names the row, so
    // every wrong field of such a row is covered (stage 0: «рядок, показаний як непрочитаний, — помилка з попередженням»).
    // The plan is the one with no answer given.
    const noAnswers: FilePlan = {
      fileId: "",
      balance: null,
      excluded: [],
      flipped: [],
      forced: [],
      readings: [],
      dateOrder: null,
    };
    const unread = new Set(
      fileRows(events, noAnswers, {
        accountCurrency: truth.accountCurrency,
        checks: parsed.checks,
      }).issues.map((i) => i.row),
    );
    if (unread.size > 0) questions.add("рядок:не прочитано");
    // IMP-15 FR 3, FR 7: a file with an account list (column, sheet, block or wide) waits for a decision on each account
    // before anything is imported (review.ts readiness, refusal «file-accounts»); a wide one first for «Підтвердити рахунки».
    const accountsQuestion = parsed.checks.accounts !== undefined;
    if (accountsQuestion) questions.add("питання:рахунки файлу");
    // A control-sum mismatch waits for the balance choice (IMP-05@main-flows FR 2); the choice changes no row.
    // A file of a foreign account waits for its own question too (IMP-05@main-flows FR 5); answered «мій», it changes no row.
    const balanceAsked = parsed.checks.flags.some(
      (f) => f.code === "checksum-mismatch" || f.code === "foreign-account",
    );
    const flagged = questions.size > 0;
    // A field is covered only by a flag about that very field (stage-0: «позначка саме на хибному полі»): «опис порожній»
    // does not cover a wrong amount, a question about the date not a wrong sum. A missing row (no event at all) is never
    // covered; a row the product shows as unread is covered whole (below). An extra row is covered by any flag on it.
    const unconfirmed = new Set(parsed.checks.signs.unconfirmed);
    const dateOrderAsked = parsed.checks.clarifications.some((c) => c.kind === "date-order");
    const amountAsked = new Set(
      parsed.checks.clarifications.flatMap((c) => (c.kind === "amount" ? [c.row] : [])),
    );
    const cardSign = parsed.checks.flags.some((f) => f.code === "card-sign");
    type FlagField = "date" | "amount" | "sign" | "currency";
    // The second view (--view answered): what the import would wait for once date, number, sign and currency are
    // questions. Date order is one question for the file, a number one per row, a sign per row or for the whole card,
    // a currency per row that has none.
    const readings = new Map(
      parsed.checks.clarifications.flatMap((c) =>
        c.kind === "amount" ? [[c.row, c.readings] as const] : [],
      ),
    );
    const askedOn = (e: (typeof events)[number]): Set<FlagField> => {
      const on = new Set<FlagField>();
      if (!answered) return on;
      if (dateOrderAsked) on.add("date");
      if (amountAsked.has(e.row)) on.add("amount");
      if (cardSign || unconfirmed.has(e.row) || e.flags.some((f) => f.startsWith("sign-"))) on.add("sign");
      if (e.flags.includes("currency-missing")) on.add("currency");
      return on;
    };
    const valueAsked = answered && events.some((e) => askedOn(e).size > 0);
    // A flag counts only where it is not a question of this view: a question is answered, not warned about.
    const flagsOn = (e: (typeof events)[number]): Set<FlagField> => {
      const has = (re: RegExp): boolean => e.flags.some((f) => re.test(f));
      const on = new Set<FlagField>();
      if (dateOrderAsked || has(/^(date|calendar)-/)) on.add("date");
      if (amountAsked.has(e.row) || has(/^(amount|precision|fee)-/)) on.add("amount");
      if (cardSign || unconfirmed.has(e.row) || has(/^(amount-unreadable|sign-)/)) on.add("sign");
      if (has(/^currency-/)) on.add("currency");
      for (const f of askedOn(e)) on.delete(f);
      return on;
    };
    // The right answer to a question of the second view, put in (stage 0: «підставити правильну відповідь»). It mends
    // only what the question can mend: the other day/month order, the other reading of the number (the sign is the
    // engine's), the other sign, the currency. A date wrong in another way stays wrong, and nothing warns about it.
    // The date order is one answer for the whole file: the other order is taken only when it mends more rows than it
    // spoils, and then it is taken for every row it reads differently.
    const answer = (
      e: (typeof events)[number],
      t: TruthRow,
      bad: WrongKind[],
      otherOrder: boolean,
    ): WrongKind[] => {
      const asked = askedOn(e);
      if (asked.size === 0) return bad;
      let out = bad;
      const drop = (k: WrongKind): void => {
        out = out.filter((x) => x !== k);
      };
      const other = swapped(e.date);
      if (asked.has("date") && otherOrder && other !== null && other !== e.date)
        out =
          other === dateOf(t)
            ? out.filter((x) => x !== "date")
            : out.includes("date")
              ? out
              : [...out, "date"];
      if (asked.has("amount") && out.includes("amount")) {
        // A reading keeps the cell's printed sign («-1.234»); the debit column prints none: compare magnitudes.
        const unsigned = (v: string): string => (v.startsWith("-") ? v.slice(1) : v);
        const r = (readings.get(e.row) ?? []).find((x) => same(unsigned(x.value), unsigned(t.amount)));
        if (r) {
          drop("amount");
          const engineNegative = (e.legs[0]?.amount ?? "").startsWith("-");
          if (engineNegative !== t.amount.startsWith("-") && !asked.has("sign")) out = [...out, "sign"];
        }
      }
      if (asked.has("sign")) drop("sign");
      if (asked.has("currency")) drop("currency");
      return out;
    };
    const covers = (e: (typeof events)[number], field: WrongKind): boolean => {
      if (unread.has(e.row)) return true;
      if (field === "extra") return e.flags.length > 0 || unconfirmed.has(e.row) || flagsOn(e).size > 0;
      return (
        (field === "date" || field === "amount" || field === "sign" || field === "currency") &&
        flagsOn(e).has(field)
      );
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
    type Event = (typeof events)[number];
    type Pair = readonly [Event | undefined, TruthRow | undefined];
    const byIndex = (rows: readonly TruthRow[]): Pair[] =>
      Array.from({ length: Math.max(events.length, rows.length) }, (_, i) => [events[i], rows[i]] as const);
    // One extra or missing row near the top shifts every later row when rows are paired by position. So also pair each
    // truth row with the first unused event of the same date and amount, then of the same amount (the date is what is
    // wrong there), then of the same date, and what is left over by position.
    const byMatch = (rows: readonly TruthRow[]): Pair[] => {
      const used = new Set<number>();
      const pairs: Pair[] = [];
      const leftRows: TruthRow[] = [];
      for (const t of rows) {
        const j = events.findIndex(
          (e, i) => !used.has(i) && e.date === dateOf(t) && same(e.legs[0]?.amount, t.amount),
        );
        if (j < 0) leftRows.push(t);
        else {
          used.add(j);
          pairs.push([events[j], t]);
        }
      }
      // Of what is left, a row and an event of the same amount are paired first, whatever their dates.
      const sameDate: TruthRow[] = [];
      for (const t of leftRows) {
        const j = events.findIndex((e, i) => !used.has(i) && same(e.legs[0]?.amount, t.amount));
        if (j < 0) sameDate.push(t);
        else {
          used.add(j);
          pairs.push([events[j], t]);
        }
      }
      // Then a row and an event of the same date (the amount is what is wrong there).
      const rest: TruthRow[] = [];
      for (const t of sameDate) {
        const j = events.findIndex((e, i) => !used.has(i) && e.date === dateOf(t));
        if (j < 0) rest.push(t);
        else {
          used.add(j);
          pairs.push([events[j], t]);
        }
      }
      const leftEvents = events.filter((_, i) => !used.has(i));
      for (let i = 0; i < Math.max(leftEvents.length, rest.length); i++) pairs.push([leftEvents[i], rest[i]]);
      return pairs;
    };
    // The truth may list rows oldest first while the file is newest first: compare in both orders and by matching rows,
    // keep the closest.
    const tally = (pairs: readonly Pair[]) => {
      const w = {
        date: 0,
        amount: 0,
        sign: 0,
        currency: 0,
        status: 0,
        pending: 0,
        text: 0,
        account: 0,
        missing: 0,
        extra: 0,
      };
      const rowsBad: { readonly e: Event | undefined; readonly bad: readonly WrongKind[] }[] = [];
      const raw: {
        readonly e: Event | undefined;
        readonly t: TruthRow | undefined;
        readonly bad: WrongKind[];
      }[] = [];
      for (const [e, t] of pairs) {
        const bad: WrongKind[] = [];
        if (!e) bad.push("missing");
        else if (!t) bad.push("extra");
        else {
          if (e.date !== dateOf(t)) bad.push("date");
          const amount = e.legs[0]?.amount;
          if (negated(amount, t.amount)) bad.push("sign");
          else if (!same(amount, t.amount)) bad.push("amount");
          if ((e.currency ?? e.legs[0]?.currency) !== t.currency) bad.push("currency");
          if (t.description !== undefined && !squash(e.description ?? "").includes(squash(t.description)))
            bad.push("text");
          // A declined row read as done (or the reverse) is an invented or lost operation: the engine keeps a declined row out
          // of the sums. A lost «pending» state is an optional field of stage 0: it counts toward completeness only.
          const read = e.bankStatus ?? undefined;
          if (read !== t.status) bad.push(read === "failed" || t.status === "failed" ? "status" : "pending");
          if (accounts.size > (truth.accounts ?? 1)) bad.push("account");
        }
        raw.push({ e, t, bad });
      }
      let mends = 0;
      let spoils = 0;
      if (answered && dateOrderAsked)
        for (const { e, t } of raw) {
          const other = e && t ? swapped(e.date) : null;
          if (!e || !t || other === null || other === e.date) continue;
          if (other === dateOf(t)) mends++;
          else if (e.date === dateOf(t)) spoils++;
        }
      for (const { e, t, bad } of raw) {
        const kept = e && t ? answer(e, t, bad, mends > spoils) : bad;
        for (const k of kept) w[k]++;
        rowsBad.push({ e, bad: kept });
      }
      // Stage-0: when more than a tenth of the fields carry a flag and not every flagged field is really wrong, the flags
      // count for nothing (a file that flags everything warns about nothing). Fields: date, amount, sign, currency of each
      // read row; an extra row's flags are about the row and are left out.
      let flaggedFields = 0;
      let flaggedNeedless = 0;
      let fields = 0;
      for (const { e, bad } of rowsBad) {
        // An unread row carries a warning about the row, not flags on its fields.
        if (!e || bad.includes("extra") || unread.has(e.row)) continue;
        fields += 4;
        for (const f of flagsOn(e)) {
          flaggedFields++;
          if (!bad.includes(f) && !(f === "sign" && bad.includes("amount"))) flaggedNeedless++;
        }
      }
      const flagsCount = !(flaggedFields > fields / 10 && flaggedNeedless > 0);
      let silent = 0;
      let silentMoney = 0;
      for (const { e, bad } of rowsBad) {
        const errors = bad.filter((k) => k !== "pending");
        const open = e && (flagsCount || unread.has(e.row)) ? errors.filter((k) => !covers(e, k)) : errors;
        if (open.length > 0) silent++;
        if (open.some((k) => k !== "text")) silentMoney++;
      }
      // A row of the truth the product does not write is lost from the import, however right the engine read it: an error,
      // with the row's own warning (stage 0: «рядок, показаний як непрочитаний, — помилка з попередженням»).
      const unreadKept = raw.filter(({ e, t }) => e && t && unread.has(e.row)).length;
      return { w, silent, silentMoney, flagsCount, unreadKept };
    };
    const sum = (w: typeof wrong): number => Object.values(w).reduce((a, b) => a + b, 0);
    const best = [
      tally(byIndex(truth.rows)),
      tally(byIndex([...truth.rows].reverse())),
      tally(byMatch(truth.rows)),
    ].reduce((a, b) => (sum(b.w) < sum(a.w) ? b : a));
    Object.assign(wrong, best.w);
    const silentRows = best.silent;
    const silentKind: Outcome = best.silentMoney > 0 ? "silent-money" : "silent-text";
    const controls = parsed.checks.controls;
    const balance = controls.some((c) => c.status === "mismatch")
      ? "mismatch"
      : controls.some((c) => c.status === "verified")
        ? "verified"
        : "not-checked";
    const isWrong = Object.entries(wrong).some(([k, n]) => k !== "pending" && n > 0);
    // Stage-0: for a question, put in the right answer and compare again. The balance choice changes no row, so the rows
    // are compared as read. «Підтвердити рахунки» with more accounts than the file holds has a right answer (keep or join
    // the amount columns, skip the rest) the script cannot put in: «не визначено», outside the eight results.
    const accountsAsked = accountsQuestion && accounts.size > (truth.accounts ?? 1);
    const outcome: Outcome =
      events.length === 0
        ? "refused"
        : accountsAsked
          ? "undetermined"
          : !isWrong && best.unreadKept === 0
            ? accountsQuestion || balanceAsked || valueAsked
              ? "asked-right"
              : flagged
                ? "flagged-right"
                : "clean"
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
  answered
    ? "Подання: друге. Уточнення дати, числа, знака й валюти — питання, на які підставлено правильну відповідь (рішення власника, у коді ще немає)."
    : "Подання: за нинішньою поведінкою продукту. Уточнення дати, числа, знака й валюти — позначки, імпорт їх не чекає.",
  "",
);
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
  `Рядків: ${rowsAll}. Хибна дата: ${sum("date")}, хибна сума: ${sum("amount")}, хибний знак: ${sum("sign")}, хибна валюта: ${sum("currency")}, хибний стан: ${sum("status")}, загублено «в обробці» (лише повнота): ${sum("pending")}, пропущено: ${sum("missing")}, зайвих: ${sum("extra")}.`,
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
