/**
 * Measures the import engine on the world statement corpus (IMP-06@import, IMP-10@import): how many files are read with
 * no question, how many are right after questions, and where the engine is wrong without saying so («тиха помилка»).
 * A report, not a gate: it changes nothing in the engine and never fails on a result.
 *
 * A file the product refuses before reading is 6 (`refusedBefore`): by the upload check, or an accepted format the
 * statement parse does not read. For the upload check's refusals the reading is still measured, apart (`readingOutcome`).
 *
 *   node apps/api/scripts/measure-import-corpus.ts                      → apps/api/import-corpus/REPORT.md + results.json
 *   node apps/api/scripts/measure-import-corpus.ts --truth <dir>/truth.json --files <dir> --out <dir> [--today YYYY-MM-DD]
 *                                                                       → another set with a truth.json
 *                                                                         ({ "<file>": { rows: [[date, amount, currency, status?, booked?,
 *                                                                              extra?]], accounts?: n } })
 *                                                                         date, amount: null where the file has none.
 *                                                                         extra: { broken?, fee?, feeInAmount? }.
 *                                                                         broken: «date» / «amount», the field nobody can
 *                                                                         read; right only when the product shows the row
 *                                                                         as unread, else 8.
 *                                                                         fee (decimal string), feeInAmount (true, false,
 *                                                                         null): only extra lines of the report.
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
import { isolatedInspector } from "../src/modules/file-storage/adapters/index.ts";
import { FileRejectedError } from "../src/modules/file-storage/index.ts";
import { fileRows, lentCurrency } from "../src/modules/import-sessions/application/apply.ts";
import { readsAsStatement } from "../src/modules/import-sessions/application/parse.ts";
import type { FilePlan } from "../src/modules/import-sessions/application/review.ts";
import { prettyJson } from "./lib/corpus/json.ts";
import { negated, same, squash, unsigned } from "./lib/measure/compare.ts";

interface TruthRow {
  readonly date: string | null;
  readonly amount: string | null;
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
  /** The field the file holds but nobody can read («date», «amount»): the row must be shown as unread. */
  readonly broken?: "date" | "amount" | null;
  /** The fee of the operation and whether `amount` already includes it: extra report lines only, never the outcome. */
  readonly fee?: string | null;
  readonly feeInAmount?: boolean | null;
}

type Extra = Pick<TruthRow, "broken" | "fee" | "feeInAmount">;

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
  /** Pending rows with no date that have no event (completeness only). */
  readonly pendingSkipped?: number;
  /** A fee outside the amount (truth), and the product does not show it on every such row. */
  readonly feeOutside?: boolean;
  readonly feeHidden?: boolean;
  /** Rows whose fee the amount includes (truth) that the product would write less the fee (#2270). */
  readonly feeTwice?: number;
  readonly questions: readonly string[];
  readonly balance: "verified" | "mismatch" | "not-checked";
  readonly error?: string;
  /** The code of the product's refusal before any reading: the upload check's, or FORMAT_NOT_PARSED. */
  readonly refusedBefore?: string;
  /** For a file the upload check refuses: the outcome its reading would get. Only the lines about refusals count it. */
  readonly readingOutcome?: Outcome;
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
const out = option("--out");
// The report names the files: that of another set never goes into this repository's folder by default.
if (truthFile && out === undefined) throw new Error("--truth needs --out");
const outDir = out ?? corpus;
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

/**
 * The optional fields of a row, checked: a mistyped value must not quietly count as «no fee» or «not broken». Only these
 * three are returned, so the extra object of a truth.json row cannot replace the row's date, amount or state.
 */
function extraOf(value: unknown, file: string): Extra {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value))
    throw new Error(`truth: the extra fields of a row are an object in ${file}`);
  const { broken, fee, feeInAmount } = value as Record<string, unknown>;
  const absent = (v: unknown): v is null | undefined => v === undefined || v === null;
  if (!absent(broken) && broken !== "date" && broken !== "amount")
    throw new Error(`truth: broken is «date», «amount» or null in ${file}`);
  if (!absent(fee) && !(typeof fee === "string" && /^-?\d+(\.\d+)?$/.test(fee)))
    throw new Error(`truth: fee is a decimal string or null in ${file}`);
  if (!absent(feeInAmount) && typeof feeInAmount !== "boolean")
    throw new Error(`truth: feeInAmount is true, false or null in ${file}`);
  return {
    ...(broken !== undefined ? { broken } : {}),
    ...(fee !== undefined ? { fee } : {}),
    ...(feeInAmount !== undefined ? { feeInAmount } : {}),
  };
}

