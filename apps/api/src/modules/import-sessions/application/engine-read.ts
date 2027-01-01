// ENG-08@engine FR 16: the file read by the new engine, behind the port that says so for a space. The old reading stays
// for what the new one does not give; a corrected error file is never read here.
import {
  balanceTarget,
  REVIEW_ROWS_MAX,
  statementOfEngine,
  withBalance,
  type BothReadings,
  type EngineAnswers,
  type EngineInput,
  type EnginePrevious,
  type EngineReading,
  type EngineStatement,
  type StatementOptions,
  type StatementParse,
} from "../../file-parsers/index.ts";
import type { ImportRecipesAccountMemory } from "../../import-recipes/index.ts";
import { importedText, type ImportCandidates } from "../../transactions/index.ts";
import { maskNumbers } from "../domain/mask.ts";
import { MAX_FILE_ACCOUNTS } from "../domain/parse.ts";
import { decisionAt, targetOf } from "./account-currency.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import type { AccountOperation } from "./account-history.ts";
import {
  contradicting,
  fillFromMemory,
  searchedTable,
  SEARCHES,
  type RememberedTable,
} from "./account-memory.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import { readAtRates, type DailyRates } from "./debited-by-rate.ts";
import { without } from "./engine-answers.ts";
import type { Decided } from "./review.ts";

/** The ports of the new engine, part of the parse step's. */
export interface NewEnginePorts {
  /** ENG-08@engine FR 16: whether the space's files are read by the new engine; absent — they are not. */
  newEngine?(householdId: string): Promise<boolean>;
  /** ENG-06@engine FR 9: the app's daily rates, asked by currency codes and dates only; absent — there are none. */
  rates?: DailyRates;
  /**
   * ENG-07@engine FR 12: the account's balance in the currency at the end of the day before `day`, an exact decimal;
   * null or an absent port — the app has none to start from.
   */
  startBalance?(
    householdId: string,
    accountId: string,
    currency: string,
    day: string,
  ): Promise<string | null>;
  /** The new engine's reading of the bytes, in the isolated worker; absent — there is none. */
  readEngine?(bytes: Uint8Array, input: EngineInput, answers: EngineAnswers): Promise<EngineReading>;
  /**
   * FR 5: the old reading of a file read with no recipe and the engine's, in one turn of the worker; absent — the two
   * are read one after the other.
   */
  readBoth?(
    householdId: string,
    bytes: Uint8Array,
    statement: StatementOptions,
    input: Omit<EngineInput, "country">,
    answers: EngineAnswers,
  ): Promise<BothReadings>;
  /** ENG-09@engine FR 3: the confirmed formats of an account, read for hints only; absent — there are none. */
  accountMemory?: Pick<ImportRecipesAccountMemory, "find">;
  /** ENG-09@engine FR 9: the account's operations the hints are compared with; absent — nothing is compared. */
  accountOperations?: Pick<ImportCandidates, "page">;
  /** The space's active accounts (`ParsePorts.candidates`); absent — they are not known. */
  candidates?(householdId: string): Promise<readonly unknown[]>;
  /** Memory could not be read: the file is read without hints, or they stay not checked. */
  memoryFailed?(error: unknown): void;
}

/** The new engine's reason to refuse a file, as the import names it. */
const REFUSALS: Readonly<Record<string, string>> = {
  "too-large": "FILE_TOO_LARGE",
  "too-many-rows": "TOO_MANY_ROWS",
  "too-many-cells": "TOO_MANY_CELLS",
  // As the old reader answers a cell over the ceiling.
  "cell-too-long": "CORRUPTED",
  "too-many-columns": "CORRUPTED",
  "unsupported-encoding": "ENCODING_UNSUPPORTED",
  "damaged-book": "CORRUPTED",
  "password-protected": "ENCRYPTED",
  "unsupported-content": "UNSUPPORTED_FORMAT",
  // IMP-01@engine FR 2: the refusal names its cause.
  "old-excel": "FORMAT_NOT_PARSED",
  "web-page": "WEB_PAGE",
  "no-transactions": "NO_TRANSACTIONS",
  "investment-statement": "INVESTMENT_STATEMENT",
  "investment-without-money": "INVESTMENT_STATEMENT",
  "loan-schedule": "LOAN_SCHEDULE",
};

