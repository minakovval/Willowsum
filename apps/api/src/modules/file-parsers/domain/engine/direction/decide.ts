// The direction of the operations of one table (ENG-03 FR 3, FR 5, FR 6): one rule per table. It is proven only by an
// evidential balance chain, by opening and closing balances, or given by the person. Column names, marks, words and the
// minus itself only order the variants. In doubt a row has no direction and says why: an amount is never signed by a
// guess. Every pass is linear in the rows.
import { AMOUNT_MAX_INTEGER_DIGITS, AMOUNT_MAX_SCALE, Decimal, DomainError } from "@willowsum/domain-kernel";

import { checkBalanceChain, type BalanceMeaning } from "../facts/checks.ts";
import { makeRule, type Because, type Rule } from "../facts/rule.ts";
import { orderTies, type Tied } from "../facts/ties.ts";
import type { LedgerRecord } from "../ledger.ts";
import type { ParsedNumber } from "../numbers/parse.ts";
import { chainDoubts, rowOrder, type DateColumn } from "./chain.ts";
import { sideOfType } from "./type-words.ts";
import { sideOfHeader, sideOfWord, type Side, type WordSide } from "./words.ts";

/** A column with more distinct values than this is not read as operation types: the table is read by its signs. */
export const MAX_TYPE_VALUES = 50;
/** Opening and closing balances are tried against every choice of the types and of the rows: 4096 each at most. */
export const MAX_TYPES_BY_ENDS = 12;

export type { BalanceMeaning } from "../facts/checks.ts";

/** A table rule keeps or reverses what the file's marks suggest; a type or a row is `in` or `out`. */
export type DirectionChoice = "as-marked" | "reversed" | Side;

export type DirectionKind = "sign" | "columns" | "mark" | "type" | "balance";

export type DirectionMark =
  | "direction-open"
  /** «Перевірте: витрата чи дохід?» (FR 6). */
  | "check-side"
  /** «напрям не вказано» (FR 3). */
  | "direction-not-stated"
  | "unknown-word"
  | "two-values"
  | "negative-in-column";

export type FileDirectionMark = "one-direction";

/** A number cell as `parseNumber` and `valueOf` read it; `word` is the direction text around the number. */
export interface DirectionCell {
  readonly value: Decimal;
  readonly sign: ParsedNumber["sign"];
  readonly word: string | null;
}

export interface DirectionRow {
  /** One amount cell, or two for a pair of columns, in the order of `headers`. */
  readonly cells: readonly (DirectionCell | null)[];
  /** The cell of the column of types or marks, if the table has one. */
  readonly type: string | null;
  readonly balance: Decimal | null;
  /** Without a sign, where it leaves the account beside the amount (ENG-03 FR 8). */
  readonly fee?: Decimal | null;
  /** Where the balance column prints a running balance of each currency: that of this row. */
  readonly part?: string;
  /** The printed date and time, where a time of day is printed: rows of one moment may be linked in another order. */
  readonly moment?: string;
}

export interface DirectionInput {
  /** In file order: one record each, at most one per operation. */
  readonly rows: readonly DirectionRow[];
  /** The header of each amount column; two of them make a pair of columns. */
  readonly headers: readonly string[];
  readonly balanceMeans: BalanceMeaning | null;
  readonly opening: Decimal | null;
  readonly closing: Decimal | null;
  readonly headerContradicts: boolean;
  /** The sides of the headers where the caller reads them itself; else `sideOfHeader` of each. */
  readonly headerSides?: readonly (Side | null)[];
  /**
   * The person chose an account with money and nothing outside the figures speaks against a minus being an expense
   * (FR 5): one column of sums with both signs is then not asked about.
   */
  readonly signCloses?: boolean;
  /** Only the dates prove the order of the rows; without them the chain proves nothing. */
  readonly dateColumns: readonly DateColumn[];
  /** The other numeric columns, for the running total threshold. */
  readonly others: readonly (readonly (Decimal | null)[])[];
}

export interface RowDirection {
  readonly rule: Rule<DirectionChoice>;
  /** Signed: what comes in is positive. Null while the direction is open. */
  readonly amount: Decimal | null;
  readonly marks: readonly DirectionMark[];
  /** The amount without a sign; null when the row has no single amount. */
  readonly magnitude: Decimal | null;
  /** The side the file's marks suggest; null when they suggest none for this row. */
  readonly side: Side | null;
  readonly sign: ParsedNumber["sign"];
}

export interface TypeField {
  readonly value: string;
  /** The row shown with the question. */
  readonly example: number;
  readonly rule: Rule<DirectionChoice>;
}

export interface Direction {
  readonly kind: DirectionKind;
  /** The one rule of the table; null when each type value or row has its own. */
  readonly rule: Rule<DirectionChoice> | null;
  readonly types: readonly TypeField[];
  readonly rows: readonly RowDirection[];
  readonly marks: readonly FileDirectionMark[];
  /** A person must look at the rows before applying. */
  readonly review: boolean;
  /** Rows whose direction no balance link has checked: all of them without a chain that holds. */
  readonly unlinked: readonly number[];
  /** Every amount has one sign and there is no balance: an answer then marks the file (FR 5). */
  readonly oneSign: boolean;
}

export type DirectionErrorCode = "DIRECTION_INPUT_INVALID" | "DIRECTION_PROVEN" | "DIRECTION_NO_FIELD";

export class DirectionError extends DomainError {
  /** The record concerned; never a value of the file. */
  readonly at: number | null;

  constructor(code: DirectionErrorCode, at: number | null = null) {
    super(code, "The direction cannot be taken as given");
    this.at = at;
  }
}

/** A row before any rule: what the file suggests and what it leaves in doubt. */
interface Draft {
  readonly magnitude: Decimal | null;
  side: Side | null;
  readonly sign: ParsedNumber["sign"];
  readonly word: WordSide | "unknown" | null;
  readonly marks: DirectionMark[];
}

const other = (side: Side): Side => (side === "in" ? "out" : "in");
const isMinus = (sign: ParsedNumber["sign"]) => sign === "minus" || sign === "parentheses";
const ZERO = new Decimal("0");

/** The two amount columns: the column says the side; one filled with a nonzero value is the amount (FR 5). */
function columnDrafts(input: DirectionInput): Draft[] {
  const named = input.headerSides ?? input.headers.map(sideOfHeader);
  const first: Side = named[0] ?? (named[1] ? other(named[1]) : "out");
  const sides = [first, other(first)];
  const allMinus = sides.map((_, column) =>
    input.rows.every(({ cells }) => {
      const cell = cells[column];
      return !cell || cell.value.isZero() || cell.value.isNegative();
    }),
  );
  return input.rows.map(({ cells }) => {
    const filled = [0, 1].filter((column) => cells[column] && !cells[column].value.isZero());
    const base = { word: null, marks: [] as DirectionMark[] };
    if (filled.length === 2)
      return { ...base, magnitude: null, side: null, sign: null, marks: ["two-values"] };
    if (filled.length === 0) {
      // A zero has no direction to find; a row with no cell at all has no amount.
      return cells.some(Boolean)
        ? { ...base, magnitude: ZERO, side: "out", sign: null }
        : { ...base, magnitude: null, side: null, sign: null, marks: ["direction-not-stated"] };
    }
    const column = filled[0]!;
    const { value, sign } = cells[column]!;
    const draft: Draft = { ...base, magnitude: value.abs(), side: sides[column]!, sign };
    const word = cells[column]!.word?.trim();
    if (word && sideOfWord(word) !== draft.side) {
      draft.side = null;
      draft.marks.push("check-side");
    }
    if (value.isNegative()) {
      draft.marks.push("negative-in-column");
      // A debit column printed with minuses repeats itself; any other minus may reverse the row.
      if (draft.side !== "out" || !allMinus[column]) {
        draft.side = null;
        if (!draft.marks.includes("check-side")) draft.marks.push("check-side");
      }
    }
    return draft;
  });
}

