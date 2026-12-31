// Several accounts and sheets in one file (ENG-05@engine FR 5, 6, 8, 9, 11, 12; IMP-06@engine FR 4): which operations
// are of one account, and whether the account chosen for the import may take them. A split is proven by the balances or
// confirmed by the person; a block that is not the chosen account stays an open field. The result has no cell of the
// file beside the names and numbers of the accounts, and never a card number.
import { DomainError } from "@willowsum/domain-kernel";

import { chainDoubts } from "../direction/chain.ts";
import type { Check } from "../facts/checks.ts";
import { makeRule, type Rule } from "../facts/rule.ts";
import { timeOrder } from "../facts/ties.ts";
import { chainOf, mergeParts } from "./merge.ts";
import { compact, isOtherNumber, isPeriodName } from "./identity.ts";
import type { AccountsInput, FileMark, SkippedSheet } from "./input.ts";
import { readParts, type FileParts, type Part } from "./parts.ts";

export type { AccountsInput, AccountsTable, FileMark, SkippedSheet } from "./input.ts";

/** The owner of a block the person does not import. */
export const SKIP = "skip";

export type Split = "one" | "several";

export interface AccountsAnswers {
  readonly split?: Split;
  /** By block id: an account of the app or `SKIP`. */
  readonly owners?: ReadonlyMap<number, string>;
}

export type BlockMark =
  | "no-account-named"
  | "several-currencies"
  | "balance-breaks"
  | "order-unproven"
  | "rows-repeated"
  | "joined-by-balances";
export interface AccountBlock {
  readonly id: number;
  /** Its operation records, in file order. */
  readonly records: readonly number[];
  /** Its rows of money not read (`AccountsInput.waiting`), in file order. */
  readonly waiting: readonly number[];
  readonly sheets: readonly number[];
  readonly name: string | null;
  /** To be stored encrypted (ENG-05 FR 6); null for a card. */
  readonly number: string | null;
  readonly last4: string | null;
  readonly currency: string | null;
  /** The balance chain of each of its parts. */
  readonly checks: readonly Check[];
  readonly owner: Rule<string>;
  readonly marks: readonly BlockMark[];
}

export interface AccountsReading {
  readonly split: Rule<Split>;
  readonly blocks: readonly AccountBlock[];
  readonly skipped: readonly SkippedSheet[];
  readonly marks: readonly FileMark[];
  readonly review: boolean;
  readonly answers: AccountsAnswers;
}

export interface AccountsQuestion {
  readonly field: "list" | "one-or-several" | "owner";
  readonly block: number | null;
  readonly variants: readonly string[];
  /** A record to show. */
  readonly example: number;
}

export type AccountsErrorCode = "ACCOUNTS_INPUT_INVALID" | "ACCOUNTS_PROVEN" | "ACCOUNTS_NO_FIELD";

export class AccountsError extends DomainError {
  /** The block concerned; never a value of the file. */
  readonly at: number | null;

  constructor(code: AccountsErrorCode, at: number | null = null) {
    super(code, "The accounts of the file cannot be taken as given");
    this.at = at;
  }
}

/** The parts of one account, ordered by their first record. */
type Group = readonly Part[];

function check(input: AccountsInput): void {
  const starts = input.sheets.map((sheet) => sheet.start);
  const valid =
    starts[0] === 0 &&
    starts.every((start, i) => i === 0 || start >= starts[i - 1]!) &&
    starts.at(-1)! <= input.cells.length &&
    input.ledger.records.length === input.cells.length &&
    input.chosen?.id !== "" &&
    input.chosen?.id !== SKIP;
  if (!valid) throw new AccountsError("ACCOUNTS_INPUT_INVALID");
}

const ascending = (a: number, b: number): number => a - b;
const recordsOf = (parts: Group): number[] => parts.flatMap((part) => part.records).sort(ascending);
const named = (parts: Group): boolean => parts.some((part) => part.ref !== null);
const distinct = <T>(values: readonly (T | null | undefined)[]): T[] => [
  ...new Set(values.filter((value): value is T => value !== null && value !== undefined)),
];
const only = <T>(values: readonly (T | null | undefined)[]): T | null => {
  const found = distinct(values);
  return found.length === 1 ? found[0]! : null;
};

