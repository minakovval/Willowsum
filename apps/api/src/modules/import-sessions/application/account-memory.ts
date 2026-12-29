// ENG-09@engine FR 3, FR 4, FR 5, FR 12: what a person confirmed of a file read by the new engine, as account memory keeps
// it, and what memory offers for the open fields of a later file. Pure over the engine's reading and the memory's port.
// Memory never changes the reading a person sees: it only offers answers, which the person sends like any others.
import {
  alignName,
  isAccountFormatWord,
  type Confirmed,
  type FileTable,
  type FoundFormat,
  type Recall,
} from "../../import-recipes/index.ts";
import type {
  EngineAnswers,
  EngineOpenField,
  EngineReading,
  EngineTable,
  EngineTableAnswers,
} from "../../file-parsers/index.ts";
import { derivedId } from "./account-ids.ts";
import { checkAgainstAccount, type CheckedField, type CheckInput } from "./account-history.ts";
import { without } from "./engine-answers.ts";

/** The words of one list that are kept, and the different tables one file is searched for. */
const WORDS = 50;
const SEARCHES = 20;
/** A state word the engine masked: only its record is told, so it names no word of another file. */
const BY_RECORD = /^#\d+$/;

/** One open field as memory fills it; `answers` hold this field alone and are empty for «format-changed» (FR 4) and
 * «differs-this-time» (FR 9). */
export interface RememberedField {
  readonly field: string;
  readonly answers: EngineAnswers;
  readonly mark: "as-previous" | "format-changed" | "differs-this-time";
  /** A sign rule's or the states' columns, from 1: the answer is for these alone (FR 1). */
  readonly columns?: readonly number[];
  /** Open only once other hints are given: the reading a person sees does not show it yet. */
  readonly underHints?: true;
}

/** What memory offers for one table of a parse; its version stays with the batch (FR 5). */
export interface RememberedTable {
  readonly table: number;
  readonly format: { readonly id: string; readonly version: number };
  /** The format's number within the account. */
  readonly number: number;
  readonly similarity: number;
  /** The file's columns that changed or appeared, from 0. */
  readonly changedColumns: readonly number[];
  readonly fields: readonly RememberedField[];
  /** FR 9: false — not checked against the account's operations; absent — nothing was compared. */
  readonly checked?: boolean;
}

export function fileTableOf(table: EngineTable): FileTable {
  const columns = [...table.columns].sort((a, b) => a.column - b.column);
  return {
    headed: columns.some((c) => c.header !== null && alignName(c.header) !== null),
    columns: columns.map(({ header }) => ({
      header,
      look: { type: null, dateOrder: null, decimalMark: null, signNotation: null },
    })),
  };
}

type Fields = {
  -readonly [K in keyof Confirmed["fields"]]: Confirmed["fields"][K];
};

type Read = Pick<EngineReading, "tables" | "status" | "entered" | "rejected">;