export interface EngineFile {
  readonly householdId: string;
  readonly batchId: string;
  /** The batch's file: the person's decisions on it are read. */
  readonly fileId: string;
  readonly bytes: Uint8Array;
  readonly uploadedAt: Date;
  readonly accountId: string | null;
  readonly account: { readonly currencies: readonly string[] } | null;
  /** The account is a card or a loan. */
  readonly debt: boolean;
  /** The old reading of the same bytes. */
  readonly old: StatementParse;
  /** What memory offered the batch's earlier reading of the file (ENG-09@engine FR 5). */
  readonly remembered?: readonly RememberedTable[] | undefined;
  /** The most extra readings of the file for memory's hints; absent — `HINT_READS`. */
  readonly hintReads?: number;
}

/** The readings with hints of a file read by the parse task, which has no time limit of a request. */
const HINT_READS = 4;

export type EngineAnswer =
  | { readonly refusal: string }
  | { readonly made: EngineStatement; readonly remembered?: readonly RememberedTable[] };

type Previous = Pick<ReviewBatchesTx, "previousStatement"> & {
  decisions(batchId: string): Promise<readonly Decided[]>;
};

/**
 * ENG-05@engine FR 10: the account's currency the engine is told, from the person's decisions alone. An existing
 * account: its only one, none when the file adds currencies to it; else the choice made for the new account.
 */
export function chosenCurrencyOf(
  fileId: string,
  account: { readonly currencies: readonly string[] } | null,
  decisions: readonly Decided[],
): string | null {
  const at = decisionAt(decisions);
  if (account) {
    const own = at.get(`file-account:${fileId}:${OWN_ACCOUNT}`);
    if (own?.kind === "file-account" && own.addCurrencies?.length) return null;
    return account.currencies.length === 1 ? account.currencies[0]! : null;
  }
  const into = targetOf(at, fileId, OWN_ACCOUNT);
  const choice = at.get(`account-currency:${into.fileId}:${into.key}`);
  return choice?.kind === "account-currency" && !choice.multiCurrency ? choice.currency : null;
}

/**
 * ENG-08@engine FR 4: what the engine is told the file's account holds. With no account bound, «Створити рахунок» the
 * person chose says money (an account made from a file is a current one); a default is no answer of theirs, nor is one
 * sent with a change of which files are one account (`regrouped`).
 */
export function holdsOf(
  fileId: string,
  accountId: string | null,
  debt: boolean,
  decisions: readonly Decided[],
): "debt" | "money" | null {
  if (accountId !== null) return debt ? "debt" : "money";
  const at = decisionAt(decisions);
  const into = targetOf(at, fileId, OWN_ACCOUNT);
  const own = at.get(`file-account:${into.fileId}:${into.key}`);
  const answered =
    own?.kind === "file-account" && own.action === "create" && !own.byDefault && !own.regrouped;
  return answered ? "money" : null;
}

/** The end of the account's last applied statement; its rows are not kept, so an overlap proves nothing. */
async function previousOf(tx: Previous, file: Omit<EngineFile, "old">): Promise<EnginePrevious | null> {
  if (file.accountId === null || file.debt) return null;
  const bounds = (await tx.previousStatement(file.accountId, file.batchId))?.bounds;
  // ENG-07@engine FR 12: a figure a person typed proves nothing of the next file.
  if (!bounds?.end || bounds.closing === null || bounds.balanceUnclear || bounds.closingEntered) return null;
  const { closing, currency, end } = bounds;
  return { account: file.accountId, currency, closing, lastDate: end, rows: [] };
}

