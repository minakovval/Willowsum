/**
 * The new engine behind the neutral interface (ENG-12@engine FR 9, FR 13), as the product calls it: the upload check,
 * the old reading for the words and the country, the engine's reading of the whole file and the statement made of both.
 * In process, with no limit of time: a large folder is measured under an outer `timeout`. The engine takes no memory, so what is remembered is not passed;
 * it is given no currency, only the kind of the chosen account.
 *
 * A mark or an open field covers only what it is about. An unknown code stops the measure: it must neither cover nothing
 * nor everything unnoticed.
 */
import {
  parseStatement,
  readEngineFile,
  statementOfEngine,
} from "../../../src/modules/file-parsers/application/index.ts";
import type {
  EngineAnswers,
  EngineInput as NextInput,
  EngineOpenField,
  EnginePrevious,
  EngineReading,
} from "../../../src/modules/file-parsers/application/index.ts";
import { zlibUnzip } from "../../../src/modules/file-parsers/adapters/excel/unzip.ts";
import type {
  BlockMark,
  OpenField,
  OwedField,
  RecordMark,
  SearchOperation,
} from "../../../src/modules/file-parsers/domain/engine/index.ts";
import { FileRejectedError } from "../../../src/modules/file-storage/index.ts";
import { readsAsStatement } from "../../../src/modules/import-sessions/application/parse.ts";
import { MAX_FILE_ACCOUNTS } from "../../../src/modules/import-sessions/domain/parse.ts";
import { inProcessInspector, NOT_READ, todayReading } from "./engine-today.ts";
import type {
  BalanceState,
  Engine,
  EngineInput,
  Outcome,
  Property,
  ReadOperation,
  Reading,
} from "./reading.ts";

export type FieldName =
  OpenField["field"] | OwedField | "encoding" | "delimiter" | "account-currency" | "accounts-split" | "owner";

/** What an open field is about. */
export const FIELD_COVERS: Readonly<Record<FieldName, readonly Property[]>> = {
  encoding: ["date", "amount", "sign", "text"],
  delimiter: ["date", "amount", "sign", "currency", "missing", "extra", "text"],
  "money-or-debt": ["sign"],
  "balance-sign": ["sign"],
  direction: ["sign"],
  number: ["amount"],
  "date-order": ["date"],
  year: ["date"],
  "primary-date": ["date"],
  "old-year": ["date"],
  amount: ["amount", "sign"],
  "row-amount": ["amount", "sign"],
  // Which column holds the balance changes no operation.
  balance: [],
  currency: ["currency"],
  "account-currency": ["currency"],
  "row-currency": ["currency"],
  state: ["extra", "missing"],
  "record-class": ["extra", "missing"],
  fee: ["amount"],
  "accounts-split": ["account"],
  owner: ["account"],
};

/** Fields that ask because an answer is not proven, not because something is unreadable (FR 4). */
const READABLE: ReadonlySet<FieldName> = new Set(["row-amount", "row-currency"]);

type OperationMark = SearchOperation["marks"][number] | RecordMark;

/** What a mark on an operation or on a line of the report is about. */
export const MARK_COVERS_NEXT: Readonly<Record<OperationMark, readonly Property[]>> = {
  "date-from-row-above": ["date"],
  pending: [],
  "doubtful-quote": ["text", "missing"],
  "possible-header": ["extra", "missing"],
  "possible-total": ["extra", "missing"],
  "possible-balance": ["extra", "missing"],
  "amount-column-open": ["amount", "sign"],
  "no-amount": ["amount", "sign"],
  "currency-open": ["currency"],
  "no-code-in-row": ["currency"],
  "row-code-differs": ["currency"],
  // The purchase's currency is no property of the operation on the account.
  "original-currency-unknown": [],
  "rate-mismatch": ["amount"],
  "beyond-currency-digits": ["amount", "currency"],
  "fee-unchecked": ["amount"],
  "state-unplaced": ["extra"],
  "outside-period": ["date"],
  "before-1970": ["date"],
  "after-upload": ["date"],
  "not-yet-posted": ["date"],
  "year-doubtful": ["date"],
  "month-doubtful": ["date"],
  "year-place-doubtful": ["date"],
  "calendar-inferred": ["date"],
  "conflicting-orders": ["date"],
};
const UNPROVEN_MARKS: ReadonlySet<string> = new Set(["amount-column-open", "currency-open"]);

/** The marks of an account block reach the person as no question and no mark of a row. */
export const BLOCK_COVERS: Readonly<Record<BlockMark, readonly Property[]>> = {
  "no-account-named": [],
  "several-currencies": [],
  "balance-breaks": [],
  "order-unproven": [],
  "rows-repeated": [],
  "joined-by-balances": [],
};

