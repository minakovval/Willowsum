import { Decimal } from "@willowsum/domain-kernel";
import {
  accountCurrencyHints,
  headerCurrencyColumn,
  headerCurrencyHints,
  purchaseCurrencyCounts,
  type StatementEvent,
} from "../../file-parsers/index.ts";
import { accountBalanceOf, type AccountBalanceStatus } from "./account-balances.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import {
  accountKeyOf,
  currencyReadingOf,
  eventsInAccountCurrency,
  existingAccountOf,
  heldReading,
  reviewUnderChoice,
  sameAsAccount,
  shownText,
  decisionAt,
  targetOf,
  type CurrencyChoice,
  type CurrencyReading,
} from "./account-currency.ts";
import { typedOf } from "./typed-fields.ts";
import type { AccountRow } from "./account-rows.ts";
import { isCurrencyWritable, lentCurrency } from "./apply.ts";
import { BatchNotFoundError, BatchStateErrorFor } from "./batches.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import { parsePurpose, type ParseTx, type SealedParse } from "./parse.ts";
import {
  checkDecision,
  DecisionRefused,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

/**
 * IMP-08@main-flows FR 7: how the currency of each row of «Рахунки» was read, and the preview of another choice. Reads
 * the stored rows, and those a caller read again (ENG-05@engine FR 10): nothing is parsed here and nothing is stored.
 */
type Open = (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>;
type Wallets = ReadonlyMap<string, readonly string[]>;

/** One file's stored rows as the parse read them; null — it has none. One file a call: up to 256 MiB each. */
async function currencySource(
  tx: ParseTx,
  open: Open,
  batchId: string,
  fileId: string,
): Promise<SealedParse | null> {
  const p = (await tx.parses(batchId, fileId)).find((x) => x.batchFileId === fileId);
  if (p?.state !== "parsed" || !p.rowsSealed) return null;
  const plain = await open(parsePurpose(p.batchFileId, p.parseId), p.rowsSealed);
  return JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
}

const choiceAt = (decisions: readonly Decided[], fileId: string, key: string): CurrencyChoice | null => {
  const d = decisions.find((x) => x.slot === `account-currency:${fileId}:${key}`)?.decision;
  return d?.kind === "account-currency" ? { currency: d.currency, multiCurrency: d.multiCurrency } : null;
};

/** A row's reading, with what to offer while its currency is unknown or was the person's to say. */
type CurrencyReadingRow = CurrencyReading & {
  readonly currencyHints?: readonly string[];
  /** The hints no column's name prints: a sign, a format or the lines around the table show them. */
  readonly currencyHintsShown?: readonly string[];
  /** The column that prints the one hint. */
  readonly currencyHintColumn?: string;
  readonly purchaseCurrencies?: readonly { readonly currency: string; readonly count: number }[];
};

/**
 * ENG-05@engine FR 2, FR 3: a code in a sum column's name orders the choices of a currency nothing tells; the rows of a
 * purchase currency are counted only for a file of one account (the columns are the table's, not an account's).
 */
function offered(sealed: SealedParse, read: CurrencyReading, oneAccount: boolean) {
  const engine = sealed.engine;
  if (!engine || (read.currencyBasis !== "unknown" && read.currencyBasis !== "chosen")) return {};
  const hints = accountCurrencyHints(engine);
  const named = headerCurrencyHints(engine);
  // Only a code printed in a column's name may be selected beforehand, and only while all the file shows agrees with it:
  // texts that fit no one currency leave the engine no order.
  const agreed = named.length === 1 && hints.length === 1 && engine.currencyOrder?.[0] === named[0];
  const column = agreed ? headerCurrencyColumn(engine, named[0]!) : null;
  const shown = hints.filter((code) => !named.includes(code));
  const purchases = oneAccount ? purchaseCurrencyCounts(engine) : [];
  return {
    ...(hints.length > 0 && { currencyHints: hints }),
    ...(shown.length > 0 && { currencyHintsShown: shown }),
    ...(column !== null && { currencyHintColumn: shownText(column) }),
    ...(purchases.length > 0 && { purchaseCurrencies: purchases }),
  };
}

/**
 * How the file itself (or the person's choice) reads the currency of each row of the step, by the row's first file; a row
 * whose file has no stored rows is left out. The files are opened one after another and never kept: a batch holds up to
 * 50 of them, and only the readings stay in memory.
 */
export async function currencyReadings(
  tx: ParseTx,
  open: Open,
  batchId: string,
  rows: readonly AccountRow[],
  decisions: readonly Decided[],
): Promise<ReadonlyMap<AccountRow, CurrencyReadingRow>> {
  const out = new Map<AccountRow, CurrencyReadingRow>();
  for (const fileId of new Set(rows.map((r) => r.parts[0]!.fileId))) {
    const sealed = await currencySource(tx, open, batchId, fileId);
    if (!sealed) continue;
    for (const row of rows) {
      if (row.parts[0]!.fileId !== fileId) continue;
      const key = row.parts[0]!.key ?? OWN_ACCOUNT;
      const read = currencyReadingOf(sealed, key, choiceAt(decisions, fileId, key), null);
      const oneAccount = rows.filter((r) => r.parts[0]!.fileId === fileId).length === 1;
      out.set(row, { ...read, ...offered(sealed, read, oneAccount) });
    }
  }
  return out;
}

/** The reading fields of one row of the step; `{}` — the row's file has no stored rows. */
export function currencyFieldsOf(
  row: AccountRow,
  readings: ReadonlyMap<AccountRow, CurrencyReadingRow>,
  wallets: Wallets,
): Partial<CurrencyReadingRow> {
  const read = readings.get(row);
  if (read === undefined) return {};
  const held = row.accountId === null ? undefined : wallets.get(row.accountId.toLowerCase());
  const reading = held ? heldReading(held) : read;
  // The file names its currency outside the rows (a statement's header).
  if (reading.currencyBasis !== "unknown" || row.currency === null) return reading;
  return {
    currency: row.currency,
    currencyBasis: "header",
    currencyBasisColumn: reading.currencyBasisColumn,
    multiCurrency: reading.multiCurrency,
  };
}

export const CURRENCY_PREVIEW_EXAMPLES = 3;

const money = (amount: string, currency: string) => ({ amount, currency });
type Money = ReturnType<typeof money>;
/** `after` null: the row has no amount in the account's currency and becomes a question. */
type CurrencyExample = Record<"date" | "description", string> &
  Record<"before", Money> &
  Record<"after" | "purchase", Money | null>;

/** The currency a row is written in, the file's account being in `account`; null — the row is a question. */
const currencyUnder =
  (account: string | null) =>
  (e: StatementEvent): string | null => {
    const currency = e.legs[0]?.currency ?? e.currency ?? lentCurrency(e, account);
    // A currency the apply would refuse is a question on «Перевірка», so it is one here.
    const refused = currency !== null && e.date !== null && !isCurrencyWritable(e, e.date, currency, account);
    return refused ? null : currency;
  };

/**
 * The printed balances against the rows as the choice reads them, each account of the file on its own (accounts put
 * together keep their own balances). When every row became a question, a chain that holds between them proves nothing
 * for the choice: the balance does not agree with it.
 */
function balancesOf(
  rows: readonly StatementEvent[],
  currencyOf: (e: StatementEvent) => string | null,
): readonly AccountBalanceStatus[] {
  const byAccount = new Map<string, StatementEvent[]>();
  for (const e of rows) {
    const own = byAccount.get(accountKeyOf(e));
    if (own) own.push(e);
    else byAccount.set(accountKeyOf(e), [e]);
  }
  if (byAccount.size === 0) return ["not-checked"];
  return [...byAccount].map(([key, own]) => {
    const { status } = accountBalanceOf(key, own);
    const ops = own.filter((e) => e.bankStatus !== "failed" && e.legs.length > 0);
    return status === "verified" && ops.every((e) => currencyOf(e) === null) ? "mismatch" : status;
  });
}

type CurrencyInput = Extract<DecisionInput, { kind: "account-currency" }>;

/** A file read again with the choice (ENG-05@engine FR 10): the new engine's rows, stored nowhere. */
export interface RereadRows {
  readonly events: SealedParse["events"]["events"];
  readonly analysis: SealedParse["analysis"];
}

/** The choice as the decision it would be, the decisions with it, and the files whose rows it changes. */
export function choiceOver(
  input: CurrencyInput,
  reviews: readonly FileReview[],
  decisions: readonly Decided[],
) {
  const review = reviews.find((r) => r.batchFileId === input.fileId);
  if (!review) throw new BatchNotFoundError();
  const now = decisionAt(decisions);
  // FR 21: the files put into this one are the same account, so the choice changes their rows too.
  const files = reviews.filter(
    (r) => r === review || targetOf(now, r.batchFileId, OWN_ACCOUNT).fileId === input.fileId,
  );
  const chosen = checkDecision(input, new Map(reviews.map((r) => [r.batchFileId, r])), 0);
  if (chosen.kind !== "account-currency") throw new Error("a currency choice expected");
  const slot = `account-currency:${input.fileId}:${chosen.account}`;
  const next: Decided[] = [
    ...decisions.filter((d) => d.slot !== slot),
    { slot, fileId: input.fileId, decision: chosen, decidedBy: "", decidedAt: new Date(0) },
  ];
  return { review, now, files, chosen, next };
}

/** The sum a row shows: the one typed over it, else that of `facts`; null — the row is no operation. */
const sumOf = (e: StatementEvent | undefined, facts: StatementEvent | undefined): string | null => {
  const amount = e && (typedOf(e)?.fields.amount ?? facts!.legs[0]?.amount);
  const date = e && (typedOf(e)?.fields.date ?? facts!.date);
  const operation = amount && date && facts!.date !== null && facts!.legs.length > 0;
  return operation ? new Decimal(amount).toFixed() : null;
};

/**
 * The choice checked against the batch as stored, with every refusal of the choice and of the batch's state, and no
 * sealed reading opened.
 */
export async function checkedChoice(
  tx: ReviewBatchesTx & ParseTx,
  walletsOf: (accountId: string) => Promise<readonly string[] | undefined>,
  batchId: string,
  input: CurrencyInput,
) {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  if (batch.state !== "parsed" && batch.state !== "needs-review") throw new BatchStateErrorFor(batch.state);
  const reviews = await tx.reviews(batchId);
  const decisions = await tx.decisions(batchId);
  const over = choiceOver(input, reviews, decisions);
  const parse = (await tx.parses(batchId, input.fileId)).find((p) => p.batchFileId === input.fileId);
  if (parse?.state !== "parsed" || !parse.rowsSealed) throw new BatchStateErrorFor(batch.state);
  const accountId = existingAccountOf(
    decisions.map((d) => d.decision),
    over.review,
    over.chosen.account,
  );
  const held = accountId === null ? undefined : await walletsOf(accountId);
  if (held && !sameAsAccount(over.chosen, held)) throw new DecisionRefused("ACCOUNT_CURRENCY_MISMATCH", 0);
  return { batch, reviews, decisions, held, ...over };
}

/** What the choice would change; the space account's wallets come from `walletsOf` (it wins: another is refused). */
export async function previewAccountCurrency(
  tx: ReviewBatchesTx & ParseTx,
  open: Open,
  walletsOf: (accountId: string) => Promise<readonly string[] | undefined>,
  batchId: string,
  input: CurrencyInput,
  /** By file, the new engine's reading with the choice; a file without one shows its stored rows relabelled. */
  rereads: ReadonlyMap<string, RereadRows> = new Map(),
) {
  const { batch, decisions, held, review, now, files, chosen, next } = await checkedChoice(
    tx,
    walletsOf,
    batchId,
    input,
  );
  const sealed = await currencySource(tx, open, batchId, input.fileId);
  if (!sealed) throw new BatchStateErrorFor(batch.state);
  const key = chosen.account;
  let rowsChanged = 0;
  let rowsToAsk = 0;
  const examples: CurrencyExample[] = [];
  const balances: AccountBalanceStatus[] = [];
  for (const file of files) {
    const source = file === review ? sealed : await currencySource(tx, open, batchId, file.batchFileId);
    if (!source) continue;
    const raw = source.events.events;
    const again = rereads.get(file.batchFileId);
    const reading = (
      rows: readonly StatementEvent[],
      under: readonly Decided[],
      analysis = source.analysis,
    ) => ({
      events: eventsInAccountCurrency(rows, file, under, analysis),
      review: reviewUnderChoice(file, under),
    });
    const was = reading(raw, decisions);
    const will = reading(again?.events ?? raw, next, again?.analysis);
    const currencyWas = currencyUnder(was.review.accountCurrency);
    const currencyWill = currencyUnder(will.review.accountCurrency);
    const mine: StatementEvent[] = [];
    // Rows are compared by their number: a re-read may add a row or lose one.
    const before = new Map(was.events.map((e) => [e.row, e]));
    const after = new Map(will.events.map((e) => [e.row, e]));
    // With nothing read again a row is what is stored of it: an amount a choice of a column lays over it is not counted.
    const stored = new Map(raw.map((e) => [e.row, e]));
    const factsOf = (e: StatementEvent | undefined) => (again || !e ? e : stored.get(e.row));
    for (const row of [...new Set([...before.keys(), ...after.keys()])].sort((a, b) => a - b)) {
      const [old, fresh] = [before.get(row), after.get(row)];
      const any = (fresh ?? old)!;
      const to = targetOf(now, file.batchFileId, accountKeyOf(any));
      if (to.fileId !== input.fileId || to.key !== key) continue;
      // An operation the bank refused is never written: it neither changes nor becomes a question.
      if (any.bankStatus === "failed") continue;
      if (fresh) mine.push(fresh);
      // FR 6: a row with no date or amount is no operation of the row's count, so it is not one the choice changes.
      const [sumWas, sumWill] = [sumOf(old, factsOf(old)), sumOf(fresh, factsOf(fresh))];
      if (sumWas === null && sumWill === null) continue;
      const from = sumWas === null ? null : currencyWas(old!);
      const into = sumWill === null ? null : currencyWill(fresh!);
      if (sumWill !== null && into === null) rowsToAsk += 1;
      if (from === into && sumWas === sumWill) continue;
      rowsChanged += 1;
      // IMP-05@main-flows FR 7: an example shows what was typed over the row.
      const shown = factsOf(fresh ?? old)!;
      const typed = typedOf(fresh ?? old!)?.fields;
      const date = typed?.date ?? shown.date;
      if (examples.length >= CURRENCY_PREVIEW_EXAMPLES || from === null || sumWas === null || !date) continue;
      examples.push({
        date,
        description: shownText(typed?.description ?? shown.description ?? ""),
        before: money(sumWas, from),
        after: into === null ? null : money(sumWill!, into),
        purchase: shown.original?.currency ? money(shown.original.amount, shown.original.currency) : null,
      });
    }
    balances.push(...balancesOf(mine, currencyWill));
  }
  // FR 21: the rows of a file put into another are counted with that one's; here only its own printed balance is told,
  // read as the choice made there would read it: the step asks for every file of a row and joins the answers.
  const into = targetOf(now, input.fileId, key);
  if (into.fileId !== input.fileId) {
    const there = `account-currency:${into.fileId}:${into.key}`;
    const decision = { ...chosen, fileId: into.fileId, account: into.key };
    const under: Decided[] = [
      ...decisions.filter((d) => d.slot !== there),
      { slot: there, fileId: into.fileId, decision, decidedBy: "", decidedAt: new Date(0) },
    ];
    const read = rereads.get(input.fileId);
    const rows = eventsInAccountCurrency(
      read?.events ?? sealed.events.events,
      review,
      under,
      read?.analysis ?? sealed.analysis,
    );
    const { accountCurrency } = reviewUnderChoice(review, under);
    balances.splice(0, balances.length, ...balancesOf(rows, currencyUnder(accountCurrency)));
  }
  const earlier = choiceAt(decisions, input.fileId, key);
  const own = rereads.get(input.fileId);
  const readAs: SealedParse = own
    ? { ...sealed, analysis: own.analysis, events: { ...sealed.events, events: own.events } }
    : sealed;
  return {
    previous: currencyReadingOf(sealed, key, earlier, held ?? null),
    next: currencyReadingOf(readAs, key, chosen, held ?? null),
    rowsChanged,
    rowsToAsk,
    examples,
    balanceCheck: balances.includes("mismatch")
      ? "differs"
      : balances.every((b) => b === "verified")
        ? "matches"
        : "unknown",
  } as const;
}