/** What the engine is told of a file, but the country (the old reading's), and what its account holds. */
async function inputOf(tx: Previous, ports: NewEnginePorts, file: Omit<EngineFile, "old">) {
  const { accountId, account } = file;
  const decisions = await tx.decisions(file.batchId);
  const told = holdsOf(file.fileId, accountId, file.debt, decisions);
  // Of the bound account alone: an account still to be made has no balance to ask about.
  const holds = accountId === null ? null : told;
  const chosenCurrency = chosenCurrencyOf(file.fileId, accountId === null ? null : account, decisions);
  // IMP-08@main-flows FR 22: in a space with no account the step makes the account itself, so nobody chose one with
  // money and the sign is asked (ENG-05@engine FR 7).
  const unchosen =
    accountId === null && told === "money" && (await ports.candidates?.(file.householdId))?.length === 0;
  const input: Omit<EngineInput, "country"> = {
    uploadedOn: file.uploadedAt.toISOString().slice(0, 10),
    account: accountId === null || holds === null ? null : { id: accountId, currency: chosenCurrency, holds },
    chosenCurrency,
    ...(accountId === null && told === "money" && { newAccountHolds: told }),
    ...(unchosen && { askSigns: true as const }),
    previous: await previousOf(tx, file),
  };
  return { input, holds };
}

/** ENG-07@engine FR 12: the reading with the balance the person may type, and typed, laid over it. */
async function balanced(
  ports: NewEnginePorts,
  file: Omit<EngineFile, "old">,
  { input, holds }: Awaited<ReturnType<typeof inputOf>>,
  reading: EngineReading,
  answers: EngineAnswers,
): Promise<EngineReading> {
  if (reading.refused !== null) return reading;
  const { accountId, account, householdId } = file;
  const target = balanceTarget(
    reading,
    accountId === null || holds === null
      ? null
      : { id: accountId, holds, currencies: account?.currencies ?? [] },
  );
  // Asked only where the file prints no opening balance to start from.
  const app =
    target && target.opening === null
      ? ((await ports.startBalance?.(householdId, accountId!, target.currency, target.firstDay)) ?? null)
      : null;
  return withBalance(reading, target, answers.balance, { app, previous: input.previous ?? null });
}

/** The engine's reading as a refusal of the file, or as the statement it makes beside the old reading. */
function answerOf(
  old: StatementParse,
  reading: EngineReading,
  { input, holds }: Awaited<ReturnType<typeof inputOf>>,
  asked: boolean,
): EngineAnswer {
  if (reading.refused !== null) return { refusal: REFUSALS[reading.refused] ?? "CORRUPTED" };
  // IMP-15@main-flows FR 4: refused before the accounts are made, which costs a pass over the rows.
  if (reading.blocks.filter((block) => block.owner.value !== "skip").length > MAX_FILE_ACCOUNTS)
    return { refusal: "TOO_MANY_ACCOUNTS" };
  return { made: statementOfEngine(old, reading, holds, asked, input.chosenCurrency ?? null) };
}

/**
 * ENG-07@engine FR 9: whether the person's answers confirm what the file asked — it asks only where, read without
 * them, a field that blocks is open. Read once more only where that can waive the look.
 */
async function askedOf(
  ports: NewEnginePorts,
  bytes: Uint8Array,
  input: EngineInput,
  reading: EngineReading,
  answers: EngineAnswers,
): Promise<boolean> {
  if (reading.refused !== null || reading.status.status.startsWith("verified")) return false;
  if (reading.open.some(({ blocks }) => blocks)) return false;
  // An answer the reading could not use answers nothing, an encoding may change only the names, and a typed balance
  // is a proof or a mismatch (FR 12), never an answer to what was asked about the rows.
  const used = without(answers, reading.rejected).answers;
  if (!Object.keys(used).some((key) => key !== "encoding" && key !== "balance")) return false;
  const bare = await ports.readEngine?.(bytes, input, used.encoding ? { encoding: used.encoding } : {});
  return bare?.open.some(({ blocks }) => blocks) ?? false;
}