/** The word of a row: the one beside the number, or a type column made of dictionary words. */
function wordOf(row: DirectionRow, typed: boolean): Draft["word"] {
  const texts = [row.cells[0]?.word, typed ? row.type : null].filter((text) => !!text?.trim());
  if (texts.length === 0) return null;
  const sides = new Set(texts.map((text) => sideOfWord(text!) ?? "unknown"));
  const [side] = sides;
  return sides.size === 1 ? side! : "unknown";
}

/** One amount column read with its words (FR 3) or, without any, by its sign. */
function singleDrafts(input: DirectionInput, words: readonly Draft["word"][]): Draft[] {
  const marked = words.some((word) => word === "in" || word === "out");
  const cells = input.rows.map((row) => row.cells[0] ?? null);
  // What a row says of its side: its word, else its own sign.
  const said = cells.map((cell, i): Side | null => {
    const word = words[i];
    if (word === "in" || word === "out") return word;
    if (word || !cell?.sign) return null;
    return isMinus(cell.sign) ? "out" : "in";
  });
  const indicated = new Set(said.filter((side) => side !== null));
  // Only what comes in is signed: an unsigned amount beside it is suggested as an expense. Without a balance only:
  // where one is printed, the two readings of the whole table stay as they are.
  const plusOnly =
    input.opening === null &&
    input.closing === null &&
    input.rows.every((row) => row.balance === null) &&
    cells.some((cell) => cell?.sign === "plus-sign") &&
    cells.every((cell) => !cell || (cell.sign !== "minus" && cell.sign !== "parentheses"));
  const [only] = indicated;
  const plainSide = indicated.size === 1 ? other(only!) : null;
  // A minus repeats a mark only when every row of that mark has it; otherwise it may reverse the row.
  const outs = cells.filter((cell, i) => words[i] === "out" && cell && !cell.value.isZero());
  const mixed =
    outs.some((cell) => cell!.value.isNegative()) && outs.some((cell) => !cell!.value.isNegative());
  return cells.map((cell, i) => {
    const word = words[i]!;
    const draft: Draft = {
      magnitude: cell ? cell.value.abs() : null,
      side: null,
      sign: cell?.sign ?? null,
      word,
      marks: [],
    };
    if (!cell) draft.marks.push("direction-not-stated");
    else if (word === "neutral") draft.marks.push("check-side");
    else if (word === "unknown") draft.marks.push("unknown-word");
    else if (!marked && plusOnly && cell.sign === null && !cell.value.isZero()) draft.side = "out";
    else if (!marked) draft.side = cell.value.isNegative() ? "out" : "in";
    else if (word === null) {
      draft.side = said[i] ?? plainSide;
      if (draft.side === null) draft.marks.push("direction-not-stated");
    } else {
      const clash = isMinus(cell.sign) ? word === "in" || mixed : cell.sign === "plus-sign" && word === "out";
      if (clash) draft.marks.push("check-side");
      else draft.side = word;
    }
    return draft;
  });
}

/**
 * What the type column says of a row, whatever the direction is read from (FR 6): a row the bank calls neutral, or whose
 * word is against its sign, its mark or its named column, is asked about.
 */
function checkTypeWords(input: DirectionInput, drafts: readonly Draft[]): void {
  const sides = input.headerSides ?? input.headers.map(sideOfHeader);
  const named = input.headers.length === 2 && sides.some((side) => side !== null);
  drafts.forEach((draft, i) => {
    const text = input.rows[i]!.type;
    const word = text === null ? null : sideOfWord(text);
    if (word === null || draft.magnitude === null) return;
    const cell = input.rows[i]!.cells[0];
    const against =
      input.headers.length === 2
        ? named && draft.side !== null && !draft.magnitude.isZero() && word !== draft.side
        : ((draft.word === "in" || draft.word === "out") && word !== draft.word) ||
          (word === "in" && !!cell?.value.isNegative()) ||
          (word === "out" && draft.sign === "plus-sign");
    if (word !== "neutral" && !against) return;
    draft.side = null;
    if (!draft.marks.includes("check-side")) draft.marks.push("check-side");
  });
}

interface Placed {
  /** The rows oldest first, as this placement takes them. */
  readonly sequence: readonly number[];
  /** -1 when the balance is read as the one before its operation: the same equations, run backwards. */
  readonly turn: 1 | -1;
}

/**
 * Every way the rows may run: oldest or newest first where the dates do not say, the balance after or before its
 * operation. A value is proven only when it is the same in all of them that hold (ENG-06 FR 3).
 */
function placements(input: DirectionInput): Placed[] {
  const order = rowOrder(input.dateColumns);
  const file = [...input.rows.keys()];
  const back = [...file].reverse();
  const sequences = order === "oldest-first" ? [file] : order === "newest-first" ? [back] : [file, back];
  return sequences.flatMap((sequence): Placed[] => [
    { sequence: grouped(input, sequence), turn: 1 },
    { sequence: grouped(input, [...sequence].reverse()), turn: -1 },
  ]);
}

const partOf = (input: DirectionInput, row: number): string => input.rows[row]!.part ?? "";

/** The rows of one part together, in the order given: a link never joins two parts. */
const grouped = (input: DirectionInput, sequence: readonly number[]): readonly number[] =>
  input.rows.every((row) => row.part === undefined)
    ? sequence
    : [...sequence].sort((a, b) => partOf(input, a).localeCompare(partOf(input, b)));

const timed = (input: DirectionInput): boolean => input.rows.some((row) => row.moment !== undefined);

/**
 * The rows of one moment in the order the balances follow (ENG-06 FR 3), for one sequence and one way of taking the
 * signs: a wrong reading is ordered by its own changes, never by another's. A row without a change there may move by its
 * amount either way.
 */
