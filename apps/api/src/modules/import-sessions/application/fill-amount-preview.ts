import { maskNumbers } from "../domain/index.ts";
import { eventsInAccountCurrency, shownText } from "./account-currency.ts";
import { BatchNotFoundError, BatchStateErrorFor } from "./batches.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import { filledOf } from "./fill-amount.ts";
import { parsePurpose, type ParseTx, type SealedParse } from "./parse.ts";
import { checkDecision, slotOf, type Decided, type DecisionInput } from "./review.ts";
import { rowFacts } from "./typed-fields.ts";

/**
 * IMP-05@main-flows: what a person sees before a column fills the empty amounts — the columns that may be offered, and
 * for the chosen one a few rows, their count and the confirmation's figures. Reads the stored rows only: nothing is
 * parsed and nothing is stored.
 */
type Open = (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>;

export const FILL_PREVIEW_EXAMPLES = 3;

export async function previewFillAmount(
  tx: ReviewBatchesTx & ParseTx,
  open: Open,
  batchId: string,
  fileId: string,
  /** Null — only the columns are asked for. */
  chosen: { readonly column: number; readonly currency: string } | null,
) {
  const batch = await tx.findBatch(batchId);
  if (!batch) throw new BatchNotFoundError();
  if (batch.state !== "parsed" && batch.state !== "needs-review") throw new BatchStateErrorFor(batch.state);
  const reviews = await tx.reviews(batchId);
  const review = reviews.find((r) => r.batchFileId === fileId);
  if (!review) throw new BatchNotFoundError();
  const p = (await tx.parses(batchId, fileId)).find((x) => x.batchFileId === fileId);
  if (p?.state !== "parsed" || !p.rowsSealed) throw new BatchStateErrorFor(batch.state);
  const plain = await open(parsePurpose(p.batchFileId, p.parseId), p.rowsSealed);
  const sealed = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
  const { events } = sealed.events;

  const offered = new Map<number, { header: string; rows: number }>();
  for (const e of events)
    for (const f of e.fillers ?? []) {
      const column = offered.get(f.column) ?? { header: maskNumbers(f.header)!, rows: 0 };
      offered.set(f.column, { ...column, rows: column.rows + 1 });
    }
  const columns = [...offered].sort(([a], [b]) => a - b).map(([column, o]) => ({ column, ...o }));
  if (chosen === null) return { columns, preview: null };

  const input: DecisionInput = { kind: "fill-amount", fileId, ...chosen };
  const facts = new Map([[fileId, new Map(events.map((e) => [e.row, rowFacts(e)]))]]);
  const decision = checkDecision(
    input,
    new Map(reviews.map((r) => [r.batchFileId, r])),
    0,
    undefined,
    undefined,
    undefined,
    facts,
  );
  if (decision.kind !== "fill-amount") throw new Error("a column choice expected");
  const slot = slotOf(input);
  const decisions = await tx.decisions(batchId);
  const next: Decided[] = [
    ...decisions.filter((d) => d.slot !== slot),
    { slot, fileId, decision, decidedBy: "", decidedAt: new Date(0) },
  ];
  // An operation the bank refused is never written: it is neither filled nor left without an amount.
  const rows = eventsInAccountCurrency(events, review, next, sealed.analysis).filter(
    (e) => e.bankStatus !== "failed",
  );
  const filled = rows.filter((e) => filledOf(e) !== undefined);
  const unsure = new Set(decision.unsure);
  return {
    columns,
    preview: {
      rows: filled.length,
      stillEmpty: rows.filter((e) => e.legs.length === 0).length,
      unsureSign: filled.filter((e) => unsure.has(e.row)).length,
      examples: filled.slice(0, FILL_PREVIEW_EXAMPLES).map((e) => ({
        row: e.row,
        date: e.date,
        description: shownText(e.description ?? ""),
        amount: filledOf(e)!.amount,
        currency: filledOf(e)!.currency,
      })),
    },
  };
}