/** FR 9: the most operations of an account one file is compared with; over it the card is not checked. */
const COMPARED_MAX = 20_000;
const PAGE = 5_000;

/** The account's imported operations of these days: not hidden, cancelled, rolled back or merged. */
async function operationsOf(
  port: Pick<ImportCandidates, "page">,
  householdId: string,
  accountId: string,
  from: string,
  to: string,
): Promise<readonly AccountOperation[] | null> {
  const out: AccountOperation[] = [];
  let after: { date: string; id: string } | undefined;
  for (let read = 0; read <= COMPARED_MAX;) {
    const page = await port.page(householdId, { accountId, from, to, limit: PAGE, ...(after && { after }) });
    for (const t of page) {
      if (t.source !== "imported" || t.hidden || t.merged || t.bankStatus === "failed") continue;
      const sum = t.bankAmount ?? t.amount;
      out.push({ date: t.date, amount: sum.amount, currency: sum.currency, description: t.description });
    }
    read += page.length;
    if (page.length < PAGE) return read > COMPARED_MAX ? null : out;
    after = { date: page.at(-1)!.date, id: page.at(-1)!.transactionId };
  }
  return null;
}

/** What the hints of an account's file are compared with (FR 9); nothing is read until it is asked. */
function historyOf(
  tx: Previous,
  ports: NewEnginePorts,
  file: Omit<EngineFile, "old">,
  made: EngineStatement,
) {
  const { accountOperations } = ports;
  const { householdId, accountId, account } = file;
  if (!accountOperations || accountId === null || account === null) return undefined;
  return {
    descriptions: new Map(
      made.parsed.events.events.map((e) => [
        e.row,
        importedText(maskNumbers(e.description), "description") ?? null,
      ]),
    ),
    currency: account.currencies.length === 1 ? account.currencies[0]! : null,
    debt: file.debt,
    operations: (from: string, to: string) =>
      operationsOf(accountOperations, householdId, accountId, from, to),
    previousEnd: async () => (await tx.previousStatement(accountId, file.batchId))?.bounds?.end ?? null,
    failed: (error: unknown) => ports.memoryFailed?.(error),
  };
}

/**
 * ENG-09@engine FR 3, FR 4: a file that contradicts memory is looked at before «Застосувати», verified or not. The
 * engine's reading keeps its own `review`; only what the person is asked changes.
 */
function lookedAt(made: EngineStatement, remembered: readonly RememberedTable[]): EngineStatement {
  const tables = new Set(contradicting(remembered).map((entry) => entry.table));
  const { checks } = made.parsed;
  if (tables.size === 0 || !checks.engine) return made;
  // The engine's own reason stays first; the rows of the contradicting tables are looked at beside its rows.
  const asked = checks.engine.review;
  const contradicted = made.engine.tables
    .filter((t) => tables.has(t.firstRecord))
    .flatMap((t) => t.operations.map((o) => o.row));
  const rows = [...new Set([...(asked?.rows ?? []), ...contradicted])]
    .sort((a, b) => a - b)
    .slice(0, REVIEW_ROWS_MAX);
  const engine = { ...checks.engine, review: { reason: asked?.reason ?? "memory-conflict", rows } };
  return { ...made, review: true, parsed: { ...made.parsed, checks: { ...checks, engine } } };
}

/** One reading of the file, with what it was told and the answer it makes. */
interface Made {
  readonly input: EngineInput;
  readonly reading: EngineReading;
  readonly answer: EngineAnswer;
}

/**
 * The tables memory says something of the direction of, among those the engine closed by their signs or may close once
 * the sum column, still open, is answered.
 */
