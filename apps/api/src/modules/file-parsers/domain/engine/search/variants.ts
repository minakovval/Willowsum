// What one card shows for the open fields of a table (ENG-06 FR 5, FR 11, IMP-06 FR 1). No reading logic of its own:
// every variant is a set of answers run through the same search. Nothing is chosen or scored; the order and `because`
// are all a variant says for itself. The rows and values returned are file content: never logged or put in an error.
import { DomainError, type Decimal } from "@willowsum/domain-kernel";

import type { Because } from "../facts/rule.ts";
import { readDateCell, type DateColumnFacts } from "../dates/column.ts";
import { sideOfHeader } from "../direction/words.ts";
import type { DecimalMark } from "../numbers/parse.ts";
import { claimsFor } from "../profiles/match.ts";
import { orderShown } from "../profiles/order.ts";
import { ENABLED_PROFILES, type Profile } from "../profiles/table.ts";
import { columnsOfAmount, type AmountColumns, type RoleSet } from "./enumerate.ts";
import { refusalOf, type RefusalReason } from "./refusal.ts";
import {
  newWork,
  prepare,
  searchPrepared,
  type OpenField,
  type Prepared,
  type SearchInput,
  type SearchOperation,
  type SearchResult,
  type TableAnswers,
  type Work,
} from "./search.ts";

/** More whole readings than this are not offered as rows: each field is asked on its own. */
const MAX_ROW_VARIANTS = 4;
/** Answers tried for whole readings, a count of searches. */
export const MAX_TRIED_ANSWERS = 48;
/** Variants of one field that are run. */
export const MAX_FIELD_VARIANTS = 24;

type FieldName = OpenField["field"];

export interface VariantRead extends SearchOperation {
  /** The amount without a sign: what is read of a row whose direction is still open. */
  readonly magnitude: Decimal | null;
}

export interface Variant {
  /** Given back, the search reads exactly this; the earlier answers are in it. */
  readonly answers: TableAnswers;
  readonly settles: readonly FieldName[];
  /** Why the search ranked it where it did; descriptions of a format may then move it (`profiles/order.ts`). */
  readonly because: Because;
  /** By `examples`; null: no operation there. */
  readonly reads: readonly (VariantRead | null)[];
  /** Fields in which answers that read the same operations differ. */
  readonly doubts: readonly FieldName[];
  /** What is still to type or ask under this variant. */
  readonly left: readonly OpenField[];
  /** `SearchResult.unreadMarks` of the reading. */
  readonly unreadMarks?: true;
}

export interface FieldShown {
  readonly field: FieldName;
  /** None for a field that has nothing to pick here. */
  readonly variants: readonly Variant[];
  /** Records. */
  readonly examples: readonly number[];
  /** Variants that were not run; all are in `result.open`. */
  readonly unshown: number;
}

export type Shown =
  | { readonly kind: "settled"; readonly result: SearchResult }
  | { readonly kind: "refused"; readonly reason: RefusalReason }
  | {
      readonly kind: "rows";
      readonly result: SearchResult;
      readonly variants: readonly Variant[];
      readonly examples: readonly number[];
    }
  | { readonly kind: "fields"; readonly result: SearchResult; readonly fields: readonly FieldShown[] };

/** One set of answers with what the search reads for it. */
interface Leaf {
  readonly answers: TableAnswers;
  readonly result: SearchResult;
  readonly answered: readonly FieldName[];
  /** By record. */
  readonly rows: ReadonlyMap<number, VariantRead>;
}

const shownAs = (row: VariantRead | undefined): string => {
  if (!row) return "";
  const amount = row.amount?.toString() ?? `±${row.magnitude?.toString()}`;
  const bought = `${row.original?.amount.toString()}|${row.original?.currency}`;
  return `${row.date}|${amount}|${row.currency}|${bought}`;
};