function tied(
  input: DirectionInput,
  placed: Placed,
  sequence: readonly number[],
  drafts: readonly Draft[],
  signed: readonly (Decimal | null)[] | null,
): Tied {
  if (!timed(input)) return { sequence, moved: new Set(), doubtful: new Set() };
  const shift = new Decimal(input.balanceMeans === "debt" ? "-1" : "1").times(String(placed.turn));
  return orderTies(sequence, (row) => {
    const { balance, fee, moment } = input.rows[row]!;
    const own = signed?.[row] ?? null;
    const size = drafts[row]!.magnitude;
    const ways = own ? [own] : !size ? [] : size.isZero() ? [size] : [size, size.negated()];
    const changes = fee ? ways.map((way) => way.minus(fee.times(shift))) : ways;
    return { moment, part: partOf(input, row), balance, changes };
  });
}

interface Links {
  links: number;
  readonly linkedAmounts: Decimal[];
}

const record = (index: number, amount: Decimal, balance: Decimal | null): LedgerRecord => ({
  index,
  class: "operation",
  reason: "date-and-amount",
  marks: [],
  date: null,
  continuationOf: null,
  amount,
  balance,
});

/** A wrong reading of the signs breaks at one of the first links: this many rows are tried before the whole table. */
const TRIED_FIRST = 64;

/**
 * Whether the first rows already break the chain. A link between two of them is the same link in the whole table, so a
 * break here is a break there. Only where every row has its change: a row without one may leave the chain unknown.
 */
function breaksEarly(
  input: DirectionInput,
  placed: Placed,
  changeOf: (row: number) => Decimal,
  drafts: readonly Draft[],
  signed: readonly (Decimal | null)[],
): boolean {
  const { sequence } = placed;
  if (sequence.length <= TRIED_FIRST) return false;
  const part = partOf(input, sequence[0]!);
  // Whole runs of one moment: the one the last tried row stands in, and the next, which may say where it ends.
  let end = TRIED_FIRST;
  for (let run = 0; run < 2 && timed(input); run++, end++) {
    const momentAt = (i: number) => input.rows[sequence[i]!]?.moment;
    while (end < sequence.length && momentAt(end) !== undefined && momentAt(end) === momentAt(end - 1)) end++;
  }
  const ordered = tied(input, placed, sequence.slice(0, end), drafts, signed).sequence;
  const rows = ordered.slice(0, TRIED_FIRST).filter((row) => partOf(input, row) === part);
  const records: LedgerRecord[] = [];
  for (const row of rows) records[row] = record(row, changeOf(row), input.rows[row]!.balance);
  return checkBalanceChain({ records }, { account: null, currency: null, records: rows }).state === "failed";
}

interface Walk {
  /** `holds`: every link is equal; `broken`: one is not; `unknown`: a link cannot be told. */
  readonly state: "holds" | "broken" | "unknown";
  /** By part. */
  readonly parts: ReadonlyMap<string, Links>;
  readonly unlinked: readonly number[];
  /** The rows as they were linked. */
  readonly sequence: readonly number[];
}

/**
 * The chain of one placement. `signed` gives each row's change of the balance, or null where no rule says it: such a
 * row, alone in its link, takes whichever sign the balances show, and that link tests nothing.
 */
function walk(
  input: DirectionInput,
  placed: Placed,
  signed: readonly (Decimal | null)[],
  drafts: readonly Draft[],
): Walk {
  // The sign of an expense in the printed balance: a fee moves it that way, beside its amount.
  const shift = new Decimal(input.balanceMeans === "debt" ? "-1" : "1").times(String(placed.turn));
  const feeOf = (row: number) => input.rows[row]!.fee?.times(shift) ?? ZERO;
  const changeOf = (row: number) => {
    const change = signed[row] ?? ZERO;
    return input.rows[row]!.fee ? change.minus(feeOf(row)) : change;
  };
  if (signed.every((change) => change !== null) && breaksEarly(input, placed, changeOf, drafts, signed)) {
    return { state: "broken", parts: new Map(), unlinked: [], sequence: placed.sequence };
  }
  const { sequence, moved, doubtful } = tied(input, placed, placed.sequence, drafts, signed);
  const records: LedgerRecord[] = [];
  let previous: Decimal | null = null;
  let since: number[] = [];
  let state: Walk["state"] = "holds";
  const parts = new Map<string, Links>();
  let own: Links | null = null;
  let part: string | null = null;
  const resolved: number[] = [];
  for (const row of sequence) {
    const { balance } = input.rows[row]!;
    if (partOf(input, row) !== part) {
      part = partOf(input, row);
      parts.set(part, (own = { links: 0, linkedAmounts: [] }));
      previous = null;
      since = [];
    }
    since.push(row);
    records.push(record(row, changeOf(row), balance));
    if (balance === null) continue;
    if (previous !== null) {
      const free = since.filter((i) => signed[i] === null);
      if (free.length === 0 && moved.has(row)) {
        // The order of these rows was taken from the balances: their links cannot be evidence for it.
      } else if (free.length === 0) {
        // A link of zeros only holds under every direction: it tests none.
        if (since.some((i) => !drafts[i]!.magnitude!.isZero())) own!.links++;
        for (const i of since) own!.linkedAmounts.push(drafts[i]!.magnitude!);
      } else if (since.length === 1 && drafts[row]!.magnitude) {
        const change = balance.minus(previous);
        // A resolved row agrees with its link by construction: the link has not checked it.
        resolved.push(row);
        if (change.plus(feeOf(row)).abs().equals(drafts[row]!.magnitude!))
          records[records.length - 1] = record(row, change, balance);
        else if (!doubtful.has(row)) state = "broken";
        else if (state !== "broken") state = "unknown";
      } else if (state !== "broken") state = "unknown";
    }
    previous = balance;
    since = [];
  }
  // `checkBalanceChain` takes records by their index, so they are laid out by row.
  const ledger: LedgerRecord[] = new Array(input.rows.length);
  for (const made of records) ledger[made.index] = made;
  const unlinked: number[] = [];
  for (const name of parts.keys()) {
    const check = checkBalanceChain(
      { records: ledger },
      {
        account: null,
        currency: null,
        records: sequence.filter((row) => partOf(input, row) === name),
      },
    );
    if (state !== "broken" && check.state === "failed") {
      // A break among rows whose order cannot be told proves nothing; any other one does.
      if (check.records.some((row) => !doubtful.has(row))) state = state === "holds" ? "broken" : state;
      else state = "unknown";
    }
    // A part that links nothing tells nothing of its own; the others are still checked.
    if (check.state === "impossible" && parts.size === 1) state = "unknown";
    for (const row of check.unlinked) unlinked.push(row);
  }
  return { state, parts, unlinked: [...unlinked, ...resolved], sequence };
}

/** Whether the thresholds let this chain prove (ENG-06 FR 4): with several parts, one of them by itself. */
function isEvidential(input: DirectionInput, drafts: readonly Draft[], walked: Walk): boolean {
  return [...walked.parts].some(([name, { links, linkedAmounts }]) => {
    const rows = [...input.rows.keys()].filter((row) => partOf(input, row) === name);
    const at = <T>(all: readonly T[]) => (walked.parts.size === 1 ? all : rows.map((row) => all[row]!));
    return (
      chainDoubts({
        links,
        linkedAmounts,
        balances: at(input.rows.map((row) => row.balance)),
        amounts: at(
          input.headers.length === 2
            ? drafts.map((draft) => draft.magnitude)
            : input.rows.map((row) => row.cells[0]?.value ?? null),
        ),
        others: input.others.map(at),
        headerContradicts: input.headerContradicts,
      }).length === 0
    );
  });
}

