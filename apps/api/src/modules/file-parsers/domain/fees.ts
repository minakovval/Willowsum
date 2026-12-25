import { Decimal, isCurrencyCode } from "@willowsum/domain-kernel";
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
 * side says «net» leaves the basis unknown; so does a name with a word that may or may not say net (#2310). Else:
 * balances in the file that could not be checked (a total row, a row without its balance) leave the basis unknown
 * (#2270); a file without balances is read as `excluded` (2026-11-19).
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
/** The words of an amount's one-word name, in the languages of the statements read. */
const AMOUNT_WORDS =
  "(?:amount|amt|betrag|credit|debit|total|value|importe|importo|monto|montant|valor|kwota|summe|suma|sum)";
/**
 * «Net amount» written as one word, the net first or last: `NETAMOUNT`, German «Nettobetrag», `IMPORTENETO`,
 * `NETCREDITAMOUNT` — built from a closed list of amount words, so «Network» is not one. A currency code may end it.
 */
const NET_COMPOUND = new RegExp(`^(?:net(?:t?o)?${AMOUNT_WORDS}+|${AMOUNT_WORDS}+net(?:t?o)?)([a-z]{3})?$`);
/**
 * A word that looks net: it starts with «net» or ends with «neto», «netto», «neta», «netta», «nette»; or it ends with
 * «net», or has «neto», «netto» or «net» before an amount word inside (`TOTALNETAMOUNT`, `GESAMTNETTOBETRAG`) — these
 * last ones not after the letters of «Internet», «magnet», «cabinet» and the like. #2375: also «net» right after an
 * amount word, whatever follows it (`TOTALNETSALES`, `AMOUNTNETFEES`), and `SUBNETAMOUNT`.
 */
const LOOKS_NET = new RegExp(
  `^net|net(?:o|to|a|ta|te)$|(?<!inter|intra|extra|ether|mag|pla|cabi|kabi|sub)net(?:t?o|${AMOUNT_WORDS}|$)` +
    `|${AMOUNT_WORDS}net(?!work|bank|flix)|^subnet${AMOUNT_WORDS}`,
);
/** Ordinary words that look net: a word starting with one of these, or one of the whole words. */
const ORDINARY =
  /^(?:network|netbank|netflix|netherlands|netting|netz|neteller|nettoyage|(?:planeta|moneta|magneto)$)/;

/** Whether a word, or what follows an ordinary word it starts with (`NETZNETTOBETRAG`), looks net. */
function looksNet(word: string): boolean {
  const ordinary = ORDINARY.exec(word);
  return LOOKS_NET.test(ordinary ? word.slice(ordinary[0].length) : word);
}

const isCurrencyWord = (word: string) => isCurrencyCode(word.toUpperCase());

function isNetCompound(word: string): boolean {
  const match = NET_COMPOUND.exec(word);
  return match !== null && (match[1] === undefined || isCurrencyWord(match[1]));
}

/**
 * Whether a header says the amount is net: «Net Amount», `NET_CREDIT_AMOUNT`, `NetAmount`, `IMPORTENETO`, «Чиста сума»
 * — not «Network». Null — cannot tell (#2310): a word of the name, as written or without a currency code at its end
 * (`SALDONETOUSD`), looks net, and the name is not a known net one.
 */
function saysNet(header: string): boolean | null {
  const words = header
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean);
  if (
    words.some((w) => NET_WORDS.has(w) || isNetCompound(w)) ||
    (words.includes("чиста") && words.includes("сума"))
  )
    return true;
  const bare = (w: string) => (isCurrencyWord(w.slice(-3)) ? w.slice(0, -3) : w);
  return words.some((w) => looksNet(w) || looksNet(bare(w))) ? null : false;
}

/**
 * The header says the fee is in the amount: «Сума в валюті картки» on the amount column, or «net» on the column the
 * amounts are read from — of a debit and credit pair, on every side. Null — the header does not tell for the whole file:
 * one side of the pair says «net» and the other does not, or a name cannot be told either way.
 */
function headerIncludes({ columns, sign }: Pick<StatementAnalysis, "columns" | "sign">): boolean | null {
  const amount = columns.find((c) => c.role.chosen.value === "amount");
  if (amount?.header && CARD_AMOUNT.test(amount.header.toLowerCase())) return true;
  const roles = sign?.chosen.value === "debit-credit" ? ["debit", "credit"] : ["amount"];
  const sides = columns
    .filter((c) => roles.includes(c.role.chosen.value))
    .map((c) => saysNet(c.header ?? ""));
  if (sides.every((side) => side === false)) return false;
  return sides.every((side) => side === true) ? true : null;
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
    broken: balances.some((c) => c.status === "mismatch"),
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
    if (printed.verified && !printed.broken && header) return { basis: "included", by: "header" };
    return { basis: null, by: "balances" };
  }
  if (header) return { basis: "included", by: "header" };
  // Taking the fee off an amount that says «net», or may say it, would take it off twice: never guessed.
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