/** The operations read; while the amount is open only the dates of the data rows are known. */
function rowsOf({ table }: Prepared, result: SearchResult): ReadonlyMap<number, VariantRead> {
  const { direction, reading, money } = result;
  const unknown = {
    amount: null,
    fee: null,
    magnitude: null,
    balance: null,
    currency: null,
    original: null,
    marks: [],
  };
  const signed = new Map(result.directionRecords.map((record, i) => [record, direction!.rows[i]!]));
  // A row set aside or typed is no row of the direction.
  const typable = new Set(money?.typable);
  const rows: VariantRead[] = !direction
    ? table.data.flatMap((record, row) => {
        const date = result.mainDates?.dates[row];
        return date ? [{ ...unknown, record, date }] : [];
      })
    : reading
      ? reading.operations.map((operation) => ({
          ...operation,
          magnitude: typable.has(operation.record)
            ? operation.amount!.abs()
            : (signed.get(operation.record)?.magnitude ?? operation.amount?.abs() ?? null),
        }))
      : result.directionRecords
          .filter((record) => !typable.has(record))
          .map((record) => {
            const { amount, magnitude } = signed.get(record)!;
            return { ...unknown, record, date: null, amount, magnitude };
          });
  return new Map(rows.map((row) => [row.record, row]));
}

/** Equal for the same columns: an open pair may stand the way round its headers name, a live set has its columns' order. */
const columnsKey = (amount: AmountColumns): string =>
  typeof amount === "number"
    ? `${amount}`
    : `${Math.min(amount.out, amount.in)}:${Math.max(amount.out, amount.in)}`;

/** The answers that pick each variant of an open field; none where there is nothing to pick. */
function picks(open: OpenField, result: SearchResult, answers: TableAnswers): TableAnswers[] {
  switch (open.field) {
    case "number":
      return open.variants.map((number) => ({ ...answers, number }));
    case "date-order":
      return open.variants.map((dateOrder) => ({ ...answers, dateOrder }));
    case "primary-date":
      return open.variants.map((primaryDate) => ({ ...answers, primaryDate }));
    case "old-year":
      return [{ ...answers, oldYear: open.year }];
    case "currency":
      return open.variants.map((currency) => ({ ...answers, currency }));
    case "fee":
      return open.variants.map((variant) => ({ ...answers, feeIncluded: variant === "included" }));
    case "amount":
      return open.variants.flatMap((amount) => {
        const key = columnsKey(amount);
        const live = result.live
          .filter((set) => columnsKey(set.amount) === key)
          .map((set) => ({ ...set, amount }));
        // No live set names a balance: none is guessed.
        const sets: readonly RoleSet[] = live.length > 0 ? live : [{ amount, balance: null }];
        return sets.map((roles) => ({ ...answers, roles }));
      });
    case "direction":
      return (open.variants ?? []).flatMap((value) =>
        value === "as-marked" || value === "reversed"
          ? [{ ...answers, direction: [...(answers.direction ?? []), { field: "table" as const, value }] }]
          : [],
      );
    default:
      return [];
  }
}

/** The order the fields are taken in. */
const PICKED: readonly FieldName[] = [
  "number",
  "date-order",
  "primary-date",
  "amount",
  "fee",
  "currency",
  "direction",
];

const pickable = (result: SearchResult, answered: readonly FieldName[]): OpenField | undefined =>
  PICKED.filter((name) => !answered.includes(name))
    .map((name) => result.open.find((open) => open.field === name))
    .find((open) => open && (open.field !== "direction" || open.variants !== null));

/** Null: no reading under these answers; `"spent"`: not run or not told, for want of work. */
type Run = (answers: TableAnswers, field: FieldName, answered: readonly FieldName[]) => Leaf | null | "spent";

/** Only what a variant is told by: a whole result per tried answer would hold every row many times. */
function slim(result: SearchResult): SearchResult {
  const { direction, reading } = result;
  return {
    ...result,
    direction: direction && { ...direction, rows: direction.rows.filter((row) => row.sign).slice(0, 1) },
    directionRecords: [],
    reading: reading && {
      ledger: null as never,
      operations: [],
      chronological: reading.chronological && [],
    },
    money: null,
    report: [],
    status: null,
  };
}

function runner(input: SearchInput, first: Prepared, work: Work): Run {
  const prepared = new Map<DecimalMark | undefined, Prepared>([[input.answers?.number, first]]);
  return (answers, field, answered) => {
    const asked = { ...input, answers };
    if (work.cut || work.rows <= 0) {
      work.cut = true;
      return "spent";
    }
    let own = prepared.get(answers.number);
    if (!own) prepared.set(answers.number, (own = prepare(asked, work)));
    let result: SearchResult;
    try {
      result = searchPrepared(asked, own, work);
    } catch (error) {
      // An earlier answer of the person rules this variant out.
      if (error instanceof DomainError) return null;
      throw error;
    }
    if (work.cut) return "spent";
    // Columns that read no operation are no reading.
    if (field === "amount" && result.amount === null) return null;
    return { answers, result: slim(result), answered: [...answered, field], rows: rowsOf(own, result) };
  };
}