async function spokenOf(
  ports: NewEnginePorts,
  file: Omit<EngineFile, "old">,
  reading: EngineReading,
): Promise<readonly number[]> {
  const { householdId, accountId } = file;
  const out: number[] = [];
  // A hostile file holds tens of thousands of tables: each look is searched once, and no more looks than hints take.
  const searches = new Map<string, boolean>();
  let unread = false;
  const speaks = async (table: EngineReading["tables"][number]): Promise<boolean> => {
    const shape = searchedTable(table);
    const key = JSON.stringify(shape);
    const known = searches.get(key);
    if (known !== undefined) return known;
    // What is not searched may say «reversed»: the person is asked.
    if (unread || searches.size >= SEARCHES) return true;
    const found = await ports.accountMemory!.find(householdId, accountId!, shape);
    const says = !!(found?.recall.direction || found?.held?.direction);
    searches.set(key, says);
    return says;
  };
  for (const table of reading.refused === null ? reading.tables : []) {
    const open = reading.open.some((o) => o.field === "amount" && o.table === table.firstRecord);
    if (!table.bySign && !open) continue;
    const offered = file.remembered?.some(
      (r) => r.table === table.firstRecord && r.fields.some((f) => f.field === "direction"),
    );
    try {
      if (offered || (await speaks(table))) out.push(table.firstRecord);
    } catch (error) {
      // What cannot be read may say «reversed»: the person is asked.
      unread = true;
      ports.memoryFailed?.(error);
      out.push(table.firstRecord);
    }
  }
  return out;
}

/** Whether memory gives «as marked» for every one of these tables: then the signs and memory say one thing. */
const agreed = (remembered: readonly RememberedTable[], tables: readonly number[]) =>
  tables.every((table) =>
    remembered.some(
      (r) =>
        r.table === table &&
        r.fields.some(
          (f) =>
            f.field === "direction" &&
            f.mark === "as-previous" &&
            f.answers.tables?.[String(table)]?.direction?.[0]?.field === "table" &&
            f.answers.tables[String(table)]!.direction![0]!.value === "as-marked",
        ),
    ),
  );

/** The ports with every page of the account's operations asked for once. */
function askedOnce(ports: NewEnginePorts): NewEnginePorts {
  const { accountOperations } = ports;
  if (!accountOperations) return ports;
  const pages = new Map<string, ReturnType<typeof accountOperations.page>>();
  const page: typeof accountOperations.page = (household, query) => {
    const key = JSON.stringify([household, query]);
    const held = pages.get(key) ?? accountOperations.page(household, query);
    pages.set(key, held);
    return held;
  };
  return { ...ports, accountOperations: { page } };
}

/**
 * `answer` with what memory offers for the fields it leaves open and marks on those it contradicts (ENG-09@engine FR 3):
 * the reading itself is as it was.
 */
async function withMemory(
  tx: Previous,
  ports: NewEnginePorts,
  file: Omit<EngineFile, "old">,
  first: Made,
  person: EngineAnswers,
  /** The same file read with the question of the signs asked (ENG-03@engine FR 5). */
  again: (input: EngineInput) => Promise<Made>,
): Promise<EngineAnswer> {
  const { accountMemory, readEngine } = ports;
  const { accountId, account } = file;
  if (!accountMemory || !readEngine || accountId === null || account === null) return first.answer;
  if (!("made" in first.answer)) return first.answer;
  // Memory of another direction comes before the signs: the field it speaks of is asked, and offers what it holds.
  const spoken = await spokenOf(ports, file, first.reading);
  if (spoken.length === 0) return filled(tx, ports, file, first, person);
  // Both readings are compared with the same operations of the account, asked for once.
  const once = askedOnce(ports);
  const open = await again({ ...first.input, askSigns: true });
  const answer = await filled(tx, once, file, open, person);
  if (!("made" in answer) || !agreed(answer.remembered ?? [], spoken)) return answer;
  return filled(tx, once, file, first, person);
}

