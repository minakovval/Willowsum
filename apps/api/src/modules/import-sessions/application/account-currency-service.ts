import { Decimal } from "@willowsum/domain-kernel";
import type { StatementEvent } from "../../file-parsers/index.ts";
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
import { checkDecision, DecisionRefused, type Decided, type DecisionInput } from "./review.ts";

/**
 * IMP-08@main-flows FR 7: how the currency of each row of «Рахунки» was read, and the preview of another choice. Reads
 * the stored rows only: nothing is parsed and nothing is stored.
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
): Promise<ReadonlyMap<AccountRow, CurrencyReading>> {
  const out = new Map<AccountRow, CurrencyReading>();
  for (const fileId of new Set(rows.map((r) => r.parts[0]!.fileId))) {
    const sealed = await currencySource(tx, open, batchId, fileId);
    if (!sealed) continue;
    for (const row of rows) {
      if (row.parts[0]!.fileId !== fileId) continue;
      const key = row.parts[0]!.key ?? OWN_ACCOUNT;
      out.set(row, currencyReadingOf(sealed, key, choiceAt(decisions, fileId, key), null));
    }
  }
  return out;
}

/** The reading fields of one row of the step; `{}` — the row's file has no stored rows. */
export function currencyFieldsOf(
  row: AccountRow,
  readings: ReadonlyMap<AccountRow, CurrencyReading>,
  wallets: Wallets,
): Partial<CurrencyReading> {
  const read = readings.get(row);
  if (read === undefined) return {};
  const held = row.accountId === null ? undefined : wallets.get(row.accountId.toLowerCase());
  const reading = held ? heldReading(held) : read;
  // The file names its currency outside the rows (a statement's header).
  return reading.currencyBasis === "unknown" && row.currency !== null
    ? { ...reading, currency: row.currency, currencyBasis: "header" }
    : reading;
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

/** What the choice would change; the space account's wallets come from `walletsOf` (it wins: another is refused). */
export async function previewAccountCurrency(
  tx: ReviewBatchesTx & ParseTx,
  open: Open,
  walletsOf: (accountId: string) => Promise<readonly string[] | undefined>,
  batchId: string,
  input: Extract<DecisionInput, { kind: "account-currency" }>,
) {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  if (batch.state !== "parsed" && batch.state !== "needs-review") throw new BatchStateErrorFor(batch.state);
  const reviews = await tx.reviews(batchId);
  const review = reviews.find((r) => r.batchFileId === input.fileId);
  if (!review) throw new BatchNotFoundError();
  const decisions = await tx.decisions(batchId);
  const now = decisionAt(decisions);
  // FR 21: the files put into this one are the same account, so the choice changes their rows too.
  const files = reviews.filter(
    (r) => r === review || targetOf(now, r.batchFileId, OWN_ACCOUNT).fileId === input.fileId,
  );
  const sealed = await currencySource(tx, open, batchId, input.fileId);
  if (!sealed) throw new BatchStateErrorFor(batch.state);
  const chosen = checkDecision(input, new Map(reviews.map((r) => [r.batchFileId, r])), 0);
  if (chosen.kind !== "account-currency") throw new Error("a currency choice expected");
  const key = chosen.account;
  const all = decisions.map((d) => d.decision);
  const accountId = existingAccountOf(all, review, key);
  const held = accountId === null ? undefined : await walletsOf(accountId);
  if (held && !sameAsAccount(chosen, held)) throw new DecisionRefused("ACCOUNT_CURRENCY_MISMATCH", 0);

  const slot = `account-currency:${input.fileId}:${key}`;
  const next: Decided[] = [
    ...decisions.filter((d) => d.slot !== slot),
    { slot, fileId: input.fileId, decision: chosen, decidedBy: "", decidedAt: new Date(0) },
  ];
  let rowsChanged = 0;
  let rowsToAsk = 0;
  const examples: CurrencyExample[] = [];
  const balances: AccountBalanceStatus[] = [];
  for (const file of files) {
    const source = file === review ? sealed : await currencySource(tx, open, batchId, file.batchFileId);
    if (!source) continue;
    const raw = source.events.events;
    const reading = (under: readonly Decided[]) => ({
      events: eventsInAccountCurrency(raw, file, under, source.analysis),
      review: reviewUnderChoice(file, under),
    });
    const was = reading(decisions);
    const will = reading(next);
    const currencyWas = currencyUnder(was.review.accountCurrency);
    const currencyWill = currencyUnder(will.review.accountCurrency);
    const mine: StatementEvent[] = [];
    raw.forEach((e, i) => {
      const to = targetOf(now, file.batchFileId, accountKeyOf(e));
      if (to.fileId !== input.fileId || to.key !== key) return;
      // An operation the bank refused is never written: it neither changes nor becomes a question.
      if (e.bankStatus === "failed") return;
      mine.push(will.events[i]!);
      // FR 6: a row with no date or amount is no operation of the row's count, so it is not one the choice changes.
      if (e.date === null || e.legs.length === 0) return;
      const before = currencyWas(was.events[i]!);
      const after = currencyWill(will.events[i]!);
      if (after === null) rowsToAsk += 1;
      if (before === after) return;
      rowsChanged += 1;
      // IMP-05@main-flows FR 7: an example shows what was typed over the row.
      const typed = typedOf(will.events[i]!)?.fields;
      const amount = typed?.amount ?? e.legs[0]?.amount;
      const date = typed?.date ?? e.date;
      if (examples.length >= CURRENCY_PREVIEW_EXAMPLES || before === null || !amount || !date) return;
      examples.push({
        date,
        description: shownText(typed?.description ?? e.description ?? ""),
        before: money(new Decimal(amount).toFixed(), before),
        after: after === null ? null : money(new Decimal(amount).toFixed(), after),
        purchase: e.original?.currency ? money(e.original.amount, e.original.currency) : null,
      });
    });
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
    const rows = eventsInAccountCurrency(sealed.events.events, review, under, sealed.analysis);
    const { accountCurrency } = reviewUnderChoice(review, under);
    balances.splice(0, balances.length, ...balancesOf(rows, currencyUnder(accountCurrency)));
  }
  const earlier = choiceAt(decisions, input.fileId, key);
  return {
    previous: currencyReadingOf(sealed, key, earlier, held ?? null),
    next: currencyReadingOf(sealed, key, chosen, held ?? null),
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