/** Every whole reading; null when a bound of the tries or of the work is spent or there are too many to tell apart. */
function wholeReadings(run: Run, start: Leaf): Leaf[][] | null {
  const groups = new Map<string, Leaf[]>();
  let tried = 0;
  const visit = (leaf: Leaf): boolean => {
    const open = pickable(leaf.result, leaf.answered);
    if (!open) {
      const key = signature(leaf);
      const group = groups.get(key);
      // Only the first of a group is read for its rows.
      if (group) group.push({ ...leaf, rows: new Map() });
      else groups.set(key, [leaf]);
      return groups.size <= MAX_ROW_VARIANTS;
    }
    for (const answers of picks(open, leaf.result, leaf.answers)) {
      if (tried++ >= MAX_TRIED_ANSWERS) return false;
      const next = run(answers, open.field, leaf.answered);
      if (next === "spent" || (next && !visit(next))) return false;
    }
    return true;
  };
  return visit(start) && groups.size > 0 ? [...groups.values()] : null;
}

/** Equal for equal operations. */
function signature({ answers, result, rows }: Leaf): string {
  const read = [...rows.values()].map((row) => `${row.record}|${shownAs(row)}`).join(";");
  // While the year is open no date is read, yet another order or column is another date.
  const yearless = result.open.some((open) => open.field === "year");
  return yearless ? `${read}#${answers.dateOrder}#${answers.primaryDate}` : read;
}

/**
 * The fewest records, taken greedily, on which the readings that differ anywhere differ. Among equals: an amount that is
 * not zero, then an expense in the first reading, then the earliest record.
 */
function examplesOf(leaves: readonly Leaf[]): number[] {
  const records = [...new Set(leaves.flatMap((leaf) => [...leaf.rows.keys()]))].sort((a, b) => a - b);
  const worth = (record: number) => {
    const moves = leaves.some((leaf) => {
      const size = leaf.rows.get(record)?.magnitude;
      return !!size && !size.isZero();
    });
    return (moves ? 2 : 0) + (leaves[0]!.rows.get(record)?.amount?.isNegative() ? 1 : 0);
  };
  let alike: [number, number][] = leaves.flatMap((_, a) =>
    leaves.slice(a + 1).map((__, b): [number, number] => [a, a + 1 + b]),
  );
  const found: number[] = [];
  do {
    let best: { record: number; parted: number; worth: number; left: [number, number][] } | null = null;
    for (const record of records) {
      const keys = leaves.map((leaf) => shownAs(leaf.rows.get(record)));
      const left = alike.filter(([a, b]) => keys[a] === keys[b]);
      const parted = alike.length - left.length;
      if (best && parted < best.parted) continue;
      const own = worth(record);
      if (!best || parted > best.parted || own > best.worth) best = { record, parted, worth: own, left };
    }
    if (!best || (found.length > 0 && best.parted === 0)) break;
    found.push(best.record);
    alike = best.left;
  } while (alike.length > 0);
  return found;
}

function becauseOf({ result, answers }: Leaf, prepared: Prepared): Because {
  const { roles } = answers;
  const amount: AmountColumns | null = roles?.amount ?? result.amount;
  if (amount !== null && result.chain === "holds" && result.balance !== null) return "balance-chain";
  const figures = amount === null ? [] : columnsOfAmount(amount).map((c) => prepared.table.figures.get(c));
  if (figures.some((figure) => figure?.hint.contradicts)) return "header-contradicts";
  const marked = answers.direction?.findLast((answer) => answer.field === "table")?.value;
  const { direction } = result;
  if (marked === "as-marked" && direction?.kind === "mark") return "direction-word";
  if (marked === "as-marked" && direction?.kind === "sign" && direction.rows.some((row) => row.sign)) {
    return "printed-sign";
  }
  if (marked === "as-marked" && direction?.kind === "columns" && typeof amount === "object") {
    const named = columnsOfAmount(amount!).some((c) => sideOfHeader(prepared.table.headers[c]!) !== null);
    if (named) return "header-word";
  }
  return !marked && figures.some((figure) => figure?.hint.amount) ? "header-word" : "several-readings";
}