function known<K extends string>(table: Readonly<Record<K, readonly Property[]>>, code: string): K {
  if (!Object.hasOwn(table, code)) throw new Error(`the measure knows no code «${code}» of the new engine`);
  return code as K;
}

/** Fields the person meets as no question of the card (FR 12). */
export const UNCOUNTED: ReadonlySet<string> = new Set(["owner", "account-currency"]);

/** The questions of the card: whose an account is comes after it (FR 12). */
const askedOf = (open: readonly EngineOpenField[]): EngineOpenField[] =>
  open.filter((f) => f.blocks && !UNCOUNTED.has(f.field));

/** `deadEnd` — following the answers ends at a question with no variant (`followed`). */
export function outcomeOfFields(open: readonly EngineOpenField[], deadEnd: boolean): Outcome {
  if (deadEnd) return "rules";
  const asked = askedOf(open);
  return asked.length === 0 ? "none" : asked.length === 1 ? "one-tap" : "several";
}

export function balanceOfReading({ tables, status }: EngineReading): BalanceState {
  const { groups } = status;
  if (groups.length > 0 && groups.every((g) => g.status.startsWith("verified"))) return "verified";
  const printed =
    tables.some((t) => t.roles.balance !== null) ||
    groups.some((g) => g.opening !== null || g.closing !== null);
  return printed ? "unverified" : "no-balances";
}

type Group = EngineReading["status"]["groups"][number];

/** Some check of this group's printed balances can be made: two rows with a balance, or both printed ends. */
function linked({ tables, blocks }: EngineReading, group: Group): boolean {
  if (group.opening !== null && group.closing !== null) return true;
  const rows = tables
    .flatMap((t) => t.operations)
    .filter(
      (o) =>
        o.balance !== null &&
        o.amount !== null &&
        !o.pending &&
        (group.currency === null || o.currency === group.currency) &&
        (group.account === null || blocks.find((b) => b.id === o.block)?.owner.value === group.account),
    );
  return rows.length > 1;
}

/**
 * No check of a printed balance fails (a failed one is «mismatch») and at least one was made: the file is «Перевірено»,
 * or the rows are only not all covered, as when no opening balance is printed (ENG-07 FR 2).
 */
export function balancesAgreeOf(reading: EngineReading): boolean {
  const { groups } = reading.status;
  if (groups.some((g) => g.status === "mismatch")) return false;
  if (balanceOfReading(reading) === "verified") return true;
  return groups.some((g) => g.reason === "not-covered" && linked(reading, g));
}

interface Cover {
  readonly proof: Set<Property>;
  readonly other: Set<Property>;
}
const cover = (): Cover => ({ proof: new Set(), other: new Set() });
const add = (into: Set<Property>, more: readonly Property[]): void => more.forEach((p) => into.add(p));
const coversIn = ({ proof, other }: Cover): { covers: Property[]; unproven: Property[] } => ({
  covers: [...new Set([...proof, ...other])],
  unproven: [...proof].filter((p) => !other.has(p)),
});

type Statement = ReturnType<typeof statementOfEngine>;

