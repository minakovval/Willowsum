import type { Role, StatementAnalysis } from "./analysis.ts";
import { readCardDebt } from "./card-debt.ts";
import { checkControls } from "./checks.ts";
import { readEvents, type StatementOptions } from "./events.ts";
import { feesTaken, readFeeBasis, withFeeBasis } from "./fees.ts";
import { readFigures } from "./figures.ts";
import {
  isAmbiguousInteger,
  numberCell,
  readNumber,
  takesThreeDecimals,
  type DecimalSeparator,
} from "./values.ts";

/**
 * IMP-05@PoC FR 7, IMP-02 FR 13 (#2278): «-1,234» is one and a quarter or a thousand where a currency has three
 * decimals. One decimal mark is chosen for the whole file, and a balance column alone can prove the dot
 * («5598.766»), which turns every such amount into thousands. Where the amounts themselves never use that mark, the
 * other reading of them is tried against the statement's balances:
 * - only the other one agrees — the amounts are read with it (`amountDecimal`);
 * - the chosen one alone agrees — nothing changes;
 * - neither, both, or no balances to agree with — the amounts are asked about (`ambiguous-integer`), and a fee of the
 *   same form, which no question covers, is not taken (`unprovenDecimal`).
 * One other reading of the amounts only: no search over readings.
 */

const AMOUNT_ROLES = ["amount", "debit", "credit", "fee"] as const;

export function settleAmountDecimal(
  rows: readonly (readonly string[])[],
  headerRow: number | null,
  firstRow: number,
  analysis: StatementAnalysis,
  options: StatementOptions,
  accountKind: Parameters<typeof readCardDebt>[2],
  /** The rows left out of the table (the statement's figures). */
  labelled: ReadonlySet<number>,
  /** The account key of each row in a file with several: the rows are lent currencies as the final reading does. */
  accounts: ReadonlyMap<number, string>,
): StatementAnalysis {
  const numbers = analysis.numbers;
  // A file that is already asked about stays as it is.
  if (!numbers || numbers.flags.some((f) => f === "ambiguous-integer" || f === "decimal-assumed"))
    return analysis;
  const chosen = numbers.chosen.value.decimalSeparator;
  const other: DecimalSeparator = chosen === "." ? "," : ".";
  const columns = analysis.columns
    .filter((c) => (AMOUNT_ROLES as readonly Role[]).includes(c.role.chosen.value))
    .map((c) => c.column);
  const from = headerRow === null ? firstRow : headerRow + 1;
  let candidates = 0;
  let cells = 0;
  for (let i = from; i < rows.length; i++) {
    if (labelled.has(i)) continue;
    for (const column of columns) {
      const n = numberCell(rows[i]![column - 1] ?? "");
      if (!n) continue;
      const read = readNumber(n, chosen);
      // The amounts themselves use the chosen mark, or read with it only: it is proved by them.
      if (read && (n.body.includes(chosen) || readNumber(n, other) === null)) return analysis;
      cells += 1;
      if (isAmbiguousInteger(n) && n.body.includes(other)) candidates += 1;
    }
  }
  if (candidates === 0) return analysis;

  const judge = (reading: StatementAnalysis) => {
    // `labelled` holds every figure line above a second table's header: they stay figures here too.
    const { figures, exclude } = readFigures(rows, headerRow, firstRow, reading, labelled);
    const left = new Set([...labelled, ...exclude]);
    const read = readEvents(rows, headerRow, firstRow, reading, options, left, accounts);
    const card = readCardDebt(read, figures, accountKind);
    const fees = readFeeBasis(card.events, card.figures, reading);
    const events = withFeeBasis(card.events, fees);
    const { checks } = checkControls(card.figures, fees?.basis === "excluded" ? feesTaken(events) : events);
    const balances = checks.filter((c) =>
      ["opening-balance", "closing-balance", "balance-equation", "balance-chain"].includes(c.kind),
    );
    const verified = (kind: string) => balances.some((c) => c.kind === kind && c.status === "verified");
    return {
      // The equation alone proves something only against two printed balances: derived ones satisfy it by themselves.
      agrees:
        balances.every((c) => c.status !== "mismatch") &&
        (verified("balance-chain") ||
          verified("opening-balance") ||
          (verified("balance-equation") && figures.opening !== null && figures.closing !== null)),
      unreadable: read.events.filter((e) => e.legs.length === 0).length,
      fraction: read.events.some((e) => takesThreeDecimals(e.currency)),
    };
  };
  const first = judge(analysis);
  // No row of a currency that has three decimals: there is no second reading.
  if (!first.fraction) return analysis;
  const second = judge({ ...analysis, amountDecimal: other });
  const firstAgrees = first.agrees;
  const secondAgrees = second.agrees && second.unreadable <= first.unreadable;
  if (firstAgrees && !secondAgrees) return analysis;
  if (secondAgrees && !firstAgrees) return { ...analysis, amountDecimal: other };
  return {
    ...analysis,
    unprovenDecimal: other,
    numbers: {
      ...numbers,
      flags: [...numbers.flags, "ambiguous-integer"],
      evidence: [...numbers.evidence, { code: "ambiguous-integers", count: candidates, of: cells }],
    },
  };
}