const hasChain = (input: DirectionInput): boolean =>
  input.rows.filter((row) => row.balance !== null).length > 1;

const isExact = (value: Decimal): boolean =>
  value.e < AMOUNT_MAX_INTEGER_DIGITS && value.decimalPlaces() <= AMOUNT_MAX_SCALE;

/** The sum the balance must move by from opening to closing, as money; null when the ends say nothing. */
function movement(input: DirectionInput, drafts: readonly Draft[]): Decimal | null {
  const { opening, closing, balanceMeans } = input;
  if (!opening || !closing || !balanceMeans || input.headerContradicts) return null;
  if (!isExact(opening) || !isExact(closing)) return null;
  // One amount missing or too long to add exactly, and no sum tells anything.
  if (!drafts.every((draft) => draft.magnitude && isExact(draft.magnitude))) return null;
  const change = closing.minus(opening);
  // What the amounts alone add up to: the fees taken beside them are given back.
  const fees = input.rows.reduce((sum, row) => sum.plus(row.fee ?? ZERO), ZERO);
  return (balanceMeans === "debt" ? change.negated() : change).plus(fees);
}

/** The change of the balance each row makes when the table's marks are taken one way; null where they say nothing. */
const signedBy = (drafts: readonly Draft[], flip: number): (Decimal | null)[] =>
  drafts.map(({ side, magnitude }) =>
    // A zero needs no side: its link is checked like any other.
    magnitude === null || (side === null && !magnitude.isZero())
      ? null
      : (side === "in") === flip > 0
        ? magnitude
        : magnitude.negated(),
  );

/** `signedBy` of one table, each of its two ways made once however many placements ask for it. */
function changesOf(drafts: readonly Draft[]): (flip: number) => readonly (Decimal | null)[] {
  const made = new Map<boolean, readonly (Decimal | null)[]>();
  return (flip) => {
    const way = flip > 0;
    let changes = made.get(way);
    if (!changes) made.set(way, (changes = signedBy(drafts, flip)));
    return changes;
  };
}

interface Verdict {
  readonly rule: Rule<DirectionChoice>;
  readonly unlinked: readonly number[];
}

function ruleOf<C extends DirectionChoice>(
  variants: readonly [C, C],
  proven: { readonly value: C; readonly because: Because } | null,
  because: Because = "no-proof",
): Rule<DirectionChoice> {
  if (!proven)
    return makeRule<DirectionChoice>({
      field: "direction",
      value: null,
      basis: "open",
      because,
      alive: variants,
    });
  const loser = variants[0] === proven.value ? variants[1] : variants[0];
  const reason = proven.because === "person-answer" ? "person-answer" : "chain-breaks";
  return makeRule<DirectionChoice>({
    field: "direction",
    value: proven.value,
    basis: proven.because === "person-answer" ? "person" : "proof",
    because: proven.because,
    rejected: [{ value: loser, because: reason }],
  });
}

/** The one rule of a table of signs, columns or marks: as the file marks them, or all reversed. */
function tableRule(
  input: DirectionInput,
  drafts: readonly Draft[],
): Verdict & { readonly holds: boolean; readonly byEnds: boolean } {
  const choices = ["as-marked", "reversed"] as const;
  const debt = input.balanceMeans === "debt" ? -1 : 1;
  const alive = new Set<DirectionChoice>();
  const changes = changesOf(drafts);
  let weak = false;
  let unknown = false;
  const unlinked = new Set<number>();
  if (hasChain(input)) {
    for (const placed of placements(input)) {
      for (const choice of choices) {
        const flip = debt * placed.turn * (choice === "as-marked" ? 1 : -1);
        const walked = walk(input, placed, changes(flip), drafts);
        if (walked.state === "unknown") unknown = true;
        if (walked.state !== "holds") continue;
        // A row is checked only when every placement that holds has checked it.
        for (const row of walked.unlinked) unlinked.add(row);
        alive.add(choice);
        weak ||= !isEvidential(input, drafts, walked);
      }
    }
  }
  const chain = hasChain(input) && !unknown ? alive : null;
  const byChain = chain?.size === 1 && !weak && input.balanceMeans ? [...chain][0]! : null;
  const change = movement(input, drafts);
  let ends: DirectionChoice[] | null = null;
  if (change) {
    let sum = ZERO;
    let sided = true;
    for (const { side, magnitude } of drafts) {
      if (side === null) sided &&= magnitude!.isZero();
      else sum = side === "in" ? sum.plus(magnitude!) : sum.minus(magnitude!);
    }
    if (sided) ends = choices.filter((c) => change.equals(c === "as-marked" ? sum : sum.negated()));
  }
  const byEnds = ends?.length === 1 ? ends[0]! : null;
  const value = byChain ?? byEnds;
  // A source that rules the value out, a broken chain too, leaves the field open.
  const agreed = value !== null && (chain?.has(value) ?? true) && (ends?.includes(value) ?? true);
  const named = expensesOnly(input, drafts) ? "reversed" : "as-marked";
  const likely = [...alive].length === 1 ? [...alive][0] : ends?.length === 1 ? ends[0] : named;
  const order = likely === "reversed" ? (["reversed", "as-marked"] as const) : choices;
  const because: Because = input.headerContradicts ? "header-contradicts" : "no-proof";
  const proven = agreed
    ? { value, because: byChain ? ("balance-chain" as const) : ("opening-closing-balance" as const) }
    : null;
  // Balances must be absent or hold under «as marked» alone: broken or ambiguous ones leave the question.
  const linked = input.rows.some((row) => row.balance !== null);
  const unopposed =
    !linked || (input.balanceMeans === "money" && !unknown && alive.size === 1 && alive.has("as-marked"));
  return {
    rule:
      !proven && unopposed && minusIsExpense(input, drafts)
        ? MINUS_IS_EXPENSE
        : ruleOf(order, proven, because),
    unlinked: alive.size > 0 ? [...unlinked].sort((a, b) => a - b) : [...input.rows.keys()],
    holds: alive.size > 0,
    byEnds: agreed && byEnds === value,
  };
}

/** Closed without a proof: the person may still say «reversed», and nothing is proven by it. */
const MINUS_IS_EXPENSE = makeRule<DirectionChoice>({
  field: "direction",
  value: "as-marked",
  basis: "strong",
  because: "both-signs",
  rejected: [{ value: "reversed", because: "both-signs" }],
});