/** The statement and the engine's marks and open fields as the measure's reading. */
export function nextReading(reading: EngineReading, { parsed }: Statement): Reading {
  // What today's import shows of these events: their flags, the rows it would not write and the file's flags.
  const shown = todayReading(parsed);
  const events = parsed.events.events;
  const own = events.map(() => cover());
  const file = cover();
  const taken = (into: Cover, from: { covers: readonly Property[]; unproven?: readonly Property[] }) => {
    add(into.proof, from.unproven ?? []);
    add(
      into.other,
      from.covers.filter((p) => !from.unproven?.includes(p)),
    );
  };
  taken(file, shown);
  shown.operations.forEach((o, i) => taken(own[i]!, o));

  const rowAt = new Map(events.map((e, i) => [e.row, i]));
  const mark = (row: number, codes: readonly string[], inNoReading = false): void => {
    const at = rowAt.get(row);
    for (const code of codes) {
      const about = MARK_COVERS_NEXT[known(MARK_COVERS_NEXT, code)];
      // A lost row can be on no operation: only the file can say so.
      if (inNoReading && about.includes("missing")) file.other.add("missing");
      if (at === undefined) continue;
      const on = UNPROVEN_MARKS.has(code) ? own[at]!.proof : own[at]!.other;
      add(
        on,
        about.filter((p) => p !== "missing"),
      );
    }
  };
  const operations = reading.tables.flatMap((t) => t.operations.map((o) => ({ ...o, table: t.firstRecord })));
  for (const o of operations) mark(o.row, o.marks);
  for (const line of reading.report) mark(line.row, line.marks, true);
  for (const block of reading.blocks) for (const code of block.marks) known(BLOCK_COVERS, code);
  // The measure withholds the account's currency, so a row without one claims none, whatever else is wrong with it.
  events.forEach((e, i) => {
    if (e.currency === null) own[i]!.other.add("currency");
  });

  for (const field of reading.open) {
    const name = known(FIELD_COVERS, field.field);
    const about = name === "encoding" && !field.blocks ? (["text"] as const) : FIELD_COVERS[name];
    const tables = field.tables ?? (field.table === null ? null : [field.table]);
    const scoped = operations.filter(
      (o) =>
        (name === "owner" ? o.block === field.block : tables === null || tables.includes(o.table)) &&
        (name !== "row-amount" || o.amount === null) &&
        (name !== "row-currency" || o.currency === null) &&
        (name !== "record-class" || o.record === field.example),
    );
    const kind = READABLE.has(name) ? "other" : "proof";
    const emptied = tables !== null && !operations.some((o) => tables.includes(o.table));
    if (tables === null && name !== "owner") {
      add(file[kind], about);
      // The judge looks for a mark on a description on its row alone.
      if (about.includes("text")) own.forEach((o) => o[kind].add("text"));
    } else if (emptied) add(file[kind], ["missing"]);
    else {
      if (about.includes("missing")) file[kind].add("missing");
      for (const o of scoped) {
        const at = rowAt.get(o.row);
        if (at !== undefined)
          add(
            own[at]![kind],
            about.filter((p) => p !== "missing"),
          );
      }
    }
  }

  // Rows with money that are in no reading.
  const unread = reading.report.some((line) => line.class === "unrecognised");
  const sheets = reading.skippedSheets.some((s) => s.reason === "rows-unread");
  if (reading.unplaced.length > 0 || unread || sheets) file.other.add("missing");
  if (reading.status.status === "mismatch") add(file.other, ["missing", "extra"]);

  return {
    read: true,
    ...coversIn(file),
    // Of the fields of this reading alone; `nextEngine` follows the answers.
    outcome: outcomeOfFields(
      reading.open,
      askedOf(reading.open).some((f) => f.variants.length === 0),
    ),
    balance: balanceOfReading(reading),
    balancesAgree: balancesAgreeOf(reading),
    offered: null,
    operations: shown.operations.map((o, i) => ({ ...o, ...coversIn(own[i]!) })),
  };
}

/** Answers of a variant put over those given before: by table and by account, the later one stands. */
export function merged(before: EngineAnswers, more: EngineAnswers): EngineAnswers {
  const tables = { ...before.tables };
  for (const [key, value] of Object.entries(more.tables ?? {})) tables[key] = { ...tables[key], ...value };
  const owners = { ...before.accounts?.owners, ...more.accounts?.owners };
  const accounts = { ...before.accounts, ...more.accounts, owners };
  return { ...before, ...more, accounts, tables };
}

export type Attempt =
  | { readonly reading: Reading; readonly engine?: EngineReading; readonly statement?: Statement }
  | { readonly reading: typeof NOT_READ; readonly engine?: undefined; readonly statement?: undefined };

/** Answers to the card asked field by field. */
const MAX_STEPS = 8;

/** A file this engine does not read offers nothing: its right reading is not first, and the rate is still measured. */
const REFUSED: Reading = { ...NOT_READ, offered: [] };

type Old = Awaited<ReturnType<typeof parseStatement>>;

/** The engine's reading and its statement; null — it failed on the file, which the product then refuses. */
function engineOf(
  bytes: Uint8Array,
  input: NextInput,
  old: Old,
  answers: EngineAnswers,
): { engine: EngineReading; statement: Statement } | null {
  try {
    const engine = readEngineFile(bytes, input, answers, zlibUnzip);
    return { engine, statement: statementOfEngine(old, engine, input.account?.holds ?? null, false, null) };
  } catch {
    return null;
  }
}

function attempt(bytes: Uint8Array, input: NextInput, old: Old, answers: EngineAnswers): Attempt {
  const made = engineOf(bytes, input, old, answers);
  if (made === null) return { reading: REFUSED };
  const { engine, statement } = made;
  const accounts = engine.blocks.filter(({ owner }) => owner.value !== "skip");
  if (engine.refused || accounts.length > MAX_FILE_ACCOUNTS) return { reading: REFUSED };
  if (statement.parsed.events.events.length === 0) return { reading: REFUSED };
  return { reading: nextReading(engine, statement), engine, statement };
}