/** What the person's used answers and the file's proof tell of one table; null — nothing has a ground. */
function confirmedOf(table: EngineTable, used: EngineAnswers, read: Read): Confirmed | null {
  const own: EngineTableAnswers = used.tables?.[String(table.firstRecord)] ?? {};
  const columnsOf = (role: string) => table.columns.filter((c) => c.role === role).map((c) => c.column + 1);
  const fields: Fields = {};
  const put = (
    name: keyof Fields,
    value: unknown,
    columns: number[],
    ground: "person" | "proof" = "person",
  ) => {
    fields[name] = { ground, value, columns };
  };
  if (used.encoding !== undefined) put("encoding", used.encoding, []);
  if (used.delimiter !== undefined) put("delimiter", used.delimiter, []);

  const proven =
    !own.roles &&
    !read.entered &&
    read.status.groups.length > 0 &&
    read.status.groups.every(({ status }) => status.startsWith("verified"));
  const roles = own.roles ?? (proven ? table.roles : undefined);
  const ground = own.roles ? "person" : "proof";
  const amount = roles?.amount ?? null;
  const amounts =
    amount === null ? [] : typeof amount === "number" ? [amount + 1] : [amount.out + 1, amount.in + 1];
  if (roles && amount !== null) {
    put("amount", typeof amount === "number" ? "single" : "debit-credit", amounts, ground);
    const balance = roles.balance;
    put("balance", balance === null ? "none" : "printed", balance === null ? [] : [balance + 1], ground);
  }

  const date = own.primaryDate ?? table.roles.date;
  if (own.dateOrder !== undefined && date !== null) put("dateOrder", own.dateOrder, [date + 1]);
  if (own.primaryDate !== undefined) put("primaryDate", null, [own.primaryDate + 1]);
  if (own.number !== undefined && amounts.length > 0) put("number", own.number, amounts);

  // An answer about one row is never remembered; with both a table's and a type's answer none is told to be the one used.
  const whole = own.direction?.flatMap((a) => (a.field === "table" ? [a.value] : [])) ?? [];
  const types = own.direction?.flatMap((a) => (a.field === "type" ? [a] : [])) ?? [];
  if (whole.length > 0 && types.length === 0 && amounts.length > 0)
    put("direction", { rule: whole[0] }, amounts);
  const marks = columnsOf("direction");
  if (whole.length === 0 && marks.length === 1) {
    const kept = types
      .filter((a) => isAccountFormatWord(a.type))
      .slice(0, WORDS)
      .map((a) => ({ value: a.type, side: a.value }));
    // Every word dropped is still told: memory then keeps no older rule in place of the person's last answer.
    if (types.length > 0) put("direction", { rule: "type", types: kept }, marks);
  }

  const balanceColumn = own.roles?.balance ?? table.roles.balance;
  if (own.moneyOrDebt !== undefined && typeof balanceColumn === "number")
    put("balanceMeaning", own.moneyOrDebt, [balanceColumn + 1]);
  if (own.currency?.kind === "one") put("currency", own.currency, []);
  const currencies = columnsOf("currency");
  if (own.currency?.kind === "by-row" && currencies.length === 1) put("currency", own.currency, currencies);
  const fees = columnsOf("fee");
  if (own.feeIncluded !== undefined && fees.length === 1)
    put("fee", own.feeIncluded ? "included" : "separate", fees);
  const states = (own.states ?? [])
    .filter((s) => !BY_RECORD.test(s.value) && isAccountFormatWord(s.value))
    .slice(0, WORDS);
  const stateColumns = columnsOf("state");
  if (states.length > 0 && stateColumns.length > 0) put("states", states, stateColumns);

  return Object.keys(fields).length > 0 ? { table: fileTableOf(table), fields } : null;
}

/**
 * What one applied file tells the memory of one account (FR 1, FR 12): `rows` — the rows of the file that went into it.
 * `answers` are the kept ones; only what the reading used counts. Tables of one look and one content are told once.
 */
export function rememberable(
  read: Read,
  answers: EngineAnswers,
  rows: ReadonlySet<number>,
  batchFileId: string,
): { readonly source: string; readonly confirmed: Confirmed }[] {
  const used = without(answers, read.rejected).answers;
  const out: { source: string; confirmed: Confirmed }[] = [];
  const told = new Set<string>();
  for (const table of read.tables) {
    if (out.length >= SEARCHES) break;
    if (!table.operations.some(({ row }) => rows.has(row))) continue;
    const confirmed = confirmedOf(table, used, read);
    const content = JSON.stringify(confirmed);
    if (!confirmed || told.has(content)) continue;
    told.add(content);
    const source =
      out.length === 0 ? batchFileId : derivedId(`account-memory:${batchFileId}:${table.firstRecord}`);
    out.push({ source, confirmed });
  }
  return out;
}

/** The open field of the engine that each remembered field answers, and the answer it takes. */
const OPEN = {
  number: ["number", "number"],
  "date-order": ["dateOrder", "dateOrder"],
  "primary-date": ["primaryDate", "primaryDate"],
  amount: ["amount", "roles"],
  balance: ["balance", "roles"],
  direction: ["direction", "direction"],
  fee: ["fee", "feeIncluded"],
  state: ["states", "states"],
  "balance-meaning": ["balanceMeaning", "moneyOrDebt"],
  currency: ["currency", "currency"],
  encoding: ["encoding", "encoding"],
  delimiter: ["delimiter", "delimiter"],
} as const;
type OpenName = keyof typeof OPEN;