/** Whether the one column of sums has both signs and no printed figure or header says otherwise (FR 5). */
function minusIsExpense(input: DirectionInput, drafts: readonly Draft[]): boolean {
  if (!input.signCloses || input.balanceMeans === "debt" || input.headerContradicts) return false;
  if (input.headers.length !== 1 || input.opening !== null || input.closing !== null) return false;
  // A table of marks (DR, CR) or of words of a side is asked as before.
  if (drafts.some(({ word }) => word === "in" || word === "out")) return false;
  if (input.rows.some(({ cells }) => cells[0]?.word)) return false;
  const side = input.headerSides ? input.headerSides[0] : sideOfHeader(input.headers[0]!);
  const amounts = input.rows.flatMap(({ cells }) =>
    cells[0] && !cells[0].value.isZero() ? [cells[0].value] : [],
  );
  return side !== "out" && amounts.some((v) => v.isNegative()) && amounts.some((v) => !v.isNegative());
}

/**
 * One column of amounts without any sign or word under a header that names expenses: «reversed» is offered first. It only
 * orders the two variants (FR 5).
 */
function expensesOnly(input: DirectionInput, drafts: readonly Draft[]): boolean {
  if (input.headers.length !== 1) return false;
  const side = input.headerSides ? input.headerSides[0] : sideOfHeader(input.headers[0]!);
  return side === "out" && drafts.every((draft) => !draft.sign && !draft.word);
}

interface GroupVerdict {
  /** The side proven for a group. */
  readonly proven: ReadonlyMap<string, Side>;
  /** The side the balances suggest, proven or not. */
  readonly likely: ReadonlyMap<string, Side>;
  readonly unlinked: readonly number[];
  readonly holding: readonly { readonly placed: Placed; readonly strong: boolean }[];
  /** A placement that may still be the true one, though it does not hold. */
  readonly possible: boolean;
  /** Rows of one moment leave the order open, yet in no placement one side per group fits the balances. */
  readonly torn: boolean;
  /** Whether the printed balances leave this side possible: a broken chain leaves none. */
  readonly allows: (group: string, side: Side) => boolean;
}

/**
 * Sides per group (a type value, or a single row) from the balances: a link of one row shows its side. A group is proven
 * when every placement that holds shows the same side for it.
 */
function groupsByChain(
  input: DirectionInput,
  drafts: readonly Draft[],
  groups: readonly string[],
): GroupVerdict {
  const debt = input.balanceMeans === "debt" ? -1 : 1;
  const holding: { placed: Placed; sides: Map<string, Side>; strong: boolean }[] = [];
  // Rows some placement that holds has not checked: no link reaches them, or theirs holds only as a sum, and another
  // choice of their sides might add up to the same.
  const unchecked = new Set<number>();
  let unknown = false;
  // A placement that fails only because a type holds both sides, or a neutral row moved nothing, may still be the true one.
  let rival = false;
  // Placements with an open order: whether one side per group may still fit them, or in none of them can.
  let fitting = false;
  let torn = false;
  const likely = new Map<string, Side>();
  for (const placed of hasChain(input) ? placements(input) : []) {
    const sides = new Map<string, Side>();
    // The sides shown by links whose rows have one order only.
    const sure = new Map<string, Side>();
    let sureSplit = false;
    let previous: Decimal | null = null;
    let since = 0;
    let refuted = false;
    let split = false;
    let untold = false;
    let part: string | null = null;
    const free = tied(input, placed, placed.sequence, drafts, null);
    if (free.doubtful.size > 0) untold = true;
    for (const row of free.sequence) {
      const { balance } = input.rows[row]!;
      if (partOf(input, row) !== part) {
        part = partOf(input, row);
        previous = null;
        since = 0;
      }
      since++;
      if (balance === null) continue;
      const magnitude = drafts[row]!.magnitude;
      if (previous !== null && since === 1 && magnitude) {
        const { fee } = input.rows[row]!;
        const moved = balance.minus(previous);
        const change = fee ? moved.plus(fee.times(String(debt * placed.turn))) : moved;
        const still = change.isZero() && isUnsided(drafts[row]!);
        const off = !still && !change.abs().equals(magnitude);
        if (off && free.doubtful.has(row)) untold = true;
        else refuted ||= off;
        if (!magnitude.isZero()) {
          const side: Side = change.isPositive() === debt * placed.turn > 0 ? "in" : "out";
          const group = groups[row]!;
          // Two sides for one group: no direction of whole groups makes this placement hold.
          split ||= still || (sides.get(group) ?? side) !== side;
          sides.set(group, side);
          if (!free.doubtful.has(row)) {
            sureSplit ||= (sure.get(group) ?? side) !== side;
            sure.set(group, side);
          }
        }
      }
      previous = balance;
      since = 0;
    }
    if (refuted) continue;
    if (untold) {
      const signed = drafts.map(({ magnitude }, row) => {
        const side = sure.get(groups[row]!);
        if (!magnitude || magnitude.isZero()) return magnitude;
        if (!side) return null;
        return (side === "in") === debt * placed.turn > 0 ? magnitude : magnitude.negated();
      });
      if (sureSplit || walk(input, placed, signed, drafts).state === "broken") torn = true;
      else fitting = true;
    } else fitting ||= !split;
    if (split || untold) {
      rival = true;
      continue;
    }
    const signed = drafts.map(({ magnitude }, row) => {
      const side = sides.get(groups[row]!);
      if (!magnitude) return null;
      return ((side ?? "in") === "in") === debt * placed.turn > 0 ? magnitude : magnitude.negated();
    });
    // A link of several rows is checked only when every one of them has its side.
    let pending: number[] = [];
    let printed: Decimal | null = null;
    let open = false;
    const mixed: number[] = [];
    part = null;
    const walked = walk(input, placed, signed, drafts);
    for (const row of walked.sequence) {
      if (partOf(input, row) !== part) {
        part = partOf(input, row);
        printed = null;
        pending = [];
      }
      pending.push(row);
      const { balance } = input.rows[row]!;
      if (balance === null) continue;
      // Only rows that all run one way leave a sum of several rows a single reading.
      if (printed !== null && pending.length > 1) {
        const live = pending.filter((i) => drafts[i]!.magnitude && !drafts[i]!.magnitude!.isZero());
        const total = live.reduce((sum, i) => sum.plus(drafts[i]!.magnitude!), ZERO);
        const fees = pending.reduce((sum, i) => sum.plus(input.rows[i]!.fee ?? ZERO), ZERO);
        const moved = balance.minus(printed).plus(fees.times(String(debt * placed.turn)));
        if (live.length > 1 && !moved.abs().equals(total)) mixed.push(...live);
      }
      open ||=
        printed !== null &&
        pending.length > 1 &&
        pending.some((i) => !sides.has(groups[i]!) && !drafts[i]!.magnitude?.isZero());
      printed = balance;
      pending = [];
    }
    if (open || walked.state === "unknown") unknown = true;
    else if (walked.state === "holds") {
      holding.push({
        placed: { ...placed, sequence: walked.sequence },
        sides,
        strong: isEvidential(input, drafts, walked),
      });
      for (const row of [...walked.unlinked, ...mixed]) unchecked.add(row);
    } else rival = true;
  }
  const proven = new Map<string, Side>();
  for (const [group, side] of holding[0]?.sides ?? []) {
    likely.set(group, side);
    const same = holding.every((placed) => placed.strong && placed.sides.get(group) === side);
    if (same && !unknown && !rival && input.balanceMeans) proven.set(group, side);
  }
  const allows = (group: string, side: Side) =>
    !hasChain(input) || unknown || holding.some(({ sides }) => (sides.get(group) ?? side) === side);
  const unlinked = holding.length > 0 ? [...unchecked].sort((a, b) => a - b) : [...input.rows.keys()];
  return { proven, likely, unlinked, holding, possible: unknown || rival, torn: torn && !fitting, allows };
}

