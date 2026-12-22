import { Decimal } from "@willowsum/domain-kernel";
import type { StatementAnalysis } from "./analysis.ts";
import { checkControls } from "./checks.ts";
import type { StatementEvent, StatementEvents } from "./events.ts";
import type { DeclaredFigures } from "./figures.ts";

/**
 * IMP-02@PoC FR 5 (#698 owner report): whether a row's amount already includes its fee. monobank's «Сума в валюті
 * картки» is the card's movement with the fee in it (−21 840 = 412,50 EUR × rate + 840 fee); a bank may print the
 * operation without its fee instead (the reading of the 2026-11-19 decision). Decided for the whole file, from the
 * strongest evidence: the statement's balances (chain or opening + rows = closing) agree with the amounts as printed —
 * `included`; or only with the fees taken off — `excluded`. Where the balances break somewhere (neither reading
 * verifies), the unbroken links decide: the links of the rows with a fee hold under one reading and under no other.
 * Where they do not tell (no fee row on an unbroken link, or links holding under both), the basis is unknown: the rows
 * with a fee are flagged `fee-basis-unknown` and never written by a guess (#703 round 1, a fee taken off twice); only
 * where both readings verify (no break; the fee rows on no link) may the amount header still tell.
 * Where the balances do not decide because there is nothing to check them by, the amount header tells — `included` for
 * «Сума в валюті картки» and for a header that says «net» (#2270, `saysNet`). A debit and credit pair where only one
 * side says «net» leaves the basis unknown. Else: balances in the file that could not
 * be checked (a total row, a row without its balance) leave the basis unknown (#2270); a file without balances is read
 * as `excluded` (2026-11-19).
 * Null — no row has a fee. Pure.
 */
export type FeeBasis = "included" | "excluded";
export interface FeeReading {
  /** Null — neither the balances nor the header tell (the rows with a fee are flagged). */
  readonly basis: FeeBasis | null;
  readonly by: "balances" | "header" | "default";
}

const CARD_AMOUNT = /валют[іи] картки/;
/** Whole words that say «net». */
const NET_WORDS = new Set(["net", "neto", "netto", "нетто"]);
/** «Net amount» written as one word: `NETAMOUNT`, German «Nettobetrag» — a closed list, so «Network» is not one. */
const NET_COMPOUND = /^net(?:t?o)?(?:amount|amt|betrag|credit|debit|total|value)$/;

/** Whether a header says the amount is net: «Net Amount», `NET_CREDIT_AMOUNT`, `NetAmount`, «Чиста сума» — not «Network». */
function saysNet(header: string): boolean {
  const words = header
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
  return (
    words.some((w) => NET_WORDS.has(w) || NET_COMPOUND.test(w)) ||
    (words.includes("чиста") && words.includes("сума"))
  );
}

/**
 * The header says the fee is in the amount: «Сума в валюті картки» on the amount column, or «net» on the column the
 * amounts are read from — of a debit and credit pair, on every side. Null — one side of the pair says «net» and the
 * other does not: the header does not tell for the whole file.
 */
function headerIncludes({ columns, sign }: Pick<StatementAnalysis, "columns" | "sign">): boolean | null {
  const amount = columns.find((c) => c.role.chosen.value === "amount");
  if (amount?.header && CARD_AMOUNT.test(amount.header.toLowerCase())) return true;
  const roles = sign?.chosen.value === "debit-credit" ? ["debit", "credit"] : ["amount"];
  const sides = columns.filter((c) => roles.includes(c.role.chosen.value));
  const net = sides.filter((c) => saysNet(c.header ?? "")).length;
  if (net === 0) return false;
  return net === sides.length ? true : null;
}

/** The rows as the account moves under `excluded`: each fee taken off its amount. */
export function feesTaken(statement: StatementEvents): StatementEvents {
  return {
    ...statement,
    events: statement.events.map((e): StatementEvent => {
      const leg = e.legs[0];
      if (!e.fee || !leg || e.legs.length !== 1) return e;
      return { ...e, legs: [{ ...leg, amount: new Decimal(leg.amount).minus(e.fee.amount).toFixed() }] };
    }),
  };
}

const BALANCE_CHECKS = new Set(["balance-chain", "balance-equation"]);
/** What the balances say of the rows read one way: whether they verify, whether there are any, and the linked fee rows. */
function evidence(figures: DeclaredFigures, statement: StatementEvents, feeRows: ReadonlySet<number>) {
  const result = checkControls(figures, statement);
  const balances = result.checks.filter((c) => BALANCE_CHECKS.has(c.kind));
  return {
    verified: balances.some((c) => c.status === "verified"),
    checked: balances.some((c) => c.status !== "not-checked"),
    linked: [...feeRows].filter((row) => result.chainRows.has(row)).length,
  };
}

export function readFeeBasis(
  statement: StatementEvents,
  figures: DeclaredFigures,
  analysis: Pick<StatementAnalysis, "columns" | "sign">,
): FeeReading | null {
  if (!statement.events.some((e) => e.fee !== null)) return null;
  const feeRows = new Set(statement.events.filter((e) => e.fee !== null).map((e) => e.row));
  const printed = evidence(figures, statement, feeRows);
  const taken = evidence(figures, feesTaken(statement), feeRows);
  if (printed.verified !== taken.verified)
    return { basis: printed.verified ? "included" : "excluded", by: "balances" };
  const header = headerIncludes(analysis);
  if (printed.checked || taken.checked) {
    // The balances are there and neither reading alone verifies: the unbroken links decide.
    if (printed.linked > 0 && taken.linked === 0) return { basis: "included", by: "balances" };
    if (taken.linked > 0 && printed.linked === 0) return { basis: "excluded", by: "balances" };
    // Both verify (the only fee rows sit where no link reaches): the header may still tell. A real break never guesses.
    if (printed.verified && header) return { basis: "included", by: "header" };
    return { basis: null, by: "balances" };
  }
  if (header) return { basis: "included", by: "header" };
  // Taking the fee off a side that says «net» would take it off twice; the other side does not say it: never guessed.
  if (header === null) return { basis: null, by: "header" };
  // #2270: a balance read on a row or declared, yet nothing checked — the default would be a guess.
  const balances =
    figures.opening !== null || figures.closing !== null || statement.events.some((e) => e.balance !== null);
  if (balances) return { basis: null, by: "balances" };
  return { basis: "excluded", by: "default" };
}

/** Each row with a fee marked by the file's reading; with no reading, flagged `fee-basis-unknown`. */
export function withFeeBasis(statement: StatementEvents, reading: FeeReading | null): StatementEvents {
  if (reading === null) return statement;
  const basis = reading.basis;
  return {
    ...statement,
    events: statement.events.map((e): StatementEvent => {
      if (!e.fee) return e;
      if (basis === null)
        return e.flags.includes("fee-basis-unknown") ? e : { ...e, flags: [...e.flags, "fee-basis-unknown"] };
      return { ...e, feeIncluded: basis === "included" };
    }),
  };
}
