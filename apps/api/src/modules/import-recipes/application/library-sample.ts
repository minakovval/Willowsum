import { Decimal } from "@willowsum/domain-kernel";
import type { ReadOptions, StatementOptions, StatementParse } from "../../file-parsers/index.ts";
import type { LibraryFile } from "../domain/index.ts";
import { readOptionsOf, rulesOf } from "./validate.ts";
import type { Recipe } from "../domain/index.ts";

/**
 * Reading a sample with a library template (IMP-10@PoC FR 8, FR 9): a developer's check and the CI regression. The
 * parser is the isolated parse worker (`isolatedStatementParser`) behind a port; nothing here stores or logs a cell of
 * the sample — samples are synthetic or de-identified files in the repository, and the report goes to the caller only.
 */
export interface SampleParser {
  parse(bytes: Uint8Array, options: ReadOptions, statement: StatementOptions): Promise<StatementParse>;
}

/** FR 8: «перші 50 рядків». */
export const SAMPLE_PREVIEW_ROWS = 50;

export interface SampleRowView {
  readonly row: number;
  readonly date: string | null;
  readonly amount: string | null;
  readonly currency: string | null;
  readonly flags: readonly string[];
}

export interface SampleReport {
  readonly fingerprint: {
    readonly template: string;
    readonly sample: string | null;
    readonly matches: boolean;
  };
  /** 1 for the same format; else the share of the recipe's expected headers the sample still has; null — no header is expected. */
  readonly similarity: number | null;
  readonly warnings: readonly { readonly code: string; readonly path: string }[];
  /** Rows by state: «ok», «flagged» (the engine asks the user), «filtered» (left out by the recipe). */
  readonly rowStates: { readonly ok: number; readonly flagged: number; readonly filtered: number };
  /** The statement is one table: its first 50 rows. */
  readonly tables: readonly { readonly rows: readonly SampleRowView[]; readonly rowCount: number }[];
  readonly events: StatementParse["events"]["events"];
}

export async function readSample(
  parser: SampleParser,
  file: Pick<LibraryFile, "fingerprint" | "recipe">,
  bytes: Uint8Array,
): Promise<SampleReport> {
  const recipe = file.recipe as Recipe;
  const parsed = await parser.parse(bytes, readOptionsOf(recipe), {
    rules: rulesOf(recipe, file.fingerprint),
  });
  const sample = parsed.reading.format?.fingerprint ?? null;
  const matches = sample === file.fingerprint;
  const warnings = parsed.recipe?.warnings ?? [];
  const expected = (recipe.columns ?? []).filter((c) => c.header !== undefined).length;
  const mismatched = warnings.filter((w) => w.code === "header-mismatch").length;
  const similarity = matches
    ? 1
    : expected === 0
      ? null
      : Math.round(((expected - mismatched) / expected) * 100) / 100;
  const events = parsed.events.events;
  const flagged = events.filter((e) => e.flags.length > 0).length;
  return {
    fingerprint: { template: file.fingerprint, sample, matches },
    similarity,
    warnings,
    rowStates: { ok: events.length - flagged, flagged, filtered: parsed.recipe?.notes.length ?? 0 },
    tables: [
      {
        rowCount: events.length,
        rows: events.slice(0, SAMPLE_PREVIEW_ROWS).map((e) => ({
          row: e.row,
          date: e.date,
          amount: e.legs[0]?.amount ?? null,
          currency: e.legs[0]?.currency ?? e.currency,
          flags: e.flags,
        })),
      },
    ],
    events,
  };
}

/** What a sample's rows must read as: the row of the file, the date, the signed amount and the currency. */
export interface ExpectedSample {
  readonly rows: readonly {
    readonly row: number;
    readonly date: string;
    readonly amount: string;
    readonly currency: string;
  }[];
}

export type RegressionKind =
  "fingerprint" | "date" | "amount" | "sign" | "currency" | "missing-row" | "extra-row" | "refused";

export interface RegressionProblem {
  readonly kind: RegressionKind;
  /** The row of the file (0 — the file). */
  readonly row: number;
  /** FR 9: a wrong sum, date, sign or currency (or a lost or invented row) the engine did not flag. */
  readonly silent: boolean;
}

export interface RegressionResult {
  readonly problems: readonly RegressionProblem[];
  /** The count the build fails on (FR 9: 0). */
  readonly silent: number;
}

/**
 * The amounts compared by value, exact decimals: «350» (an Excel number cell) and «350.00» (the sample's truth) are one
 * amount; text that is no number never equals anything.
 */
function sameAmount(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  try {
    return new Decimal(a).equals(new Decimal(b));
  } catch {
    return false;
  }
}
const negated = (amount: string): string => (amount.startsWith("-") ? amount.slice(1) : `-${amount}`);

/**
 * FR 9: the sample read by the template against what it must read as. A difference the engine flags on the row is not
 * silent (the user is asked); an unflagged one — a wrong amount, date, sign or currency, a row lost or invented — is,
 * and so is a fingerprint that no longer matches the sample (the template would never be picked for its own format).
 */
export async function regressSample(
  parser: SampleParser,
  file: Pick<LibraryFile, "fingerprint" | "recipe">,
  bytes: Uint8Array,
  expected: ExpectedSample,
): Promise<RegressionResult> {
  let report: SampleReport;
  try {
    report = await readSample(parser, file, bytes);
  } catch {
    return { problems: [{ kind: "refused", row: 0, silent: true }], silent: 1 };
  }
  const problems: RegressionProblem[] = [];
  if (!report.fingerprint.matches) problems.push({ kind: "fingerprint", row: 0, silent: true });
  const byRow = new Map(report.events.map((e) => [e.row, e]));
  const wanted = new Set(expected.rows.map((r) => r.row));
  for (const want of expected.rows) {
    const event = byRow.get(want.row);
    if (!event) {
      problems.push({ kind: "missing-row", row: want.row, silent: true });
      continue;
    }
    const silent = event.flags.length === 0;
    const leg = event.legs[0];
    if (event.date !== want.date) problems.push({ kind: "date", row: want.row, silent });
    if (!sameAmount(leg?.amount, want.amount))
      problems.push({
        kind: sameAmount(leg?.amount, negated(want.amount)) ? "sign" : "amount",
        row: want.row,
        silent,
      });
    if ((leg?.currency ?? event.currency) !== want.currency)
      problems.push({ kind: "currency", row: want.row, silent });
  }
  for (const event of report.events)
    if (!wanted.has(event.row))
      problems.push({ kind: "extra-row", row: event.row, silent: event.flags.length === 0 });
  return { problems, silent: problems.filter((p) => p.silent).length };
}