/** Opening and closing balances over the types: a type is proven when every choice that adds up gives it one side. */
function typesByEnds(
  input: DirectionInput,
  drafts: readonly Draft[],
  values: readonly string[],
  groups: readonly string[],
): {
  readonly fits: number;
  /** The side every choice over whole types gives: it only orders the variants and vetoes the chain. */
  readonly suggested: ReadonlyMap<string, Side>;
  readonly proven: ReadonlyMap<string, Side>;
} | null {
  const change = movement(input, drafts);
  if (!change || values.length > MAX_TYPES_BY_ENDS) return null;
  // A row without a side may move no money (a neutral one), so no sum over the rows is certain.
  if (drafts.some((draft) => isUnsided(draft) && !draft.magnitude!.isZero())) return null;
  const sums = new Map(values.map((value) => [value, ZERO]));
  for (let row = 0; row < drafts.length; row++) {
    const sum = sums.get(groups[row]!);
    // A row without a type leaves the sum of the types unknown.
    if (!sum) return null;
    sums.set(groups[row]!, sum.plus(drafts[row]!.magnitude!));
  }
  const totals = values.map((value) => sums.get(value)!);
  let inEvery = (1 << values.length) - 1;
  let inAny = 0;
  let fits = 0;
  for (let choice = 0; choice < 1 << values.length; choice++) {
    let sum = ZERO;
    totals.forEach((total, k) => {
      sum = choice & (1 << k) ? sum.plus(total) : sum.minus(total);
    });
    if (!sum.equals(change)) continue;
    fits++;
    inEvery &= choice;
    inAny |= choice;
  }
  const proven = new Map<string, Side>();
  values.forEach((value, k) => {
    if (inEvery & (1 << k)) proven.set(value, "in");
    else if (!(inAny & (1 << k))) proven.set(value, "out");
  });
  // A type may hold rows of both sides, so it is proven only when every choice of the rows that adds up agrees.
  const live = [...drafts.keys()].filter((row) => !drafts[row]!.magnitude!.isZero());
  if (live.length > MAX_TYPES_BY_ENDS) {
    // Too many rows to try each: only a movement that equals the total of all of them leaves one choice.
    const total = totals.reduce((a, b) => a.plus(b), ZERO);
    return { fits, suggested: proven, proven: change.abs().equals(total) ? proven : new Map() };
  }
  const seen = new Map<string, Set<Side>>();
  for (let choice = 0; choice < 1 << live.length; choice++) {
    let sum = ZERO;
    live.forEach((row, k) => {
      const size = drafts[row]!.magnitude!;
      sum = choice & (1 << k) ? sum.plus(size) : sum.minus(size);
    });
    if (!sum.equals(change)) continue;
    live.forEach((row, k) => {
      const sides = seen.get(groups[row]!) ?? new Set<Side>();
      seen.set(groups[row]!, sides.add(choice & (1 << k) ? "in" : "out"));
    });
  }
  const sure = new Map([...proven].filter(([value]) => seen.get(value)?.size === 1));
  return { fits, suggested: proven, proven: sure };
}

/** The open field of a row that no rule of the table or of a type answers for. */
const OPEN_ROW: Readonly<Record<Side, Rule<DirectionChoice>>> = {
  in: ruleOf(["in", "out"], null),
  out: ruleOf(["out", "in"], null),
};

/** A row the file's marks give no side: it has its own open field, whatever the rule of the others. */
const isUnsided = (draft: Pick<Draft, "side" | "magnitude">): boolean => !draft.side && !!draft.magnitude;

/** One row under its rule: the only place where an amount gets its sign. */
function rowOf(
  kind: DirectionKind,
  draft: Pick<RowDirection, "magnitude" | "side" | "sign" | "marks">,
  rule: Rule<DirectionChoice>,
): RowDirection {
  const { magnitude, side, sign } = draft;
  const marks: DirectionMark[] = draft.marks.filter((mark) => mark !== "direction-open");
  const choice = rule.value;
  let amount: Decimal | null = null;
  if (magnitude && choice !== null) {
    const towards =
      choice === "in" || choice === "out" ? choice : side && (choice === "as-marked" ? side : other(side));
    if (towards) amount = towards === "in" || magnitude.isZero() ? magnitude : magnitude.negated();
  }
  let governed = rule;
  // A mark the table turned round may now contradict the printed sign (FR 6).
  if (kind === "mark" && amount && !amount.isZero() && sign && isMinus(sign) !== amount.isNegative()) {
    amount = null;
    governed = OPEN_ROW[draft.side ?? "out"];
    if (!marks.includes("check-side")) marks.push("check-side");
  }
  if (amount === null && marks.length === 0) marks.push("direction-open");
  return Object.freeze({ rule: governed, amount, marks: Object.freeze(marks), magnitude, side, sign });
}

const finish = (direction: Omit<Direction, "review">): Direction =>
  Object.freeze({
    ...direction,
    types: Object.freeze([...direction.types]),
    rows: Object.freeze([...direction.rows]),
    marks: Object.freeze([...direction.marks]),
    unlinked: Object.freeze([...direction.unlinked]),
    review:
      direction.marks.length > 0 ||
      // One answer signs every row, also after some of them were turned on their own (FR 5).
      (direction.oneSign && direction.rule?.basis === "person") ||
      direction.rows.some((row) => row.marks.some((mark) => mark !== "direction-open")),
  });

function assertRows(input: DirectionInput): void {
  const width = input.headers.length;
  if (width !== 1 && width !== 2) throw new DirectionError("DIRECTION_INPUT_INVALID");
  const wrong = input.rows.findIndex((row) => row.cells.length !== width);
  if (wrong >= 0) throw new DirectionError("DIRECTION_INPUT_INVALID", wrong);
  // A short column would silently switch off the running total threshold or the proof of the order.
  const columns = [...input.others, ...input.dateColumns.flat()];
  if (columns.some((column) => column.length !== input.rows.length))
    throw new DirectionError("DIRECTION_INPUT_INVALID");
}

/**
 * Whether the balances prove the rows one by one while no side per type fits them: «Transfer» both ways. One answer for
 * such a type would sign some of its rows against the printed balances, so the rows are read by the balances (FR 5).
 */
function typesHoldBothSides(input: DirectionInput, drafts: readonly Draft[]): boolean {
  if (!hasChain(input)) return false;
  const types = input.rows.map((row, i) => row.type?.trim() || ` ${i}`);
  const byTypes = groupsByChain(input, drafts, types);
  if (byTypes.holding.length > 0) return false;
  // The order of one second is open, but no order lets a type keep one side: its rows are asked one by one.
  if (byTypes.torn) return true;
  const { holding } = groupsByChain(
    input,
    drafts,
    drafts.map((_, row) => ` ${row}`),
  );
  return holding.length > 0 && holding.every(({ strong }) => strong);
}