/** The fields in which two answers differ. */
function differing(a: TableAnswers, b: TableAnswers): FieldName[] {
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const fields: [FieldName, unknown, unknown][] = [
    ["number", a.number, b.number],
    ["date-order", a.dateOrder, b.dateOrder],
    ["primary-date", a.primaryDate, b.primaryDate],
    ["amount", a.roles?.amount, b.roles?.amount],
    ["balance", a.roles?.balance, b.roles?.balance],
    ["currency", a.currency, b.currency],
    ["fee", a.feeIncluded, b.feeIncluded],
    ["direction", a.direction, b.direction],
  ];
  return fields.flatMap(([field, x, y]) => (same(x, y) ? [] : [field]));
}

/** How well the file itself bears a reading out: only holds a description back from putting a weaker one first. */
interface Evidence {
  /** The printed balance adds up under the signs of this reading. */
  readonly adds: boolean;
  /** Dates after the upload or outside the period. */
  readonly outside: number;
  /** Steps of the dates against the way most of them run. */
  readonly turns: number;
}

function datesBear(column: DateColumnFacts): Pick<Evidence, "outside" | "turns"> {
  let [outside, up, down] = [0, 0, 0];
  let before: string | null = null;
  for (const cell of column.cells) {
    const { reading, marks } = readDateCell(column, cell);
    if (reading.kind !== "value") continue;
    if (marks.includes("after-upload") || marks.includes("outside-period")) outside++;
    if (before !== null && reading.value > before) up++;
    if (before !== null && reading.value < before) down++;
    before = reading.value;
  }
  return { outside, turns: Math.min(up, down) };
}

/** Over every date column: which of them is the main one is no matter of evidence here. */
function evidenceOf({ balance, reading, dates }: SearchResult): Evidence {
  const columns = (dates?.columns ?? []).map(datesBear);
  return {
    adds: balance !== null && !!reading?.chronological,
    outside: columns.reduce((all, own) => all + own.outside, 0),
    turns: columns.reduce((all, own) => all + own.turns, 0),
  };
}

const supportsBetter = (a: Evidence, b: Evidence): boolean =>
  (a.adds && !b.adds) || a.outside < b.outside || a.turns < b.turns;

/** One variant of the answers that read the same: the first of them stands. */
function variantOf(
  group: readonly Leaf[],
  asked: readonly FieldName[],
  examples: readonly number[],
  prepared: Prepared,
  evidence: WeakMap<object, Evidence>,
): Variant {
  const [first] = group as [Leaf];
  const open = (leaf: Leaf) => leaf.result.open.map((field) => field.field);
  const still = open(first);
  const doubts = new Set(
    group
      .slice(1)
      .flatMap((leaf) => [
        ...differing(first.answers, leaf.answers),
        ...open(leaf).filter((field) => !still.includes(field)),
      ]),
  );
  // A balance alone is no question, but one that does not add up is told.
  if (still.includes("balance") || first.result.breaks) doubts.add("balance");
  const variant: Variant = {
    answers: first.answers,
    settles: [...new Set([...first.answered, ...asked.filter((field) => !still.includes(field))])],
    because: becauseOf(first, prepared),
    reads: examples.map((record) => first.rows.get(record) ?? null),
    doubts: [...doubts],
    left: first.result.open.filter((field) => field.field !== "balance"),
    ...(first.result.unreadMarks && { unreadMarks: first.result.unreadMarks }),
  };
  evidence.set(variant, evidenceOf(first.result));
  return variant;
}

/**
 * A pair of columns whose headers name opposite sides is taken with its direction in the same answer (ENG-06 FR 11):
 * each direction the columns admit is a variant of its own, so neither is taken unseen. Any other amount stays as read.
 */
function withDirections(run: Run, leaf: Leaf, prepared: Prepared): (Leaf | "spent")[] {
  const amount = leaf.answers.roles?.amount;
  const direction = leaf.result.open.find((open) => open.field === "direction");
  if (typeof amount !== "object" || !direction) return [leaf];
  const [first, second] = columnsOfAmount(amount).map((column) =>
    sideOfHeader(prepared.table.headers[column]!),
  );
  if (!first || !second || first === second) return [leaf];
  const taken = picks(direction, leaf.result, leaf.answers).flatMap(
    (answers) => run(answers, "direction", ["amount"]) ?? [],
  );
  return taken.length > 0 ? taken : [leaf];
}

