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
  decisionAt,
  targetOf,
  type CurrencyChoice,
  type CurrencyReading,
  NOT_READ,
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
  const out = new Map<string, SealedParse>();
  for (const p of await tx.parses(batchId, "all")) {
    if (!fileIds.includes(p.batchFileId) || p.state !== "parsed" || !p.rowsSealed) continue;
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

export const CURRENCY_PREVIEW_EXAMPLES = 3;
const DESCRIPTION_CHARS = 200;

function described(raw: string | null): string {
  const clean = cellText(raw ?? "", Number.MAX_SAFE_INTEGER);
  const text = maskNumbers(clean) ?? clean;
  return text.length > DESCRIPTION_CHARS ? `${text.slice(0, DESCRIPTION_CHARS)}…` : text;
}

const money = (amount: string, currency: string) => ({ amount, currency });
type Money = ReturnType<typeof money>;
/** `after` null: the row has no amount in the account's currency and becomes a question. */
type CurrencyExample = Record<"date" | "description", string> &
  Record<"before", Money> &
  Record<"after" | "purchase", Money | null>;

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
  const ids = files.map((r) => r.batchFileId);
  const sources = await currencySources(tx, open, batchId, ids);
  const sealed = sources.get(input.fileId);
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
  const balances: string[] = [];
  for (const file of files) {
    const source = sources.get(file.batchFileId);
    if (!source) continue;
    const raw = source.events.events;
    const reading = (under: readonly Decided[]) => ({
      events: eventsInAccountCurrency(raw, file, under, source.analysis),
      review: reviewUnderChoice(file, under),
    });
    const was = reading(decisions);
    const will = reading(next);
    const currencyIn = (side: typeof was, i: number): string | null => {
      const e = side.events[i]!;
      return e.legs[0]?.currency ?? e.currency ?? lentCurrency(e, side.review.accountCurrency);
    };
    const mine: StatementEvent[] = [];
    raw.forEach((e, i) => {
      const to = targetOf(now, file.batchFileId, accountKeyOf(e));
      if (to.fileId !== input.fileId || to.key !== key) return;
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
    balances.push(accountBalanceOf(key, mine).status);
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
    balances.splice(0, balances.length, accountBalanceOf(key, rows).status);
  }
  const earlier = choiceAt(decisions, input.fileId, key);
  return {
    previous: currencyReadingOf(sealed, key, earlier, held ?? null) ?? NOT_READ,
    next: currencyReadingOf(sealed, key, chosen, held ?? null)!,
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