/** The rows before any rule, and what the direction is read from. */
function readRows(input: DirectionInput) {
  assertRows(input);
  const pair = input.headers.length === 2;
  const values = new Map<string, number>();
  input.rows.forEach((row, i) => {
    const value = row.type?.trim();
    if (value && !values.has(value)) values.set(value, i);
  });
  const typed = values.size > 0 && [...values.keys()].every((value) => sideOfWord(value) !== null);
  const words = pair ? [] : input.rows.map((row) => wordOf(row, typed));
  const marked = words.some((word) => word === "in" || word === "out");
  const amounts = input.rows.flatMap((row) => row.cells[0] ?? []).filter((cell) => !cell.value.isZero());
  // Amounts that all have one sign: the sign tells no two rows apart.
  const alike = !pair && new Set(amounts.map((cell) => cell.value.isNegative())).size === 1;
  const drafts = pair ? columnDrafts(input) : singleDrafts(input, words);
  const byType =
    !pair &&
    !marked &&
    values.size > 0 &&
    !typed &&
    values.size <= MAX_TYPE_VALUES &&
    !amounts.some((cell) => cell.value.isNegative()) &&
    !typesHoldBothSides(input, drafts);
  checkTypeWords(input, drafts);
  return { pair, values, marked, alike, byType, drafts };
}

export interface ChainState {
  /** `unknown`: a link cannot be told, so the chain neither holds nor is ruled out. */
  readonly state: "holds" | "broken" | "unknown";
  /** Every way that holds passes the thresholds of ENG-06 FR 4. */
  readonly evidential: boolean;
  /** The ways that hold: the choice of the table's rule (null: a side per row or type) and the rows oldest first. */
  readonly holding: readonly {
    readonly choice: "as-marked" | "reversed" | null;
    readonly chronological: readonly number[];
  }[];
}

/** Whether the balance chain of these rows holds, by the same readings `decideDirection` tries (ENG-06 FR 3). */
export function chainOf(input: DirectionInput): ChainState {
  const { pair, marked, alike, byType, drafts } = readRows(input);
  if (!hasChain(input)) return { state: "broken", evidential: false, holding: [] };
  const chronological = ({ sequence, turn }: Placed) => {
    const oldestFirst = turn === 1 ? sequence : [...sequence].reverse();
    if (!input.rows.some((row) => row.part !== undefined)) return oldestFirst;
    // Parts stand together in a sequence; in time they share the places of the file, one way or the other.
    let ups = 0;
    const own = new Map<string, number[]>();
    oldestFirst.forEach((row, i) => {
      const part = partOf(input, row);
      if (i > 0 && part === partOf(input, oldestFirst[i - 1]!)) ups += row > oldestFirst[i - 1]! ? 1 : -1;
      const rows = own.get(part);
      if (rows) rows.push(row);
      else own.set(part, [row]);
    });
    const file = [...input.rows.keys()];
    if (ups <= 0) file.reverse();
    const taken = new Map<string, number>();
    return file.map((place) => {
      const part = partOf(input, place);
      const at = taken.get(part) ?? 0;
      taken.set(part, at + 1);
      return own.get(part)![at]!;
    });
  };
  const found = (holding: ChainState["holding"], weak: boolean, possible: boolean): ChainState => ({
    state: holding.length > 0 ? "holds" : possible ? "unknown" : "broken",
    evidential: holding.length > 0 && !weak && !possible,
    holding,
  });
  if (!byType) {
    const holding: ChainState["holding"][number][] = [];
    const debt = input.balanceMeans === "debt" ? -1 : 1;
    const changes = changesOf(drafts);
    let weak = false;
    let unknown = false;
    for (const placed of placements(input)) {
      for (const choice of ["as-marked", "reversed"] as const) {
        const flip = debt * placed.turn * (choice === "as-marked" ? 1 : -1);
        const walked = walk(input, placed, changes(flip), drafts);
        if (walked.state === "unknown") unknown = true;
        if (walked.state !== "holds") continue;
        weak ||= !isEvidential(input, drafts, walked);
        holding.push({ choice, chronological: chronological({ ...placed, sequence: walked.sequence }) });
      }
    }
    // Amounts of one sign that no whole-table reading fits are read row by row, as `decideDirection` does.
    if (holding.length > 0 || pair || marked || !alike) return found(holding, weak, unknown);
  }
  const groups = drafts.map((_, row) => (byType && input.rows[row]!.type?.trim()) || ` ${row}`);
  const chain = groupsByChain(input, drafts, groups);
  return found(
    chain.holding.map(({ placed }) => ({ choice: null, chronological: chronological(placed) })),
    chain.holding.some(({ strong }) => !strong),
    chain.possible,
  );
}

export function decideDirection(input: DirectionInput): Direction {
  const { pair, values, marked, alike, byType, drafts } = readRows(input);
  const balances = input.rows.some((row) => row.balance !== null);
  const base = { marks: [], types: [], oneSign: alike && !byType && !balances && !marked };

  if (!byType) {
    const kind: DirectionKind = pair ? "columns" : marked ? "mark" : "sign";
    const table = tableRule(input, drafts);
    // Amounts of one sign that no reading of the whole table fits: the balances move them both ways (FR 5).
    if (!(kind === "sign" && alike && hasChain(input) && !table.holds)) {
      // Amounts of one sign say nothing about a row the balances have not checked: the chain proves only the others.
      const bare = new Set(
        kind === "sign" && alike && table.rule.because === "balance-chain" && !table.byEnds
          ? table.unlinked
          : [],
      );
      const rows = drafts.map((draft, row) => {
        if (bare.has(row) && draft.side)
          return rowOf(
            kind,
            draft,
            OPEN_ROW[table.rule.value === "reversed" ? other(draft.side) : draft.side],
          );
        return rowOf(kind, draft, isUnsided(draft) ? OPEN_ROW.out : table.rule);
      });
      return finish({ ...base, kind, rule: table.rule, rows, unlinked: table.unlinked });
    }
    const groups = drafts.map((_, row) => String(row));
    const found = groupsByChain(input, drafts, groups);
    const shared = {
      in: ruleOf(["in", "out"], { value: "in", because: "balance-chain" }),
      out: ruleOf(["out", "in"], { value: "out", because: "balance-chain" }),
    };
    const rows = drafts.map((draft, row) => {
      const proven = found.proven.get(groups[row]!);
      const likely = found.likely.get(groups[row]!) ?? "out";
      const rule = proven ? shared[proven] : OPEN_ROW[likely];
      return rowOf("balance", draft, isUnsided(draft) ? OPEN_ROW[likely] : rule);
    });
    return finish({ ...base, kind: "balance", rule: null, rows, unlinked: found.unlinked });
  }

  const names = [...values.keys()];
  // A row without a type is a group of its own, which no field answers for.
  // The leading space keeps it apart from every value of the file: those are trimmed.
  const groups = input.rows.map((row, i) => row.type?.trim() || ` ${i}`);
  const chain = groupsByChain(input, drafts, groups);
  const ends = typesByEnds(input, drafts, names, groups);
  const rules = new Map(
    names.map((name) => {
      const byChain = chain.proven.get(name);
      const byEnds = ends?.proven.get(name);
      const side = byChain ?? byEnds;
      const suggested = ends?.suggested.get(name);
      const hinted = sideOfType(name);
      const likely = side ?? chain.likely.get(name) ?? suggested ?? hinted ?? "out";
      // Balances that nothing adds up to, or that give the other side, stop the chain's proof.
      const agreed =
        side !== undefined && ends?.fits !== 0 && (suggested ?? side) === side && chain.allows(name, side);
      const proven = agreed
        ? {
            value: side,
            because: byChain ? ("balance-chain" as const) : ("opening-closing-balance" as const),
          }
        : null;
      return [name, ruleOf<Side>([likely, other(likely)], proven)];
    }),
  );
  const unchecked = new Set(chain.unlinked);
  const rows = drafts.map((draft, row) => {
    const rule = rules.get(groups[row]!);
    if (isUnsided(draft)) return rowOf("type", draft, OPEN_ROW.out);
    // The chain says nothing about a row none of its links has checked: only the ends can prove its type there.
    if (
      rule?.because === "balance-chain" &&
      unchecked.has(row) &&
      ends?.proven.get(groups[row]!) !== rule.value
    )
      return rowOf("type", draft, OPEN_ROW[rule.value as Side]);
    if (rule) return rowOf("type", draft, rule);
    return rowOf("type", { ...draft, marks: ["direction-not-stated"] }, OPEN_ROW.out);
  });
  // Rows the bank calls neutral are asked one by one: a field of their type would answer for none.
  const types = names
    .filter((value) => sideOfWord(value) !== "neutral")
    .map((value) => Object.freeze({ value, example: values.get(value)!, rule: rules.get(value)! }));
  return finish({ ...base, kind: "type", rule: null, types, rows, unlinked: chain.unlinked });
}