/** `withMemory` of one reading. */
async function filled(
  tx: Previous,
  ports: NewEnginePorts,
  file: Omit<EngineFile, "old">,
  { input, reading, answer }: Made,
  person: EngineAnswers,
): Promise<EngineAnswer> {
  const { householdId, accountId, bytes } = file;
  if (!("made" in answer)) return answer;
  const run = (held: EngineAnswers) => ports.readEngine!(bytes, input, held);
  const { made } = answer;
  const history = historyOf(tx, ports, file, made);
  const told = (remembered: readonly RememberedTable[]) =>
    remembered.length > 0 ? { ...answer, made: lookedAt(made, remembered), remembered } : answer;
  try {
    const remembered = await fillFromMemory({
      find: (table) => ports.accountMemory!.find(householdId, accountId!, table),
      read: async (held) => readAtRates(ports.rates, await run(held), held, run),
      person,
      reading,
      accountId: accountId!,
      prior: file.remembered,
      reads: file.hintReads ?? HINT_READS,
      ...(history && { history }),
      failed: (error) => ports.memoryFailed?.(error),
    });
    return told(remembered);
  } catch (error) {
    ports.memoryFailed?.(error);
    // A memory that cannot be read now does not take back the look an earlier reading of the batch asked for.
    return told(contradicting(file.remembered ?? []));
  }
}

/**
 * ENG-08@engine FR 16: the flag asked once, and that answer for all of one job or request, so a switch in the middle
 * never mixes the two readings.
 */
export async function pinEngine<P extends Pick<NewEnginePorts, "newEngine">>(
  ports: P,
  householdId: string,
): Promise<P & { newEngine(householdId: string): Promise<boolean> }> {
  const on = !!(await ports.newEngine?.(householdId));
  return { ...ports, newEngine: () => Promise.resolve(on) };
}

/** Null — the space is not on the new engine: nothing else is read or asked. */
export async function readAnew(
  tx: Previous,
  ports: NewEnginePorts,
  file: EngineFile,
  /** The person's answers to read with (FR 6); asked only when the space is on the new engine. */
  answers: () => Promise<EngineAnswers>,
): Promise<EngineAnswer | null> {
  if (!ports.readEngine || !(await ports.newEngine?.(file.householdId))) return null;
  const told = await inputOf(tx, ports, file);
  const country = file.old.events.country?.code ?? null;
  const given = await answers();
  const read = madeOf(ports, file, told, file.old, given);
  const first = await read({ ...told.input, country });
  return withMemory(tx, ports, file, first, given, read);
}

/** The reading of the file under `input`, with the rates, the typed balance and what it asked. */
function madeOf(
  ports: NewEnginePorts,
  file: Omit<EngineFile, "old">,
  told: Awaited<ReturnType<typeof inputOf>>,
  old: StatementParse,
  answers: EngineAnswers,
) {
  return async (input: EngineInput, done?: EngineReading): Promise<Made> => {
    const run = (held: EngineAnswers) => ports.readEngine!(file.bytes, input, held);
    const engine = done ?? (await run(answers));
    const summed = ports.readEngine ? await readAtRates(ports.rates, engine, answers, run) : engine;
    const reading = await balanced(ports, file, told, summed, answers);
    const asked = await askedOf(ports, file.bytes, input, reading, answers);
    return { input, reading, answer: answerOf(old, reading, told, asked) };
  };
}

/**
 * `readAnew` for a file read with no recipe, both readings in one turn of the worker (FR 5). Null — the space is not on
 * the new engine, or there is no such turn: nothing is read.
 */
export async function readBothAnew(
  tx: Previous,
  ports: NewEnginePorts,
  file: Omit<EngineFile, "old">,
  statement: StatementOptions,
  answers: EngineAnswers,
): Promise<{ readonly old: StatementParse; readonly answer: EngineAnswer } | null> {
  if (!ports.readBoth || !(await ports.newEngine?.(file.householdId))) return null;
  const told = await inputOf(tx, ports, file);
  const { old, engine } = await ports.readBoth(file.householdId, file.bytes, statement, told.input, answers);
  const input = { ...told.input, country: old.events.country?.code ?? null };
  const read = madeOf(ports, file, told, old, answers);
  const first = await read(input, engine);
  return { old, answer: await withMemory(tx, ports, file, first, answers, read) };
}