/** Whether the part's own balances prove that its rows are one account's. */
function holds(input: AccountsInput, part: Part): boolean {
  const chain = chainOf(input, part, part.records);
  if (chain?.state !== "passed" || chain.unlinked.length > 1) return false;
  const records = part.records.map((index) => input.ledger.records[index]!);
  if (part.order === "newest-first") records.reverse();
  // Rows ordered by their balances are no evidence for them (ENG-06 FR 4).
  const { moved } = timeOrder(
    input.ledger.records,
    records.map((record) => record.index),
    "after",
    "money",
  );
  const unlinked = new Set([...chain.unlinked, ...moved]);
  const linked = records.filter((record) => !unlinked.has(record.index));
  const doubts = chainDoubts({
    links: linked.length,
    linkedAmounts: linked.map((record) => record.amount!),
    balances: records.map((record) => record.balance),
    amounts: records.map((record) => record.amount),
    others: [],
    headerContradicts: false,
  });
  return doubts.length === 0;
}

/** Several blocks are proven when each is named and holds alone, and no table split in them holds as one. */
function proven(input: AccountsInput, groups: readonly Group[], marks: ReadonlySet<FileMark>): boolean {
  if (marks.size > 0 || !groups.every(named)) return false;
  // One number twice, in tables of other columns: one account, not two.
  const ids = groups.map((group) => `${group[0]!.ref?.key} ${[...group[0]!.codes].sort().join()}`);
  if (new Set(ids).size < ids.length) return false;
  const tables = new Map<number, Part[]>();
  for (const part of groups.flat()) {
    if (!holds(input, part)) return false;
    const list = tables.get(part.table);
    if (list) list.push(part);
    else tables.set(part.table, [part]);
  }
  return [...tables].every(
    ([table, parts]) =>
      table < 0 || parts.length === 1 || chainOf(input, parts[0]!, recordsOf(parts))?.state !== "passed",
  );
}

/**
 * The blocks are numbered by their first operation that needs no sum given; those with none come last, by their first
 * row. So a typed sum, which makes an operation of a row not read, leaves every number and the owner given to it.
 */
const inOrder = (input: AccountsInput) => {
  const first = (records: readonly number[]) => records.reduce((min, at) => Math.min(min, at), Infinity);
  const read = (parts: Group) => first(recordsOf(parts).filter((record) => !input.typable?.has(record)));
  const any = (parts: Group) => first(parts.flatMap((part) => [...part.records, ...part.waiting]));
  return (a: Group, b: Group): number => {
    const [x, y] = [read(a), read(b)];
    return x === y ? any(a) - any(b) : x - y;
  };
};

interface Splitting {
  readonly read: FileParts;
  readonly groups: readonly Group[];
  readonly rule: Rule<Split>;
}

/** Marks of a sign that «several» splits by, though nothing splits it unasked. */
const SPLITTABLE: readonly FileMark[] = ["doubtful-account-column", "several-cards", "headed-blocks"];

/** The blocks and the split rule, without the answer «one». */
function splitting(input: AccountsInput, several: boolean, isPeriod: (part: Part) => boolean): Splitting {
  const read = readParts(input, several);
  const groups = mergeParts(input, read.parts).sort(inOrder(input));
  const field = "account";
  let rule: Rule<Split>;
  if (groups.length < 2 && read.marks.size === 0) {
    rule = makeRule<Split>({ field, value: "one", basis: "proof", because: "one-reading" });
  } else if (groups.length > 1 && proven(input, groups, read.marks)) {
    rule = makeRule<Split>({ field, value: "several", basis: "proof", because: "balance-chain" });
  } else {
    // What cannot be split is only confirmed as one.
    const splittable = groups.length > 1 || SPLITTABLE.some((mark) => read.marks.has(mark));
    const periods = groups.every((group) => !named(group) && group.every(isPeriod));
    const oneFirst = groups.length < 2 || periods || read.marks.has("several-cards");
    const alive: Split[] = !splittable ? ["one"] : oneFirst ? ["one", "several"] : ["several", "one"];
    rule = makeRule<Split>({ field, value: null, basis: "open", because: "no-proof", alive });
  }
  return { read, groups, rule };
}

/** The split with the person's answer applied. */
function split(input: AccountsInput, answer: Split | undefined): Splitting {
  const isPeriod = (part: Part) => isPeriodName(input.sheets[part.sheet]!.name);
  const found = splitting(input, false, isPeriod);
  if (answer === undefined) return found;
  const { rule } = found;
  if (rule.basis === "proof") {
    if (rule.value !== answer) throw new AccountsError("ACCOUNTS_PROVEN");
    return found;
  }
  if (!rule.alive.includes(answer)) throw new AccountsError("ACCOUNTS_NO_FIELD");
  const given = makeRule<Split>({
    field: "account",
    value: answer,
    basis: "person",
    because: "person-answer",
  });
  if (answer === "several") return { ...splitting(input, true, isPeriod), rule: given };
  const all = found.read.parts;
  return { read: found.read, groups: all.length > 0 ? [all] : [], rule: given };
}

