import { maskNumbers } from "../domain/index.ts";
import { Decimal } from "@willowsum/domain-kernel";
import { cellText, type StatementEvent } from "../../file-parsers/index.ts";
import { accountBalanceOf } from "./account-balances.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import {
  accountKeyOf,
  currencyReadingOf,
  eventsInAccountCurrency,
  existingAccountOf,
  reviewUnderChoice,
  sameAsAccount,
  targetKeyOf,
  type CurrencyChoice,
  type CurrencyReading,
} from "./account-currency.ts";
import type { AccountRow } from "./account-rows.ts";
import { lentCurrency } from "./apply.ts";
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

/** Each file's stored rows as the parse read them; a file with none is left out. */
export async function currencySources(
  tx: ParseTx,
  open: Open,
  batchId: string,
  fileIds: readonly string[],
): Promise<ReadonlyMap<string, SealedParse>> {
  const wanted = new Set(fileIds);
  const out = new Map<string, SealedParse>();
  for (const p of await tx.parses(batchId, "all")) {
    if (!wanted.has(p.batchFileId) || p.state !== "parsed" || !p.rowsSealed) continue;
    const plain = await open(parsePurpose(p.batchFileId, p.parseId), p.rowsSealed);
    out.set(p.batchFileId, JSON.parse(new TextDecoder().decode(plain)) as SealedParse);
  }
  return out;
}

const choiceAt = (decisions: readonly Decided[], fileId: string, key: string): CurrencyChoice | null => {
  const d = decisions.find((x) => x.slot === `account-currency:${fileId}:${key}`)?.decision;
  return d?.kind === "account-currency" ? { currency: d.currency, multiCurrency: d.multiCurrency } : null;
};

/** The reading fields of one row of the step, by its first file; `{}` — the file's operations have no currency at all. */
export function currencyFieldsOf(
  row: AccountRow,
  sources: ReadonlyMap<string, SealedParse>,
  decisions: readonly Decided[],
  wallets: Wallets,
): Partial<CurrencyReading> {
  const { fileId, key: listed } = row.parts[0]!;
  const sealed = sources.get(fileId);
  if (!sealed) return {};
  const key = listed ?? OWN_ACCOUNT;
  const held = row.accountId === null ? undefined : wallets.get(row.accountId.toLowerCase());
  const reading = currencyReadingOf(sealed, key, choiceAt(decisions, fileId, key), held ?? null);
  if (!reading) return {};
  // The file names its currency outside the rows (a statement's header).
  return reading.currencyBasis === "unknown" && row.currency !== null
    ? { ...reading, currency: row.currency, currencyBasis: "header" }
    : reading;
}

export interface MoneyText {
  readonly amount: string;
  readonly currency: string;
}

export interface CurrencyExample {
  readonly date: string;
  readonly description: string;
  readonly before: MoneyText;
  /** null: the row has no amount in the account's currency and becomes a question. */
  readonly after: MoneyText | null;
  readonly purchase: MoneyText | null;
}

export interface CurrencyPreview {
  readonly previous: CurrencyReading;
  readonly next: CurrencyReading;
  readonly rowsChanged: number;
  readonly rowsToAsk: number;
  readonly examples: readonly CurrencyExample[];
  readonly balanceCheck: "matches" | "differs" | "unknown";
}

export const CURRENCY_PREVIEW_EXAMPLES = 3;
const DESCRIPTION_CHARS = 200;

function described(raw: string | null): string {
  const clean = cellText(raw ?? "", Number.MAX_SAFE_INTEGER);
  const text = maskNumbers(clean) ?? clean;
  return text.length > DESCRIPTION_CHARS ? `${text.slice(0, DESCRIPTION_CHARS)}…` : text;
}

const money = (amount: string, currency: string): MoneyText => ({ amount, currency });

export type CurrencyChoiceRequest = Extract<DecisionInput, { kind: "account-currency" }>;

/** What the choice would change; the space account's wallets come from `walletsOf` (it wins: another is refused). */
export async function previewAccountCurrency(
  tx: ReviewBatchesTx & ParseTx,
  open: Open,
  walletsOf: (accountId: string) => Promise<readonly string[] | undefined>,
  batchId: string,
  input: CurrencyChoiceRequest,
): Promise<CurrencyPreview> {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  if (batch.state !== "parsed" && batch.state !== "needs-review") throw new BatchStateErrorFor(batch.state);
  const reviews = await tx.reviews(batchId);
  const review = reviews.find((r) => r.batchFileId === input.fileId);
  if (!review) throw new BatchNotFoundError();
  const sealed = (await currencySources(tx, open, batchId, [input.fileId])).get(input.fileId);
  if (!sealed) throw new BatchStateErrorFor(batch.state);
  const chosen = checkDecision(input, new Map(reviews.map((r) => [r.batchFileId, r])), 0);
  if (chosen.kind !== "account-currency") throw new Error("a currency choice expected");
  const decisions = await tx.decisions(batchId);
  const key = chosen.account;
  const accountId = existingAccountOf(
    decisions.map((d) => d.decision),
    review,
    key,
  );
  const held = accountId === null ? undefined : await walletsOf(accountId);
  if (held && !sameAsAccount(chosen, held)) throw new DecisionRefused("ACCOUNT_CURRENCY_MISMATCH", 0);

  const slot = `account-currency:${input.fileId}:${key}`;
  const next: Decided[] = [
    ...decisions.filter((d) => d.slot !== slot),
    { slot, fileId: input.fileId, decision: chosen, decidedBy: "", decidedAt: new Date(0) },
  ];
  const raw = sealed.events.events;
  const reading = (under: readonly Decided[]) => ({
    events: eventsInAccountCurrency(raw, review, under, sealed.analysis),
    review: reviewUnderChoice(review, under),
  });
  const was = reading(decisions);
  const will = reading(next);
  const currencyIn = (side: typeof was, i: number): string | null => {
    const e = side.events[i]!;
    return e.legs[0]?.currency ?? e.currency ?? lentCurrency(e, side.review.accountCurrency);
  };
  let rowsChanged = 0;
  let rowsToAsk = 0;
  const examples: CurrencyExample[] = [];
  const mine: StatementEvent[] = [];
  raw.forEach((e, i) => {
    if (targetKeyOf(next, input.fileId, accountKeyOf(e)) !== key) return;
    mine.push(will.events[i]!);
    const before = currencyIn(was, i);
    const after = currencyIn(will, i);
    if (after === null) rowsToAsk += 1;
    if (before === after) return;
    rowsChanged += 1;
    const amount = e.legs[0]?.amount;
    if (examples.length >= CURRENCY_PREVIEW_EXAMPLES || before === null || !amount || !e.date) return;
    examples.push({
      date: e.date,
      description: described(e.description),
      before: money(new Decimal(amount).toFixed(), before),
      after: after === null ? null : money(new Decimal(amount).toFixed(), after),
      purchase: e.original?.currency ? money(e.original.amount, e.original.currency) : null,
    });
  });
  const nothing: CurrencyReading = {
    currency: null,
    multiCurrency: false,
    currencyBasis: "unknown",
    currencyBasisColumn: null,
  };
  const balance = accountBalanceOf(key, mine).status;
  return {
    previous: currencyReadingOf(sealed, key, choiceAt(decisions, input.fileId, key), held ?? null) ?? nothing,
    next: currencyReadingOf(sealed, key, chosen, held ?? null)!,
    rowsChanged,
    rowsToAsk,
    examples,
    balanceCheck: balance === "verified" ? "matches" : balance === "mismatch" ? "differs" : "unknown",
  };
}