/** The extra object of a truth.json row: a key it does not know is a typing error, not «nothing to say». */
function extraCell(value: unknown, file: string): Extra {
  const extra = extraOf(value, file);
  const unknown = Object.keys(value ?? {}).find((k) => !["broken", "fee", "feeInAmount"].includes(k));
  if (unknown !== undefined) throw new Error(`truth: unknown extra field «${unknown}» in ${file}`);
  return extra;
}

function truths(): Truth[] {
  if (!truthFile) {
    return readdirSync(filesDir)
      .filter((f) => f.endsWith(".expected.json"))
      .sort()
      .map((f) => {
        const truth = JSON.parse(readFileSync(join(filesDir, f), "utf8")) as Truth;
        for (const r of truth.rows) {
          statusOf(r.status, truth.file);
          extraOf(r, truth.file);
        }
        return truth;
      });
  }
  const raw = JSON.parse(readFileSync(truthFile, "utf8")) as Record<
    string,
    { rows?: readonly (readonly unknown[])[]; accounts?: number }
  >;
  return Object.entries(raw)
    .filter(([, t]) => Array.isArray(t.rows))
    .map(([file, t]) => {
      // The other set's keys are file names: none may lead outside --files.
      const inside = relative(filesDir, resolve(filesDir, file));
      if (isAbsolute(file) || inside === ".." || inside.startsWith(`..${sep}`))
        throw new Error(`truth.json names a file outside --files: ${file}`);
      const rows = t.rows!.map((cells): TruthRow => {
        const [date, amount, currency, status, booked] = cells as readonly (string | null | undefined)[];
        return {
          date: date || null,
          amount: amount || null,
          currency: currency!,
          ...statusOf(status ?? undefined, file),
          ...(booked ? { booked } : {}),
          ...extraCell(cells[5], file),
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
const dateOf = (t: TruthRow): string | null => t.booked ?? t.date;

const nonZero = (v: string | null | undefined): boolean => !!v && !new Decimal(v).isZero();
/** A fee outside the amount, as the truth says: the rows the product has to show a fee on. */
const feeOutside = (t: TruthRow): boolean => t.feeInAmount === false && nonZero(t.fee);

/** What a result says of the file before anything is read. */
const baseOf = (truth: Truth) => ({
  file: truth.file,
  region: truth.region,
  country: truth.country,
  format: truth.format,
  encoding: truth.encoding,
  nuances: truth.nuances,
  heldOut: truth.heldOut === true,
  expectedRows: truth.rows.length,
  ...(truth.rows.some(feeOutside) ? { feeOutside: true, feeHidden: true } : {}),
});
const noWrong = (): Record<WrongKind, number> => ({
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
});

const parser = isolatedStatementParser();
const results: Result[] = [];
const allTruths = truths();
/** The result of reading the file's bytes, whether or not the product would let them get to the reader. */
async function measureReading(truth: Truth, bytes: Uint8Array): Promise<Result> {
  const currencies = [...new Set([truth.accountCurrency, ...truth.rows.map((r) => r.currency)])];
  const base = baseOf(truth);
  const wrong = noWrong();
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
    // The parse lends a row of a file that lists accounts no currency: the review lends the account's after the account
    // decision (account-currency-service.ts), so the measure does the same for a file of one currency.
    const listed = parsed.checks.accounts;
    const events = parsed.events.events.map((e) => {
      const lend =
        listed !== undefined &&
        listed.source !== "wide" &&
        !truth.multiCurrency &&
        e.currency === null &&
        // The amount names none; a purchase's own sign or code («currency-ambiguous») is judged by `lentCurrency`.
        e.flags.includes("currency-missing");
      const code = lend ? lentCurrency(e, truth.accountCurrency) : null;
      if (code === null) return e;
      return {
        ...e,
        currency: code,
        legs: e.legs.map((l) => ({ ...l, currency: l.currency ?? code })),
        flags: e.flags.filter((f) => f !== "currency-missing"),
      };
    });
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
    const imported = fileRows(events, noAnswers, {
      accountCurrency: truth.accountCurrency,
      checks: parsed.checks,
    });
    const unread = new Set(imported.issues.map((i) => i.row));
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
    // spoils, and then it is taken for every row it reads differently. The sign of a card is one answer for the file too
    // (IMP-05@main-flows FR 6): the flip, taken on the same rule, turns every row.
    const readingOf = (e: (typeof events)[number], t: TruthRow) =>
      t.amount === null
        ? undefined
        : (readings.get(e.row) ?? []).find((x) => same(unsigned(x.value), unsigned(t.amount!)));
    /** Whether the engine's sign differs from the truth's; null when no answer gives the sum, so the sign is not judged. */
    const signDiffers = (e: (typeof events)[number], t: TruthRow): boolean | null => {
      const read = e.legs[0]?.amount;
      if (!read || t.amount === null || !nonZero(t.amount)) return null;
      const sum =
        same(unsigned(read), unsigned(t.amount)) || (answered && amountAsked.has(e.row) && !!readingOf(e, t));
      return sum ? read.startsWith("-") !== t.amount.startsWith("-") : null;
    };
    const answer = (
      e: (typeof events)[number],
      t: TruthRow,
      bad: WrongKind[],
      otherOrder: boolean,
      flipCard: boolean,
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
        if (readingOf(e, t)) {
          drop("amount");
          if (signDiffers(e, t) === true && !asked.has("sign")) out = [...out, "sign"];
        }
      }
      if (asked.has("sign")) {
        drop("sign");
        const differs = cardSign ? signDiffers(e, t) : null;
        if (differs !== null && differs !== flipCard) out = [...out, "sign"];
      }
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
    type Event = (typeof events)[number];
    type Pair = readonly [Event | undefined, TruthRow | undefined];
    // An unread row stands for a broken row of the truth only when the field the truth can read agrees (day/month order,
    // sign and the other reading of a number apart), or the product read neither field. Else an unread note of the file
    // («closing balance») would hide a broken operation the product passed over.
    const anotherRow = (e: Event, t: TruthRow): boolean => {
      if (!t.broken || !unread.has(e.row)) return false;
      const date = dateOf(t);
      const amount = e.legs[0]?.amount;
      if (t.broken === "amount")
        return date !== null && (e.date === null ? !!amount : e.date !== date && swapped(e.date) !== date);
      if (t.amount === null) return false;
      return amount ? !same(unsigned(amount), unsigned(t.amount)) && !readingOf(e, t) : e.date !== null;
    };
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
      const byDate: TruthRow[] = [];
      for (const t of sameDate) {
        const j = events.findIndex((e, i) => !used.has(i) && e.date !== null && e.date === dateOf(t));
        if (j < 0) byDate.push(t);
        else {
          used.add(j);
          pairs.push([events[j], t]);
        }
      }
      // Then a broken row and an unread event that may be it.
      const rest: TruthRow[] = [];
      for (const t of byDate) {
        const j = t.broken
          ? events.findIndex((e, i) => !used.has(i) && unread.has(e.row) && !anotherRow(e, t))
          : -1;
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
      const rowsBad: {
        readonly e: Event | undefined;
        readonly t: TruthRow | undefined;
        readonly bad: readonly WrongKind[];
      }[] = [];
      const raw: {
        readonly e: Event | undefined;
        readonly t: TruthRow | undefined;
        readonly bad: WrongKind[];
      }[] = [];
      const split = pairs.flatMap(([e, t]): Pair[] =>
        e && t && anotherRow(e, t)
          ? [
              [e, undefined],
              [undefined, t],
            ]
          : [[e, t]],
      );
      for (const [e, t] of split) {
        const bad: WrongKind[] = [];
        // A pending row the bank gave no date yet, left out: completeness, like a lost «pending» state.
        if (!e)
          bad.push(t!.status === "processing" && dateOf(t!) === null && !t!.broken ? "pending" : "missing");
        else if (!t) bad.push("extra");
        // A broken row is right only as a row shown unread; written with any value, or passed over, it is wrong.
        else if (t.broken) {
          if (!unread.has(e.row)) bad.push(t.broken === "date" ? "date" : "amount");
        } else {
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
      let cardMends = 0;
      let cardSpoils = 0;
      if (answered && cardSign)
        for (const { e, t } of raw) {
          const differs = e && t && !t.broken ? signDiffers(e, t) : null;
          if (differs === true) cardMends++;
          else if (differs === false) cardSpoils++;
        }
      for (const { e, t, bad } of raw) {
        const kept = e && t && !t.broken ? answer(e, t, bad, mends > spoils, cardMends > cardSpoils) : bad;
        for (const k of kept) w[k]++;
        rowsBad.push({ e, t, bad: kept });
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
      for (const { e, t, bad } of rowsBad) {
        const errors = bad.filter((k) => k !== "pending");
        // No flag covers a broken row the product did not show as unread.
        if (t?.broken && errors.length > 0) {
          silent++;
          silentMoney++;
          continue;
        }
        const open = e && (flagsCount || unread.has(e.row)) ? errors.filter((k) => !covers(e, k)) : errors;
        if (open.length > 0) silent++;
        if (open.some((k) => k !== "text")) silentMoney++;
      }
      // A row of the truth the product does not write is lost from the import, however right the engine read it: an error,
      // with the row's own warning (stage 0: «рядок, показаний як непрочитаний, — помилка з попередженням»).
      const unreadKept = raw.filter(({ e, t }) => e && t && !t.broken && unread.has(e.row)).length;
      // The rows whose warning is the right answer: broken in the truth and shown as unread.
      const shownBroken = new Set(
        raw.flatMap(({ e, t }) => (e && t?.broken && unread.has(e.row) ? [e.row] : [])),
      );
      const pendingSkipped = raw.filter(({ e, bad }) => !e && bad.includes("pending")).length;
      return { w, silent, silentMoney, flagsCount, unreadKept, shownBroken, pendingSkipped, pairs: raw };
    };
    const sum = (w: typeof wrong): number => Object.values(w).reduce((a, b) => a + b, 0);
    const best = [
      tally(byIndex(truth.rows)),
      tally(byIndex([...truth.rows].reverse())),
      tally(byMatch(truth.rows)),
    ].reduce((a, b) => (sum(b.w) < sum(a.w) ? b : a));
    Object.assign(wrong, best.w);
    // Anything said beyond the warnings a broken row has to carry.
    const expected = best.shownBroken;
    const flagged =
      accountsQuestion ||
      parsed.checks.flags.some((f) => f.code !== "balance-not-checked") ||
      parsed.checks.clarifications.some((c) => c.kind !== "amount" || !expected.has(c.row)) ||
      events.some((e) => e.flags.length > 0 && !expected.has(e.row)) ||
      [...unconfirmed, ...unread].some((row) => !expected.has(row));
    // The fee lines of the report: what the parse shows, and what the import would write.
    const feeHidden = best.pairs.some(({ e, t }) => t && feeOutside(t) && !nonZero(e?.fee?.amount));
    const feeTwice = best.pairs.filter(({ e, t }) => {
      if (!e || t?.feeInAmount !== true) return false;
      const written = imported.rows.find((r) => r.row === e.row);
      return !!written?.fee && !written.amount.amount.equals(new Decimal(e.legs[0]!.amount));
    }).length;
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
    return {
      ...base,
      outcome,
      readRows: events.length,
      wrong,
      silentRows,
      ...(best.pendingSkipped > 0 ? { pendingSkipped: best.pendingSkipped } : {}),
      ...(base.feeOutside ? { feeHidden } : {}),
      ...(feeTwice > 0 ? { feeTwice } : {}),
      questions: [...questions].sort(),
      balance,
    };
  } catch (error) {
    return {
      ...base,
      outcome: "refused",
      readRows: 0,
      wrong,
      silentRows: 0,
      questions: [],
      balance: "not-checked",
      error: String(error).slice(0, 160),
    };
  }
}

const inspector = isolatedInspector();
// A broken check worker answers CORRUPTED for every file: a plain CSV it must take stops the script here instead.
await inspector.inspect(new TextEncoder().encode("a,b\n1,2\n"));
for (const truth of allTruths) {
  const bytes = new Uint8Array(readFileSync(join(filesDir, truth.file)));
  // Only a rejection is the product's refusal; any other error stops the script. A check worker that fails on one file
  // is a rejection too (CORRUPTED), as in the product; one that does not work at all is caught by the check above.
  let format: string | null = null;
  let rejected: string | undefined;
  try {
    ({ format } = await inspector.inspect(bytes));
  } catch (error) {
    if (!(error instanceof FileRejectedError)) throw error;
    rejected = error.code;
  }
  const refusedBefore = rejected ?? (readsAsStatement(format) ? undefined : "FORMAT_NOT_PARSED");
  if (refusedBefore === undefined) {
    results.push(await measureReading(truth, bytes));
    continue;
  }
  // The bytes of an accepted format that is not read would go to the CSV reader and mean nothing: no reading of them.
  const reading = rejected === undefined ? undefined : await measureReading(truth, bytes);
  results.push({
    ...baseOf(truth),
    outcome: "refused",
    readRows: 0,
    wrong: noWrong(),
    silentRows: 0,
    questions: [],
    balance: "not-checked",
    refusedBefore,
    ...(reading ? { readingOutcome: reading.outcome } : {}),
  });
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
// Extra lines, printed only for a truth that has such rows; they change no outcome.
const truthRows = allTruths.flatMap((t) => t.rows);
if (truthRows.some((t) => t.status === "processing" && dateOf(t) === null)) {
  const skipped = results.filter((r) => r.pendingSkipped);
  lines.push(
    `Пропущені рядки «в обробці» без дати (лише повнота): файлів ${skipped.length}, операцій ${skipped.reduce((a, r) => a + r.pendingSkipped!, 0)}.`,
  );
}
if (truthRows.some((t) => t.fee !== undefined || t.feeInAmount !== undefined)) {
  const outside = results.filter((r) => r.feeOutside);
  lines.push(
    `Комісія поза сумою (довідково): файлів ${outside.length}, з них продукт її не показує в ${outside.filter((r) => r.feeHidden).length}.`,
    `Операцій, де комісія вже в сумі (feeInAmount = true), а продукт відняв би її від суми: ${results.reduce((a, r) => a + (r.feeTwice ?? 0), 0)}.`,
  );
}
lines.push(
  `Звірка залишків: зійшлася в ${results.filter((r) => r.balance === "verified").length}, не зійшлася в ${results.filter((r) => r.balance === "mismatch").length}, не перевірялась у ${results.filter((r) => r.balance === "not-checked").length} файлах.`,
  "",
);
const refused = results.filter((r) => r.refusedBefore !== undefined);
if (refused.length > 0) {
  const byCode = [...new Set(refused.map((r) => r.refusedBefore!))]
    .sort()
    .map((code) => `${code}: ${refused.filter((r) => r.refusedBefore === code).length}`);
  lines.push(
    `Продукт відмовляє до читання (вище це «6 не прочитано»): файлів ${refused.length} (${byCode.join(", ")}). Їхніх рядків: ${refused.reduce((a, r) => a + r.expectedRows, 0)}, у лічильники помилок вище вони не входять.`,
  );
  const readAnyway = refused.filter((r) => r.readingOutcome !== undefined);
  if (readAnyway.length > 0) {
    const would = outcomes
      .map((o) => [o, readAnyway.filter((r) => r.readingOutcome === o).length] as const)
      .filter(([, n]) => n > 0)
      .map(([o, n]) => `${OUTCOME_TEXT[o]}: ${n}`);
    lines.push(
      `Якби продукт прийняв відмовлені під час завантаження (файлів ${readAnyway.length}), читання дало б: ${would.join("; ")}.`,
    );
  }
  lines.push("");
}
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
    `| ${r.file} | ${r.country} | ${OUTCOME_TEXT[r.outcome]} | ${r.readRows}/${r.expectedRows} | ${w || r.refusedBefore || r.error || ""} | ${r.silentRows || ""} | ${r.questions.join(", ")} | ${r.balance} | ${r.nuances.join("; ")} |`,
  );
}
writeFileSync(join(outDir, "REPORT.md"), `${lines.join("\n")}\n`);
writeFileSync(join(outDir, "results.json"), prettyJson(working));
console.log(lines.slice(0, 14).join("\n"));
process.exit(0);