export interface Followed {
  /** A question of the card is left that has no variant, or an answer leaves the file not read. */
  readonly deadEnd: boolean;
  /** The reading with every question answered; null — there is none. */
  readonly operations: readonly ReadOperation[] | null;
}

/**
 * The first variant of each blocking field that has one, one field after another, each step reading the file again: a
 * field with no variant yet may get variants, or go, once another is answered.
 */
export function followed(start: Attempt, read: (answers: EngineAnswers) => Attempt): Followed {
  let current = start;
  let answers: EngineAnswers = {};
  for (let step = 0; ; step++) {
    if (!current.reading.read) return { deadEnd: true, operations: null };
    const open = askedOf(current.engine?.open ?? []);
    const next = open.find((f) => f.variants.length > 0);
    if (!next) {
      const deadEnd = open.length > 0;
      return { deadEnd, operations: deadEnd ? null : current.reading.operations };
    }
    if (step === MAX_STEPS) return { deadEnd: open.some((f) => f.variants.length === 0), operations: null };
    answers = merged(answers, next.variants[0]!.answers);
    current = read(answers);
  }
}

const DEBT_KINDS: ReadonlySet<string> = new Set(["credit-card", "loan"]);

/** The new engine opened on one file: its reading with no answer, and again with the answers given. */
export interface Session {
  readonly first: Attempt;
  read(answers: EngineAnswers): Attempt;
}

/** A file as the product calls the engine on it; null — the product refuses it before any reading. */
export function nextSession(inspector = inProcessInspector()) {
  const oldOf = async (bytes: Uint8Array, input: EngineInput): Promise<Old | null> => {
    try {
      const { format } = await inspector.inspect(bytes);
      if (!readsAsStatement(format as Parameters<typeof readsAsStatement>[0])) return null;
    } catch (error) {
      if (error instanceof FileRejectedError) return null;
      throw error;
    }
    try {
      const kind = input.accountKind;
      return await parseStatement(
        new Uint8Array(bytes),
        {},
        {
          ...(kind === null ? {} : { account: { currencies: [], multiCurrency: true, kind } }),
          today: input.uploadDate,
        },
      );
    } catch {
      // The product refuses a file its old reading fails on.
      return null;
    }
  };

  const inputOf = (input: EngineInput, old: Old, previous: EnginePrevious | null): NextInput => ({
    uploadedOn: input.uploadDate,
    country: old.events.country?.code ?? null,
    account:
      input.accountKind === null
        ? null
        : { id: "chosen", holds: DEBT_KINDS.has(input.accountKind) ? "debt" : "money" },
    previous,
  });

  /** As the product's `previousOf`, from this engine's own reading, and only of a proven balance. */
  const previousOf = async (input: EngineInput): Promise<EnginePrevious | null> => {
    const bytes = input.previousStatement;
    if (bytes === null || input.accountKind === null || DEBT_KINDS.has(input.accountKind)) return null;
    const old = await oldOf(bytes, input);
    if (old === null) return null;
    const { reading, statement } = attempt(bytes, inputOf(input, old, null), old, {});
    if (!statement || reading.balance !== "verified") return null;
    const bounds = statement.parsed.checks.bounds;
    if (!bounds?.end || bounds.closing === null) return null;
    return {
      account: "chosen",
      currency: bounds.currency,
      closing: bounds.closing,
      lastDate: bounds.end,
      rows: [],
    };
  };

  return async (bytes: Uint8Array, input: EngineInput): Promise<Session | null> => {
    const old = await oldOf(bytes, input);
    if (old === null) return null;
    const asked = inputOf(input, old, await previousOf(input));
    const read = (answers: EngineAnswers) => attempt(bytes, asked, old, answers);
    return { first: read({}), read };
  };
}

export function nextEngine(inspector = inProcessInspector()): Engine {
  const open = nextSession(inspector);
  return {
    name: "next",
    async read(bytes, input) {
      const session = await open(bytes, input);
      if (session === null || !session.first.reading.read) return REFUSED;
      const { first } = session;
      // Read only where the measure asks, as each step reads the file again.
      let walk: Followed | undefined;
      const walked = () => (walk ??= followed(first, session.read));
      return {
        ...first.reading,
        get outcome() {
          return outcomeOfFields(first.engine!.open, walked().deadEnd);
        },
        get offered() {
          const { operations } = walked();
          return operations === null ? [] : [operations];
        },
      };
    },
  };
}