/** One field on its own, the other fields left as they are. */
function fieldShown(
  run: Run,
  start: Leaf,
  open: OpenField,
  prepared: Prepared,
  evidence: WeakMap<object, Evidence>,
): FieldShown {
  const all = picks(open, start.result, start.answers);
  const groups = new Map<string, Leaf[]>();
  let unrun = 0;
  all.slice(0, MAX_FIELD_VARIANTS).forEach((answers, i) => {
    const read = run(answers, open.field, []);
    if (read === "spent") unrun++;
    if (!read || read === "spent") return;
    for (const leaf of open.field === "amount" ? withDirections(run, read, prepared) : [read]) {
      if (leaf === "spent") {
        unrun++;
        continue;
      }
      // Readings that show no money cannot be told to be the same.
      const money = [...leaf.rows.values()].some((row) => row.magnitude);
      const key = money ? signature(leaf) : `#${i}`;
      const group = groups.get(key);
      if (group) group.push({ ...leaf, rows: new Map() });
      else groups.set(key, [leaf]);
    }
  });
  const found = [...groups.values()];
  const examples = found.length > 0 ? examplesOf(found.map((group) => group[0]!)) : [];
  const asked = start.result.open.map((field) => field.field);
  return {
    field: open.field,
    variants: found.map((group) => variantOf(group, asked, examples, prepared, evidence)),
    examples,
    unshown: Math.max(0, all.length - MAX_FIELD_VARIANTS) + unrun,
  };
}

/** `profiles` only order the variants; the tests and the check of the descriptions give their own. */
export const readingsToShow = (
  input: SearchInput,
  profiles: readonly Profile[] = ENABLED_PROFILES,
  work: Work = newWork(),
): Shown => showReadings(readOnce(input, work), profiles, work);

/** One search without its variants: a caller that may search again shows only the reading it keeps. */
export type ReadOnce =
  | Extract<Shown, { kind: "refused" }>
  | {
      readonly kind: "read";
      readonly input: SearchInput;
      readonly prepared: Prepared;
      readonly result: SearchResult;
    };

export function readOnce(input: SearchInput, work: Work): ReadOnce {
  const prepared = prepare(input, work);
  // A person who names the columns knows there is money.
  if (!input.answers?.roles) {
    const reason = refusalOf(input, prepared.table);
    if (reason) return { kind: "refused", reason };
  }
  return { kind: "read", input, prepared, result: searchPrepared(input, prepared, work) };
}

export function showReadings(
  read: ReadOnce,
  profiles: readonly Profile[] = ENABLED_PROFILES,
  work: Work,
): Shown {
  if (read.kind === "refused") return read;
  const { input, prepared, result } = read;
  const answers = input.answers ?? { table: input.table.firstRecord };
  const start: Leaf = { answers, result, answered: [], rows: rowsOf(prepared, result) };
  // Nothing to choose between: what is open is typed or asked row by row. An old year is shown on the card, and no
  // whole reading takes its answer: it is never given unseen.
  const picking = pickable(result, []);
  if (!picking && !result.open.some((open) => open.field === "old-year")) return { kind: "settled", result };
  const run = runner(input, prepared, work);
  const evidence = new WeakMap<object, Evidence>();
  const holdsData = (column: number) =>
    prepared.table.data.some((record) => (input.cells[record]![column] ?? "").trim() !== "");
  const claims = claimsFor(prepared.table.headers, profiles, holdsData) ?? {};
  const ordered = (shown: Shown): Shown =>
    orderShown(shown, claims, (a, b) => supportsBetter(evidence.get(a)!, evidence.get(b)!));
  const groups = picking ? wholeReadings(run, start) : null;
  if (!groups) {
    const fields = result.open.map((open) => fieldShown(run, start, open, prepared, evidence));
    return ordered({ kind: "fields", result, fields });
  }
  const examples = examplesOf(groups.map((group) => group[0]!));
  const asked = result.open.map((field) => field.field);
  const variants = groups.map((group) => variantOf(group, asked, examples, prepared, evidence));
  return ordered({ kind: "rows", result, variants, examples });
}