/** Whether two tables of the block print the same row: a copied sheet or overlapping periods count it twice. */
function repeats(input: AccountsInput, parts: Group): boolean {
  if (distinct(parts.map((part) => part.table)).length < 2) return false;
  const tableOf = new Map<string, number>();
  return parts.some(({ table, records }) =>
    records.some((index) => {
      const row = input.cells[index]!.join("\u0000");
      const seen = tableOf.get(row);
      if (seen === undefined) tableOf.set(row, table);
      return seen !== undefined && seen !== table;
    }),
  );
}

type Figures = Omit<AccountBlock, "owner">;

/** Tables joined by their balances, with a full number on some of them only: whose the rest is, nothing proves. */
function partlyNumbered(parts: Group): boolean {
  const tables = (of: Group) => distinct(of.map((part) => `${part.sheet} ${part.table}`)).length;
  const numbered = parts.filter((part) => part.ref?.strong && part.ref.number);
  return numbered.length > 0 && tables(numbered) < tables(parts);
}

function blockOf(
  input: AccountsInput,
  parts: Group,
  id: number,
  others: boolean,
  byPerson: boolean,
): Figures {
  const joined = !byPerson && distinct(parts.map((part) => part.table)).length > 1;
  const records = recordsOf(parts);
  const codes = distinct(parts.flatMap((part) => [...part.codes]));
  const currency = codes.length === 1 ? codes[0]! : null;
  const checks = parts.flatMap((part) => chainOf(input, part, part.records, String(id), currency) ?? []);
  const marks: BlockMark[] = [];
  if (others && !named(parts)) marks.push("no-account-named");
  if (codes.length > 1) marks.push("several-currencies");
  if (checks.some((chain) => chain.state === "failed")) marks.push("balance-breaks");
  const unordered = (part: Part) =>
    !part.order && part.records.some((index) => input.ledger.records[index]!.balance !== null);
  if (parts.some(unordered)) marks.push("order-unproven");
  if (repeats(input, parts)) marks.push("rows-repeated");
  // Two accounts whose balances happen to follow look the same: the card can say what joined the tables.
  if (joined && parts.some((part) => !part.ref?.strong)) marks.push("joined-by-balances");
  // Two accounts the person calls one have no number and no name of their own.
  const one = distinct(parts.map((part) => part.ref?.key)).length === 1;
  const refs = one ? parts.flatMap((part) => part.ref ?? []) : [];
  return {
    id,
    records: Object.freeze(records),
    waiting: Object.freeze(parts.flatMap((part) => part.waiting).sort(ascending)),
    sheets: Object.freeze(distinct(parts.map((part) => part.sheet)).sort(ascending)),
    name: one ? (parts.find((part) => part.name)?.name ?? null) : null,
    number: only(refs.map((found) => found.number)),
    last4: only(refs.map((found) => found.last4)),
    currency,
    checks: Object.freeze(checks),
    marks: Object.freeze(marks),
  };
}

/** What the file says about a block against the chosen account. */
function differs(parts: Group, chosen: NonNullable<AccountsInput["chosen"]>): boolean {
  const { number } = chosen;
  const otherNumber = !!number && parts.some(({ ref }) => ref !== null && isOtherNumber(ref, number));
  const codes = distinct(parts.flatMap((part) => [...part.codes]));
  const otherCurrency = codes.length > 1 || (!!chosen.currency && codes.some((c) => c !== chosen.currency));
  return otherNumber || otherCurrency;
}

interface Owners {
  /** The block that has the chosen account's number, or -1. */
  readonly same: number;
  readonly oneAccount: boolean;
  /** The person said «one account»: the tables are joined by that, not by balances. */
  readonly byPerson: boolean;
}

function ownerOf(input: AccountsInput, parts: Group, id: number, owners: Owners): Rule<string> {
  const field = "account";
  const { chosen } = input;
  if (!chosen) return makeRule({ field, value: null, basis: "open", because: "no-proof", alive: [SKIP] });
  if (owners.same === id)
    return makeRule({ field, value: chosen.id, basis: "proof", because: "same-number" });
  const other = differs(parts, chosen);
  if (owners.oneAccount && !other && (owners.byPerson || !partlyNumbered(parts)))
    return makeRule({ field, value: chosen.id, basis: "person", because: "chosen-account" });
  // Skipping is offered first: nothing of an open block goes into an account by a habit of accepting.
  return makeRule({ field, value: null, basis: "open", because: "no-proof", alive: [SKIP, chosen.id] });
}