export type DirectionAnswer =
  | { readonly field: "table"; readonly value: "as-marked" | "reversed" }
  | { readonly field: "type"; readonly type: string; readonly value: Side }
  | { readonly field: "row"; readonly row: number; readonly value: Side };

/** The answered rule. A proof is never overridden: an answer against it is refused. */
function answered(
  rule: Rule<DirectionChoice>,
  value: DirectionChoice,
  at: number | null,
): Rule<DirectionChoice> {
  if (rule.basis === "proof") {
    if (rule.value !== value) throw new DirectionError("DIRECTION_PROVEN", at);
    return rule;
  }
  const variants = rule.basis === "open" ? rule.alive : [rule.value!, ...rule.rejected.map((v) => v.value)];
  if (!variants.includes(value)) throw new DirectionError("DIRECTION_NO_FIELD", at);
  const [first, second] = variants as readonly [DirectionChoice, DirectionChoice];
  return ruleOf([first, second], { value, because: "person-answer" });
}

/**
 * One row of an answered table or type, said on its own: the person's answer about many rows may be wrong about one. A
 * pair of columns names the side of each row itself, and a proof is never overridden.
 */
function turned(kind: DirectionKind, row: RowDirection, value: Side, at: number): Rule<DirectionChoice> {
  const { rule, amount } = row;
  // An unknown value would be read as «reversed»: the amount would turn silently.
  if (value !== "in" && value !== "out") throw new DirectionError("DIRECTION_NO_FIELD", at);
  if (rule.basis === "proof" && amount && !amount.isZero() && amount.isNegative() !== (value === "out"))
    throw new DirectionError("DIRECTION_PROVEN", at);
  if (rule.basis !== "person" || kind === "columns") throw new DirectionError("DIRECTION_NO_FIELD", at);
  return ruleOf([value, other(value)], { value, because: "person-answer" });
}

/**
 * Asks again about each row a proof signed against the side the file marks it with: no row turns its mark without a
 * question about it (ENG-06 FR 3). Where one does, a row without a mark has nothing to hold its proof against and is
 * asked too.
 */
export function askAgainstMarks(direction: Direction, sides: readonly (Side | null)[]): Direction {
  const proven = ({ rule, amount }: RowDirection): boolean =>
    rule.basis === "proof" && !!amount && !amount.isZero();
  const against = (row: RowDirection, i: number): boolean =>
    proven(row) && !!sides[i] && row.amount!.isNegative() !== (sides[i] === "out");
  if (!direction.rows.some(against)) return direction;
  const rows = direction.rows.map((row, i) => {
    if (!against(row, i) && !(proven(row) && !sides[i])) return row;
    const marks: DirectionMark[] = [...row.marks.filter((mark) => mark !== "check-side"), "check-side"];
    return rowOf(direction.kind, { ...row, side: null, marks }, OPEN_ROW[sides[i] ?? "out"]);
  });
  return finish({ ...direction, rows });
}

/** The person's answer to one open field (FR 5). */
export function answerDirection(direction: Direction, answer: DirectionAnswer): Direction {
  const { kind } = direction;
  let { rule } = direction;
  let types = direction.types;
  let change: (row: RowDirection, index: number) => Rule<DirectionChoice> | null;
  if (answer.field === "table") {
    if (!rule) throw new DirectionError("DIRECTION_NO_FIELD");
    const before = rule;
    const after = answered(before, answer.value, null);
    rule = after;
    change = (row) => (row.rule === before ? after : null);
  } else if (answer.field === "type") {
    const field = types.find((type) => type.value === answer.type);
    if (!field) throw new DirectionError("DIRECTION_NO_FIELD");
    const after = answered(field.rule, answer.value, field.example);
    types = types.map((type) => (type === field ? Object.freeze({ ...type, rule: after }) : type));
    change = (row) => (row.rule === field.rule ? after : null);
  } else {
    const row = direction.rows[answer.row];
    if (!row?.magnitude) throw new DirectionError("DIRECTION_NO_FIELD", answer.row);
    const shared = row.rule === rule || types.some((type) => type.rule === row.rule);
    const after = shared
      ? turned(kind, row, answer.value, answer.row)
      : answered(row.rule, answer.value, answer.row);
    change = (_, index) => (index === answer.row ? after : null);
  }
  const rows = direction.rows.map((row, index) => {
    const after = change(row, index);
    // The person has looked at this row, so a row answer overrides what made it doubtful.
    if (after && answer.field === "row") return rowOf("balance", row, after);
    return after ? rowOf(kind, row, after) : row;
  });
  // «усі операції одного напряму» (FR 5): while the table's answer stands and no row goes the other way.
  const sides = new Set(
    rows.flatMap(({ amount }) => (amount && !amount.isZero() ? amount.isNegative() : [])),
  );
  const marks: FileDirectionMark[] =
    direction.oneSign && rule?.basis === "person" && sides.size < 2 ? ["one-direction"] : [];
  return finish({ ...direction, rule, types, rows, marks });
}