/** A hint being tried: the table it is for and the answer it gives. */
interface Hint {
  readonly id: string;
  readonly table: number;
  readonly field: OpenName;
  /** Null for an answer of the whole file. */
  readonly of: number | null;
  /** What is offered when the engine takes it. */
  readonly offer: RememberedField;
  /** The batch's earlier reading offered it: the engine has taken it once. */
  readonly held: boolean;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const answerKey = (field: OpenName) => OPEN[field][1];

/** The states of a variant answer this field's word last. */
const wordOf = (variant: EngineAnswers, table: number) => variant.tables?.[String(table)]?.states?.at(-1);

const tableHint = (table: number, key: keyof EngineTableAnswers, value: unknown): EngineAnswers => ({
  tables: { [String(table)]: { [key]: value } as EngineTableAnswers },
});

/** The answer of an open field that memory gives, taken from what the field offers itself; null — none. */
export function hintOf(open: EngineOpenField, table: number, recalled: Recall): EngineAnswers | null {
  // The year, the row questions and the questions about accounts are in no memory and no template.
  if (!Object.hasOwn(OPEN, open.field)) return null;
  const field = open.field as OpenName;
  const [name] = OPEN[field];
  const found = recalled[name];
  if (!found || "empty" in found) return null;
  const { value, columns } = found;
  const variants = open.variants.map((v) => v.answers);
  const own = (v: EngineAnswers) => v.tables?.[String(table)];
  if (field === "encoding" || field === "delimiter")
    return variants.some((v) => v[field] === value) ? { [field]: value as string } : null;
  if (field === "amount" || field === "balance") {
    // The roles are one answer: every remembered half must match, and what is not remembered must not differ.
    const held = (half: "amount" | "balance") => {
      const r = recalled[half];
      return r && !("empty" in r) ? r : null;
    };
    // FR 4: one answer fills both columns, so a changed half leaves the other unfilled too.
    if ([recalled.amount, recalled.balance].some((r) => r && "empty" in r)) return null;
    const [amount, balance] = [held("amount"), held("balance")];
    const matching = variants.flatMap((v) => {
      const roles = own(v)?.roles;
      if (!roles) return [];
      const read = typeof roles.amount === "number" ? [roles.amount] : [roles.amount.out, roles.amount.in];
      if (
        amount &&
        !same(
          read.map((c) => c + 1),
          amount.columns,
        )
      )
        return [];
      if (balance && !same(roles.balance === null ? [] : [roles.balance + 1], balance.columns)) return [];
      return [roles];
    });
    return new Set(matching.map((r) => JSON.stringify(r))).size === 1
      ? tableHint(table, "roles", matching[0])
      : null;
  }
  if (field === "state") {
    const words = value as { value: string; meaning: string }[];
    const state = variants
      .map((v) => wordOf(v, table))
      .find((s) => s && words.some((w) => w.value === s.value && w.meaning === s.meaning));
    return state ? tableHint(table, "states", [state]) : null;
  }
  if (field === "direction") {
    const rule = value as { rule: string; types?: { value: string; side: "in" | "out" }[] };
    if (rule.rule === "type") {
      // The engine names no types of a file: a word it does not have makes it reject the answer, and there is no hint.
      if (variants.length > 0 || !rule.types) return null;
      return tableHint(
        table,
        "direction",
        rule.types.map((t) => ({ field: "type", type: t.value, value: t.side })),
      );
    }
    const answer = variants
      .flatMap((v) => own(v)?.direction ?? [])
      .find((a) => a.field === "table" && a.value === rule.rule);
    return answer ? tableHint(table, "direction", [answer]) : null;
  }
  const wanted = field === "primary-date" ? columns[0]! - 1 : field === "fee" ? value === "included" : value;
  if (field === "fee" && value === "none") return null;
  const key = answerKey(field) as
    "number" | "dateOrder" | "primaryDate" | "feeIncluded" | "moneyOrDebt" | "currency";
  return variants.some((v) => same(own(v)?.[key], wanted)) ? tableHint(table, key, wanted) : null;
}

/** FR 1, EC 9: a sign rule and state words are not carried to another column than the one they were given for. */
function onItsColumn(
  offer: Pick<RememberedField, "field" | "columns" | "answers">,
  table: EngineTable | undefined,
  person: EngineAnswers,
): boolean {
  const { field, columns, answers } = offer;
  if (!columns || !table || (field !== "direction" && field !== "state")) return true;
  const key = String(table.firstRecord);
  const byType = answers.tables?.[key]?.direction?.[0]?.field === "type";
  let now: number[];
  if (field === "state" || byType) {
    const role = field === "state" ? "state" : "direction";
    now = table.columns.filter((c) => c.role === role).map((c) => c.column);
  } else {
    const amount = person.tables?.[key]?.roles?.amount ?? table.roles.amount;
    // Not told yet: the sum's own hint is what this one stands on.
    if (amount === null) return true;
    now = typeof amount === "number" ? [amount] : [amount.out, amount.in];
  }
  return same(
    now.map((c) => c + 1),
    columns,
  );
}

/** The open fields of one table that have no answer of the person's; the file's own go with `withFile`. */
function openOf(
  reading: EngineReading,
  table: number,
  withFile: boolean,
  person: EngineAnswers,
): { readonly open: EngineOpenField; readonly id: string }[] {
  return reading.open.flatMap((open) => {
    if (!Object.hasOwn(OPEN, open.field)) return [];
    const field = open.field as OpenName;
    const file = field === "encoding" || field === "delimiter";
    if (file ? !withFile : open.table !== table) return [];
    if (file) return person[field] === undefined ? [{ open, id: `|${field}` }] : [];
    const own = person.tables?.[String(table)];
    if (field === "state") {
      const word = open.variants.map((v) => wordOf(v.answers, table)?.value).find(Boolean);
      if (word === undefined || BY_RECORD.test(word) || own?.states?.some((s) => s.value === word)) return [];
      return [{ open, id: `${table}|state|${word}` }];
    }
    // The roles answer both the amount and the balance.
    return own?.[answerKey(field) as keyof EngineTableAnswers] === undefined
      ? [{ open, id: `${table}|${field}` }]
      : [];
  });
}

/** The person's answers with the hints laid over them; a list takes each hint's item beside the person's. */
function withHints(person: EngineAnswers, hints: readonly RememberedField[]): EngineAnswers {
  const file: Record<string, unknown> = {};
  const tables = structuredClone({ ...person.tables }) as Record<string, Record<string, unknown>>;
  for (const { answers } of hints) {
    for (const [key, value] of Object.entries(answers)) if (key !== "tables") file[key] = value;
    for (const [table, own] of Object.entries(answers.tables ?? {})) {
      const into = (tables[table] ??= {});
      for (const [key, value] of Object.entries(own)) {
        into[key] =
          key === "states" || key === "direction"
            ? [...((into[key] as unknown[] | undefined) ?? []), ...(value as unknown[])]
            : value;
      }
    }
  }
  return {
    ...person,
    ...file,
    ...(Object.keys(tables).length > 0 && { tables: tables as Record<string, EngineTableAnswers> }),
  };
}

const rows = (reading: EngineReading) =>
  reading.tables.reduce((sum, { operations }) => sum + operations.length, 0);

/** The fields a prior hint may still be offered for: those of the batch's version that are open and unanswered. */
function kept(prior: RememberedTable, open: EngineOpenField, table: number): RememberedField | undefined {
  return prior.fields.find((f) => {
    if (f.field !== open.field) return false;
    if (f.field !== "state" || f.mark === "format-changed") return true;
    const state = wordOf(f.answers, table);
    return open.variants.some((v) => wordOf(v.answers, table)?.value === state?.value);
  });
}

export interface FillInput {
  /** The file's own account: its memory says nothing of a table of another (FR 3). Absent — no block is its own. */
  readonly accountId?: string;
  /** The memory of the account for one table; null — none is like it. */
  readonly find: (table: FileTable) => Promise<FoundFormat | null>;
  /** The engine's reading of the same file with other answers. */
  readonly read: (answers: EngineAnswers) => Promise<EngineReading>;
  /** The person's answers the file is read with. */
  readonly person: EngineAnswers;
  /** The reading the person sees, without hints. */
  readonly reading: EngineReading;
  /** What this batch's earlier reading offered: its version stays (FR 5). */
  readonly prior?: readonly RememberedTable[] | undefined;
  /** The most readings with hints: each is a whole reading of the file. */
  readonly reads: number;
  /** FR 9: what the hints are compared with; absent — nothing is. */
  readonly history?: Pick<CheckInput, "descriptions" | "currency" | "debt" | "operations" | "previousEnd"> & {
    /** The account could not be read: the hints stay, not checked. */
    readonly failed?: (error: unknown) => void;
  };
}

/** The tables with an operation in a block of another account, of one still open or of a skipped one. */
function notOwn({ tables, blocks }: EngineReading, accountId: string | undefined): number[] {
  const own = new Set(
    blocks.flatMap(({ id, owner }) => (owner.basis !== "open" && owner.value === accountId ? [id] : [])),
  );
  return tables.flatMap(({ firstRecord, operations }) =>
    operations.some(({ block }) => (block ?? null) !== null && !own.has(block!)) ? [firstRecord] : [],
  );
}

/**
 * FR 9 over the hints to be offered; null — nothing is compared: there is no hint, or each is the batch's own and was
 * compared when first offered.
 */
async function checked(
  input: FillInput,
  current: EngineReading,
  accepted: readonly Hint[],
  skip: ReadonlySet<number>,
) {
  const { history, reading, person, prior } = input;
  const known = (h: Hint) => h.held && prior?.find((p) => p.table === h.table)?.checked !== undefined;
  if (!history || accepted.length === 0) return null;
  // Compared under the hint the person has since answered otherwise: this reading was not.
  const otherwise = (prior ?? []).some((p) =>
    p.fields.some((f) => {
      const key = answerKey(f.field as OpenName);
      const at = (a: EngineAnswers) =>
        (a.tables?.[String(p.table)] as Record<string, unknown> | undefined)?.[key];
      const told = at(person);
      const offered = at(f.answers);
      return told !== undefined && offered !== undefined && !same(told, offered);
    }),
  );
  if (accepted.every(known)) return otherwise ? { checked: false, differs: new Set<CheckedField>() } : null;
  const offers = accepted.map(({ table, field, offer }) => ({ table, field, answers: offer.answers }));
  try {
    return await checkAgainstAccount({ ...history, current, reading, skip, person, offers });
  } catch (error) {
    history.failed?.(error);
    return { checked: false, differs: new Set<CheckedField>() };
  }
}

/**
 * The hints for the open fields of a file (FR 3): each is an answer the engine takes beside the person's own. The reading
 * is not changed. Where the hints refuse the file or lose operations, there are none.
 */
export async function fillFromMemory(input: FillInput): Promise<readonly RememberedTable[]> {
  const { reading, person } = input;
  if (reading.refused !== null) return [];
  const searches = new Map<string, FoundFormat | null>();
  const search = async (table: EngineTable) => {
    const shape = fileTableOf(table);
    const key = JSON.stringify(shape);
    if (!searches.has(key)) {
      if (searches.size >= SEARCHES) return null;
      searches.set(key, await input.find(shape));
    }
    return searches.get(key)!;
  };

  const tables = new Map<number, Omit<RememberedTable, "fields">>();
  const marked = new Map<string, { readonly table: number; readonly field: RememberedField }>();
  const accepted: Hint[] = [];
  const tried = new Set<string>();
  const foreign = new Set<number>();

  /** What memory has for the fields open in `current` and not tried yet. */
  const candidates = async (current: EngineReading, underHints: boolean): Promise<Hint[]> => {
    const out: Hint[] = [];
    for (const t of notOwn(current, input.accountId)) foreign.add(t);
    for (const [index, table] of current.tables.entries()) {
      const t = table.firstRecord;
      if (foreign.has(t)) continue;
      const open = openOf(current, t, index === 0, person).filter(({ id }) => !tried.has(id));
      if (open.length === 0) continue;
      const prior = input.prior?.find((p) => p.table === t);
      let found = await search(table);
      // Another format or version than the batch's own says nothing to this batch.
      if (prior && (found?.formatId !== prior.format.id || found.version !== prior.format.version))
        found = null;
      if (!prior && !found) continue;
      const header = prior ?? {
        table: t,
        format: { id: found!.formatId, version: found!.version },
        number: found!.number,
        similarity: found!.similarity,
        changedColumns: found!.changed.flatMap((c) => (c.column === null ? [] : [c.column - 1])),
      };
      tables.set(t, header);
      for (const { open: field, id } of open) {
        tried.add(id);
        const name = field.field as OpenName;
        const before = prior && kept(prior, field, t);
        const recalled = found?.recall[OPEN[name][0]];
        // A mark the batch already shows stays: its version and what it was compared with do (FR 5).
        if (before && before.mark !== "as-previous") {
          marked.set(id, { table: t, field: { field: name, answers: {}, mark: before.mark } });
          continue;
        }
        if (!before && recalled && "empty" in recalled) {
          if (recalled.empty === "format-changed")
            marked.set(id, { table: t, field: { field: name, answers: {}, mark: "format-changed" } });
          continue;
        }
        const answers = before?.answers ?? (found && hintOf(field, t, found.recall));
        // The batch already offers this answer, under the other field the roles answer.
        if (!before && answers && prior?.fields.some((f) => same(f.answers, answers))) continue;
        if (!answers) continue;
        const bound = name === "direction" || name === "state";
        const columns =
          before?.columns ?? (bound && recalled && !("empty" in recalled) ? recalled.columns : undefined);
        if (!onItsColumn({ field: name, answers, ...(columns && { columns }) }, table, person)) continue;
        const file = name === "encoding" || name === "delimiter";
        // One roles answer may settle the amount and the balance: it is given once.
        if (
          answers.tables?.[String(t)]?.roles &&
          [...accepted, ...out].some((h) => same(h.offer.answers, answers))
        )
          continue;
        const offer: RememberedField = {
          field: name,
          answers,
          mark: "as-previous",
          ...(bound && columns && { columns }),
          ...(underHints && { underHints: true as const }),
        };
        out.push({ id, table: t, field: name, of: file ? null : t, offer, held: before !== undefined });
      }
    }
    return out;
  };

  let current = reading;
  for (let reads = 0; ; reads++) {
    const next = await candidates(current, reads > 0);
    // The engine took the batch's own hints before: they alone ask for no reading.
    if (reads >= input.reads || next.every((h) => h.held)) {
      accepted.push(...next.filter((h) => h.held));
      break;
    }
    accepted.push(...next);
    current = await input.read(
      withHints(
        person,
        accepted.map((h) => h.offer),
      ),
    );
    for (let i = accepted.length - 1; i >= 0; i--) {
      const hint = accepted[i]!;
      if (current.rejected.some((r) => r.table === hint.of && r.field === answerKey(hint.field)))
        accepted.splice(i, 1);
    }
  }
  if (accepted.length > 0 && (current.refused !== null || rows(current) < rows(reading))) return [];
  const checks = await checked(input, current, accepted, foreign);
  const differing = new Set<number>();
  if (checks) {
    for (let i = accepted.length - 1; i >= 0; i--) {
      const hint = accepted[i]!;
      if (!checks.differs.has(hint.field as CheckedField)) continue;
      differing.add(hint.table);
      accepted.splice(i, 1);
      const { underHints } = hint.offer;
      const offer = { field: hint.field, answers: {}, mark: "differs-this-time" as const };
      marked.set(hint.id, { table: hint.table, field: { ...offer, ...(underHints && { underHints }) } });
    }
    // What was found under other hints may stand on one taken back.
    for (let i = accepted.length - 1; i >= 0; i--)
      if (accepted[i]!.offer.underHints && differing.has(accepted[i]!.table)) accepted.splice(i, 1);
  }
  // Without a reading a field opened by hints is not seen: it stays until the person answers it (FR 5).
  for (const prior of input.prior ?? []) {
    const header = tables.get(prior.table);
    if (!header) continue;
    for (const offer of prior.fields.filter((f) => f.underHints)) {
      const offers = offer.mark === "as-previous";
      // A hint found under one taken back now goes with it; a mark already told anew stays as told.
      if (offers ? differing.has(prior.table) : marked.has(`${prior.table}|${offer.field}`)) continue;
      const field = offer.field as OpenName;
      const own: Record<string, unknown> = { ...person.tables?.[String(prior.table)] };
      // A state is one word of the list.
      const word = field === "state" ? wordOf(offer.answers, prior.table)?.value : undefined;
      const answered =
        word === undefined
          ? own[answerKey(field)] !== undefined
          : (person.tables?.[String(prior.table)]?.states ?? []).some((s) => s.value === word);
      const taken =
        offers && accepted.some((h) => h.table === prior.table && same(h.offer.answers, offer.answers));
      const shownTable = reading.tables.find((t) => t.firstRecord === prior.table);
      if (
        onItsColumn(offer, shownTable, person) &&
        !answered &&
        !taken &&
        !tried.has([prior.table, field, word].filter((x) => x !== undefined).join("|"))
      )
        accepted.push({ id: "", table: prior.table, field, of: prior.table, offer, held: true });
    }
  }

  return [...tables.values()]
    .filter((header) => !foreign.has(header.table))
    .map((header) => ({
      ...header,
      ...(checks && { checked: checks.checked }),
      fields: [
        ...accepted.filter((h) => h.table === header.table).map((h) => h.offer),
        ...[...marked.values()].filter((m) => m.table === header.table).map((m) => m.field),
      ],
    }))
    .filter((entry) => entry.fields.length > 0);
}