/** The only block with the chosen account's full number, or -1. */
function sameNumber(input: AccountsInput, groups: readonly Group[], marks: ReadonlySet<FileMark>): number {
  const { chosen } = input;
  if (!chosen?.number || marks.size > 0) return -1;
  const number = compact(chosen.number);
  const found = groups.flatMap((parts, id) =>
    parts.some(({ ref }) => ref?.strong && ref.number && compact(ref.number) === number) ? [id] : [],
  );
  const [id] = found;
  return found.length === 1 && !differs(groups[id!]!, chosen) ? id! : -1;
}

function answered(rule: Rule<string>, answer: string, id: number): Rule<string> {
  if (answer === "") throw new AccountsError("ACCOUNTS_NO_FIELD", id);
  if (rule.basis === "proof") {
    if (answer === rule.value) return rule;
    if (answer !== SKIP) throw new AccountsError("ACCOUNTS_PROVEN", id);
  }
  return makeRule({ field: "account", value: answer, basis: "person", because: "person-answer" });
}

export function decideAccounts(input: AccountsInput, answers: AccountsAnswers = {}): AccountsReading {
  check(input);
  const { read, groups, rule } = split(input, answers.split);
  const byPerson = rule.basis === "person" && rule.value === "one";
  const proof = sameNumber(input, groups, read.marks);
  const guessed = !byPerson && proof >= 0 && partlyNumbered(groups[proof]!);
  const owners: Owners = {
    // Nothing proves an owner while the split is open, nor where a part of the block is joined by balances alone.
    same: rule.basis === "open" || guessed ? -1 : proof,
    byPerson,
    // One block of a split that is settled: the account the person imports into may take it. «One account» does
    // not say whose it is when the file names a number that is on no block.
    oneAccount: groups.length === 1 && rule.basis !== "open" && !read.unplaced,
  };
  for (const id of answers.owners?.keys() ?? []) {
    if (!Number.isInteger(id) || !groups[id]) throw new AccountsError("ACCOUNTS_NO_FIELD", id);
  }
  const blocks = groups.map((parts, id): AccountBlock => {
    let owner = ownerOf(input, parts, id, owners);
    const answer = answers.owners?.get(id);
    if (answer !== undefined) owner = answered(owner, answer, id);
    return Object.freeze({
      ...blockOf(input, parts, id, groups.length > 1, byPerson),
      owner,
    });
  });
  const review =
    rule.basis === "open" ||
    blocks.some(
      (block) => block.owner.basis === "open" || block.marks.some((mark) => mark !== "joined-by-balances"),
    ) ||
    read.skipped.some((sheet) => sheet.reason === "rows-unread");
  return Object.freeze({
    split: rule,
    blocks: Object.freeze(blocks),
    skipped: Object.freeze(read.skipped),
    marks: Object.freeze([...read.marks].sort()),
    review,
    answers: Object.freeze({ ...answers, ...(answers.owners && { owners: new Map(answers.owners) }) }),
  });
}

/** What the person is asked: the list of accounts first, then the owner of each block not settled. */
export function accountQuestions(reading: AccountsReading): AccountsQuestion[] {
  const questions: AccountsQuestion[] = [];
  const { split, blocks } = reading;
  if (split.basis === "open") {
    const all = blocks.every((block) => block.name !== null || block.last4 !== null);
    const field = all ? "list" : "one-or-several";
    questions.push({
      field,
      block: null,
      variants: split.alive,
      example: blocks[0]!.records[0] ?? blocks[0]!.waiting[0]!,
    });
  }
  for (const { id, owner, records, waiting } of blocks) {
    if (owner.basis !== "open") continue;
    const example = records[0] ?? waiting[0]!;
    questions.push({ field: "owner", block: id, variants: owner.alive, example });
  }
  return questions;
}

export function answerAccounts(
  input: AccountsInput,
  reading: AccountsReading,
  answer:
    | { readonly field: "split"; readonly value: Split }
    | { readonly field: "owner"; readonly block: number; readonly value: string },
): AccountsReading {
  // A new split makes new blocks, so the owners are asked again.
  if (answer.field === "split") return decideAccounts(input, { split: answer.value });
  const owners = new Map(reading.answers.owners);
  owners.set(answer.block, answer.value);
  return decideAccounts(input, { ...reading.answers, owners });
}
