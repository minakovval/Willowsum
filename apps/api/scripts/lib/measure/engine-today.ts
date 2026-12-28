/**
 * Today's engine behind the neutral interface (ENG-12@engine FR 9, FR 13): the upload check, the isolated statement
 * parse and the rows the import would refuse to write, with the table of what each of its marks is about.
 *
 * Today's engine has no card: 0 questions count as «none», 1 as «one-tap», more as «several»; it never opens «Правила
 * розбору». A question is a mark that is about some property: one for a mark of the whole file, one for each such mark of
 * each row, and one for all the unconfirmed signs together (the sign of a file is answered once).
 */
// The in-process reader, for this measure of invented files only: the product reads in an isolated worker (#607).
import { parseStatement } from "../../../src/modules/file-parsers/application/index.ts";
import { isolatedStatementParser, type StatementParser } from "../../../src/modules/file-parsers/index.ts";
import { inspectFile, isolatedInspector } from "../../../src/modules/file-storage/adapters/index.ts";
import { FileRejectedError, PARSE_CEILINGS } from "../../../src/modules/file-storage/index.ts";
import { fileRows } from "../../../src/modules/import-sessions/application/apply.ts";
import { readsAsStatement } from "../../../src/modules/import-sessions/application/parse.ts";
import type { FilePlan } from "../../../src/modules/import-sessions/application/review.ts";
import type { BalanceState, Engine, Outcome, Property, Reading } from "./reading.ts";

/**
 * The properties each mark or question of today's engine is about. A mark not listed, or listed with none, covers
 * nothing. `row:` — a flag of the row; `issue:` — the row the import shows as not written; `file:` — the whole file.
 */
export const MARK_COVERS: Readonly<Record<string, readonly Property[]>> = {
  "row:currency-not-in-account": ["currency"],
  "row:currency-ambiguous": ["currency"],
  "row:currency-unknown": ["currency"],
  "row:currency-withdrawn": ["currency"],
  "row:currency-missing": ["currency"],
  "row:precision-exceeds-currency": ["amount", "currency"],
  "row:rate-mismatch": ["amount"],
  "row:rate-inverted": ["amount"],
  "row:sign-unclear": ["sign"],
  "row:sign-unconfirmed": ["sign"],
  "row:amount-unreadable": ["amount", "sign"],
  // The debited amount includes the fee, so an unread or undecided fee leaves the amount of the row open.
  "row:fee-unreadable": ["amount"],
  "row:fee-basis-unknown": ["amount"],
  "row:date-unreadable": ["date"],
  "row:date-empty": ["date"],
  "row:year-implausible": ["date"],
  // The import shows this flag to nobody: a wrong conversion stays silent.
  "row:calendar-converted": [],
  "row:calendar-hijri": ["date"],
  "row:calendar-ambiguous": ["date"],
  "row:not-cash-movement": ["extra"],
  "row:text-cut": ["text"],
  "row:clarify-amount": ["amount"],
  // A row not written cannot enter the books as an invented operation; its other fields stay as open as the issue says.
  "issue:no-date": ["date", "extra"],
  "issue:no-amount": ["amount", "sign", "extra"],
  "issue:no-date-amount": ["date", "amount", "sign", "extra"],
  "issue:unreadable": ["amount", "extra"],
  // Only the currency: the measure withholds the account's, the product lends it and writes the row.
  "issue:currency": ["currency"],
  "issue:fee": ["amount", "extra"],
  "issue:too-precise": ["amount", "extra"],
  "file:date-order": ["date"],
  "file:card-sign": ["sign"],
  "file:accounts": ["account"],
  "file:foreign-account": ["account"],
  "file:checksum-mismatch": ["missing", "extra"],
  "file:no-transactions": ["missing"],
  "file:balance-not-checked": [],
  "file:formula-cells": [],
  "file:hidden-sheets": [],
};

export const coversOf = (marks: readonly string[]): Property[] => [
  ...new Set(marks.flatMap((m) => MARK_COVERS[m] ?? [])),
];

/** The marks that ask because the file proves no answer, not because something is unreadable or missing (FR 4). */
const UNPROVEN_MARKS: ReadonlySet<string> = new Set([
  "row:sign-unclear",
  "row:sign-unconfirmed",
  "row:clarify-amount",
  "row:calendar-ambiguous",
  "row:currency-ambiguous",
  "row:fee-basis-unknown",
  "file:date-order",
  "file:card-sign",
]);

/** The properties open for lack of proof alone: none that another mark is about too. */
export function unprovenOf(marks: readonly string[]): Property[] {
  const other = new Set(coversOf(marks.filter((m) => !UNPROVEN_MARKS.has(m))));
  return coversOf(marks.filter((m) => UNPROVEN_MARKS.has(m))).filter((p) => !other.has(p));
}

export function outcomeOf(fileMarks: readonly string[], rowMarks: readonly (readonly string[])[]): Outcome {
  const asks = (mark: string): boolean => coversOf([mark]).length > 0;
  const sign = "row:sign-unconfirmed";
  const questions =
    fileMarks.filter(asks).length +
    rowMarks.reduce((n, row) => n + new Set(row.filter((m) => m !== sign && asks(m))).size, 0) +
    (rowMarks.some((row) => row.includes(sign)) ? 1 : 0);
  return questions === 0 ? "none" : questions === 1 ? "one-tap" : "several";
}

/** The product's own balance checks (IMP-05): a verified total or period alone verifies no balance. */
function balanceOf(
  controls: Awaited<ReturnType<StatementParser["parse"]>>["checks"]["controls"],
): BalanceState {
  const balances = controls.filter((c) => /balance/.test(c.kind));
  if (balances.some((c) => c.status === "mismatch")) return "unverified";
  if (balances.some((c) => c.status === "verified")) return "verified";
  return balances.some((c) => c.declared !== null || c.computed !== null) ? "unverified" : "no-balances";
}

const NO_ANSWERS: FilePlan = {
  fileId: "",
  balance: null,
  excluded: [],
  flipped: [],
  forced: [],
  readings: [],
  dateOrder: null,
};
export const NOT_READ: Reading = {
  read: false,
  operations: [],
  covers: [],
  outcome: "none",
  balance: "no-balances",
  balancesAgree: false,
  offered: null,
};

type Parsed = Awaited<ReturnType<StatementParser["parse"]>>;

/** A parsed statement as the measure's reading: what the import would show of it, mark by mark. */
export function todayReading(parsed: Parsed): Reading {
  const { checks } = parsed;
  const events = parsed.events.events;
  const issues = new Map(
    fileRows(events, NO_ANSWERS, { accountCurrency: null, checks }).issues.map((i) => [
      i.row,
      `issue:${i.detail !== undefined && i.detail !== "fee-basis" ? i.detail : i.issue}`,
    ]),
  );
  const unconfirmed = new Set(checks.signs.unconfirmed);
  const amountAsked = new Set(checks.clarifications.flatMap((c) => (c.kind === "amount" ? [c.row] : [])));
  const fileMarks = [
    ...checks.flags.map((f) => `file:${f.code}`),
    ...(checks.clarifications.some((c) => c.kind === "date-order") ? ["file:date-order"] : []),
    ...(checks.accounts !== undefined ? ["file:accounts"] : []),
  ];
  const rowMarks = events.map((e) => {
    const issue = issues.get(e.row);
    return [
      ...e.flags.map((f) => `row:${f}`),
      ...(unconfirmed.has(e.row) ? ["row:sign-unconfirmed"] : []),
      ...(amountAsked.has(e.row) ? ["row:clarify-amount"] : []),
      ...(issue === undefined ? [] : [issue]),
    ];
  });
  return {
    read: true,
    covers: coversOf(fileMarks),
    unproven: unprovenOf(fileMarks),
    outcome: outcomeOf(fileMarks, rowMarks),
    balance: balanceOf(checks.controls),
    // Today's «verified» is already no more than this: a passed balance check and no failed one.
    balancesAgree: balanceOf(checks.controls) === "verified",
    // Today's engine offers no ordered readings.
    offered: null,
    operations: events.map((e, i) => ({
      date: e.date,
      amount: e.legs[0]?.amount ?? null,
      currency: e.currency ?? e.legs[0]?.currency ?? null,
      account: e.account ?? null,
      description: e.description ?? "",
      declined: e.bankStatus === "failed",
      covers: coversOf(rowMarks[i]!),
      unproven: unprovenOf(rowMarks[i]!),
    })),
  };
}

export function todayEngine(
  parser: Pick<StatementParser, "parse"> = isolatedStatementParser(),
  inspector: Pick<ReturnType<typeof isolatedInspector>, "inspect"> = isolatedInspector(),
): Engine {
  let checked: Promise<unknown> | undefined;
  return {
    name: "today",
    async read(bytes, input) {
      // A broken check worker answers CORRUPTED for every file: a plain CSV it must take stops the measure instead.
      await (checked ??= inspector.inspect(new TextEncoder().encode("a,b\n1,2\n")));
      let format: string;
      try {
        ({ format } = await inspector.inspect(bytes));
      } catch (error) {
        if (error instanceof FileRejectedError) return NOT_READ;
        throw error;
      }
      if (!readsAsStatement(format as Parameters<typeof readsAsStatement>[0])) return NOT_READ;
      let parsed: Awaited<ReturnType<StatementParser["parse"]>>;
      try {
        parsed = await parser.parse(
          bytes,
          {},
          {
            // Only the chosen account's kind: no currency, and «several currencies» so that today's engine holds the
            // file against none (it has no way to take a kind alone).
            ...(input.accountKind === null
              ? {}
              : { account: { currencies: [], multiCurrency: true, kind: input.accountKind } }),
            today: input.uploadDate,
          },
        );
      } catch {
        return NOT_READ;
      }
      return todayReading(parsed);
    },
  };
}

/** The upload check without its worker. A failure of the check is a refusal, as its worker answers it. */
export function inProcessInspector(): Pick<ReturnType<typeof isolatedInspector>, "inspect"> {
  return {
    inspect: async (bytes) => {
      try {
        return await inspectFile(Buffer.from(bytes), PARSE_CEILINGS);
      } catch (error) {
        if (error instanceof FileRejectedError) throw error;
        throw new FileRejectedError("CORRUPTED");
      }
    },
  };
}

/**
 * The same engine without the isolated workers, for the many reads of the gate (transformations and damaged files). A
 * failure of the check is a refusal, as its worker answers it.
 */
export function inProcessEngine(): Engine {
  return todayEngine(
    { parse: async (bytes, options, statement) => parseStatement(new Uint8Array(bytes), options, statement) },
    inProcessInspector(),
  );
}
