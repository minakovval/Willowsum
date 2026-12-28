import {
  completes,
  REPLACE_TOLERANCE,
  REPLACE_WINDOW_DAYS,
  type IncomingRow,
  type KnownTransaction,
} from "../../duplicate-matching/index.ts";
import type { ImportedRowInput, ImportPlanContext, ImportWriteInput } from "../../transactions/index.ts";
import { eventsInAccountCurrency, reviewUnderChoice } from "./account-currency.ts";
import { ADDED_WALLETS_MAX, walletsAdded, type AddedWallet, type AddedWalletsTx } from "./added-wallets.ts";
import type { SkippedRow } from "./applications.ts";
import {
  accountCurrencies,
  accountParts,
  fileRows,
  importedRowInput,
  revertedAlready,
  revertInput,
  withDescriptionMerchants,
  withFileCategories,
  type ApplyBatchesTx,
  type ApplyPorts,
  type ApplyRow,
  currenciesToAdd,
} from "./apply.ts";
import type { BatchesDeps, BatchHandOff } from "./batches.ts";
import { categoriesToCreate } from "./created-categories.ts";
import { fileCategoryChoices } from "./file-category-choices.ts";
import { parsePurpose, type SealedParse } from "./parse.ts";
import { readiness } from "./review.ts";
import type { RollbackTx } from "./rollback.ts";

/**
 * After a rollback, the rows a later batch skipped as duplicates are written (IMP-16@PoC FR 7, AC3; lead decision
 * 2026-11-29, docs/decisions/log/2026-11-29-imp16-gaps.md). A separate step, not the rollback's transaction: the
 * transactions and the journal are modules of their own (ADR-0002). The rollback's step C queues the job
 * `import-sessions.restore-skipped` with the batch id in the same transaction that makes the batch «відкочено»; a job that
 * fails is retried, and a dead one goes back daily (`import-sessions.hand-off-recovery`, #249). Between the rollback and
 * the job the balance lacks those rows for a short time.
 *
 * For each later batch that skipped rows as duplicates of this batch's transactions (`skipped_rows`, written by the
 * apply): only those whose original is rolled back now (a transaction kept with «Залишити змінені» stays the one
 * operation), only into a batch still «застосовано» (one rolled back or deleted meanwhile gets nothing). The row is read
 * again from the later batch's own sealed parse with the decisions it was applied with, and written by module
 * transactions as the batch's transaction under the import lock (`ImportedTransactions.restore`: each row once by its
 * key, so a repeat creates nothing), after the apply's duplicate plan over the transactions as they are under that lock:
 * a row that is a duplicate of another batch's transaction again (two later batches skipped the same original, or an
 * import landed since the rollback) is not written but skipped again against that one. The audit entry of the later batch
 * counts the rows written.
 *
 * A wallet the rolled-back batch added to an account (`batch_added_wallets`, IMP-16@main-flows FR 3) and that is gone
 * when the job runs (the cancel took it, or the person removed it) is made again for the rows that need its currency
 * (owner decision 2026-12-14, #1802): module transactions writes the rows into the new wallet, and it is recorded as
 * added by the later batch, so the cancel of that batch removes it again. Only wallets the rolled-back batch's record
 * names, only for accounts of the later batch's own files, only currencies its rows have.
 */

/** The payload of the job: the batch rolled back (ids only, never a value of a file). */
export interface RestoreJob {
  readonly batchId: string;
}

export interface RestorePorts {
  /** Opens the parse's sealed rows (household `SpaceKeys.openBytes`). */
  readonly open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>;
  /** Module transactions' `ImportedTransactions.rolledBackAmong`. */
  readonly rolledBackAmong: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Module duplicate-matching's `planImport` for the job's space (the apply's plan, never a copy of it). */
  readonly plan: ApplyPorts["plan"];
  /** The apply's: the space's new engine (IMP-01@engine FR 3). Absent — off. */
  readonly pendingOutsideBalance?: ApplyPorts["pendingOutsideBalance"];
  /** The apply's: module categorization's merchant of a row's description for the job's space (BUD-14@PoC FR 19). */
  readonly merchantsOf?: NonNullable<ApplyPorts["merchantsOf"]>;
  /** Module accounts' `walletCurrencies` for the job's space: the currencies the account has now; null — not an account of the space. */
  readonly walletCurrencies?: (accountId: string) => Promise<readonly string[] | null>;
  /**
   * BUD-01@main-flows FR 4 (#1724): module categories' `FileCategoryCreation.match` for the job's space — checks that the
   * categories the batch's decisions name are still the space's. Absent — the restored rows get no category from the file.
   */
  readonly matchCategories?: ApplyPorts["matchCategories"];
  /**
   * Module accounts' `removeImportedWallet` for the job's space (#1814): takes back a wallet this attempt made when its
   * write then failed, so the job's retry makes and records it again (the record is in the job's transaction, which the
   * failure rolls back, and the wallet is in accounts' own). Absent — nothing is taken back.
   */
  readonly removeWallet?: (actorId: string, accountId: string, currency: string) => Promise<unknown>;
  /** Module transactions' `ImportedTransactions.restore`: `plan` runs inside its transaction under the import lock. */
  readonly restore: (
    input: Omit<ImportWriteInput, "attemptId" | "restore">,
    plan: (context: ImportPlanContext) => Promise<void>,
  ) => Promise<{ readonly created: number; readonly written: boolean }>;
}

/** The later batch's apply is not finished (or not written yet): the job fails and is tried again. */
export class RestoreNotReady extends Error {
  constructor() {
    super("The later batch is not applied yet");
    this.name = "RestoreNotReady";
  }
}

export async function restoreSkippedRows(
  deps: BatchesDeps,
  tx: ApplyBatchesTx & RollbackTx,
  ports: RestorePorts,
  job: RestoreJob,
): Promise<{ readonly restored: number }> {
  const rollback = await tx.rollbackOf(job.batchId);
  if (!rollback) return { restored: 0 };
  const skipped = await tx.skippedOf(job.batchId);
  if (skipped.length === 0) return { restored: 0 };
  const rolled = await ports.rolledBackAmong([
    ...new Set(skipped.flatMap((s) => (s.ofTransactionId === null ? [] : [s.ofTransactionId]))),
  ]);
  // A row of a file the rolled-back batch brought in whole has no original of its own: it is due with the rollback.
  const due = skipped.filter(
    (s) => s.ofTransactionId === null || rolled.has(s.ofTransactionId.toLowerCase()),
  );
  const byBatch = new Map<string, (SkippedRow & { batchId: string })[]>();
  for (const s of due) byBatch.set(s.batchId, [...(byBatch.get(s.batchId) ?? []), s]);
  let restored = 0;
  // In the order of the batches' ids: two jobs never lock two batches the other way round.
  for (const batchId of [...byBatch.keys()].sort()) {
    const rows = byBatch.get(batchId)!;
    const batch = await tx.lockBatch(batchId);
    // Rolled back, deleted or never applied: nothing to add to it.
    if (!batch || batch.state !== "applied") continue;
    const application = await tx.application(batchId);
    if (!application || application.inProgress) throw new RestoreNotReady();
    const reviews = await tx.reviews(batchId);
    const decisions = await tx.decisions(batchId);
    const plans = readiness(reviews, decisions).files;
    const currencies = accountCurrencies(reviews, decisions);
    const toCreate = categoriesToCreate(reviews, decisions);
    const choices = fileCategoryChoices(reviews, decisions);
    const parses = new Map((await tx.parses(batchId, "all")).map((p) => [p.batchFileId, p]));
    const pendingOutsideBalance = (await ports.pendingOutsideBalance?.()) ?? false;
    const files: { fileId: string; accountId: string; rows: ApplyRow[]; failed: IncomingRow[] }[] = [];
    for (const fileId of [...new Set(rows.map((r) => r.batchFileId))].sort()) {
      const review = reviews.find((r) => r.batchFileId === fileId);
      const plan = plans.find((p) => p.fileId === fileId);
      const parse = parses.get(fileId);
      if (!review || !plan || parse?.state !== "parsed" || !parse.rowsSealed) throw new RestoreNotReady();
      // #2347: the file's account(s) as the apply took them — bound, decided, made by the batch, or one for each part.
      const parts = accountParts(review, plan, currencies);
      if (parts === null) throw new RestoreNotReady();
      const plain = await ports.open(parsePurpose(parse.batchFileId, parse.parseId), parse.rowsSealed);
      const sealed = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
      const events = eventsInAccountCurrency(sealed.events.events, review, decisions, sealed.analysis);
      for (const part of parts) {
        const accountId = part.review.accountId;
        // Each skipped row is written into the account the apply bound it to, and no other.
        const want = new Set(
          rows
            .filter((r) => r.batchFileId === fileId && r.accountId.toLowerCase() === accountId.toLowerCase())
            .map((r) => r.row),
        );
        if (want.size === 0) continue;
        const read = fileRows(events, part.plan, reviewUnderChoice(part.review, decisions));
        // #1724: the category the file names for each row, as the apply gave it before the rollback.
        // BUD-14@PoC FR 19: the same merchant of the description as the apply writes, over the part's rows as there.
        const merged = await withDescriptionMerchants(read, sealed.analysis, ports);
        const written = await withFileCategories(ports, fileId, merged, events, toCreate, choices, true);
        // IMP-01@engine FR 3: the «Невдала» rows of another batch's reversal that is rolled back now.
        const failed = pendingOutsideBalance ? read.failedRows.filter((r) => want.has(r.row)) : [];
        files.push({ fileId, accountId, rows: written.rows.filter((r) => want.has(r.row)), failed });
      }
    }
    // The wallets the rolled-back batch added and that are not there now, for the rows about to be written (#1802).
    const gone = await missingWallets(tx, ports, job.batchId, files, currenciesToAdd(reviews, decisions));
    if (gone.wallets.length > 0) await tx.recordAddedWallets(batchId, gone.wallets, deps.now());
    // Every account written to and the bound accounts of those files (the lock a rollback of this batch takes); a closed
    // account of a file nothing is written from must not refuse these rows.
    const accountIds = [
      ...new Set([
        ...reviews.flatMap((r) =>
          r.accountId !== null && files.some((f) => f.fileId === r.batchFileId) ? [r.accountId] : [],
        ),
        ...files.map((f) => f.accountId),
      ]),
    ];
    const fileIds = reviews.map((r) => r.batchFileId);
    // The rows now a duplicate of an imported transaction of another batch: skipped again (below).
    const again: { fileId: string; row: number; ofTransactionId: string; ofBatchId: string }[] = [];
    const out = await ports
      .restore(
        {
          batchId,
          actorId: rollback.rolledBackBy,
          accountIds,
          fileIds,
          ...(Object.keys(gone.add).length > 0 ? { addCurrencies: gone.add } : {}),
        },
        async (context) => {
          // The duplicate plan of the apply, over the accounts' transactions as they are under the lock: the operations
          // an earlier restore of this job, or an import since the rollback, brought in are duplicates again — never
          // written twice (#812 review 6105605038).
          const batchOf = new Map<string, string>();
          // IMP-01@engine FR 3: the «в обробці» ones a completed row may replace, with their amounts — «Очікує», and,
          // with the new engine, a posted one too (merged with a manual operation).
          const outside = new Map<string, ImportedRowInput["amount"]>();
          // IMP-01@engine FR 3: the records of a reversal and the completed rows that have replaced nothing yet.
          const reversals = new Map<string, KnownTransaction>();
          const completed = new Map<string, KnownTransaction>();
          const candidates: Parameters<ApplyPorts["plan"]>[0]["candidates"] = {
            page: async (householdId, query) => {
              const page = await context.candidates.page(householdId, query);
              for (const t of page) {
                if (t.importBatchId !== null) batchOf.set(t.transactionId.toLowerCase(), t.importBatchId);
                if (t.status === "pending" || (pendingOutsideBalance && t.bankStatus === "processing"))
                  outside.set(t.transactionId.toLowerCase(), t.amount);
                if (!pendingOutsideBalance || t.source !== "imported") continue;
                if (t.bankStatus === "failed") reversals.set(t.transactionId, t);
                else if (
                  t.status === "posted" &&
                  t.bankStatus !== "processing" &&
                  (t as KnownTransaction).statementSource !== false &&
                  !t.merged &&
                  !t.matched &&
                  !t.transfer
                )
                  completed.set(t.transactionId, t);
              }
              return page;
            },
          };
          // IMP-05@main-flows FR 12 (#2485): the batch rolled back is not «застосовано» any more, so it is not among them.
          const filledBefore = files.some((f) => f.rows.some((r) => r.filled))
            ? await tx.filledBefore(batchId)
            : [];
          for (const f of files) {
            completed.clear();
            const planned = await ports.plan(
              { candidates },
              {
                batchId,
                accountId: f.accountId,
                rows: f.rows,
                ...(f.failed.length > 0 ? { failed: f.failed } : {}),
                sameFileAppliedIn: null,
                creditCard: context.creditCard(f.accountId),
                filledBefore,
                restoredFile: f.fileId,
              },
            );
            const byRow = new Map(f.rows.map((r) => [r.row, r]));
            const create: ImportedRowInput[] = [];
            const covered = pendingOutsideBalance
              ? coveredPending(f.rows, planned, [...completed.values()])
              : new Map<number, string | null>();
            for (const o of planned) {
              if (covered.has(o.row)) {
                const of = covered.get(o.row)!;
                const ofBatchId = of === null ? undefined : batchOf.get(of.toLowerCase());
                if (
                  of !== null &&
                  ofBatchId !== undefined &&
                  ofBatchId !== batchId &&
                  ofBatchId !== job.batchId
                )
                  again.push({ fileId: f.fileId, row: o.row, ofTransactionId: of, ofBatchId });
                continue;
              }
              if (o.kind === "revert") {
                const amount = outside.get(o.reverts.toLowerCase());
                const row = f.failed.find((r) => r.row === o.row)!;
                if (amount !== undefined)
                  create.push(
                    revertInput(f.fileId, f.accountId, row, { transactionId: o.reverts, amount }, true),
                  );
                continue;
              }
              // A new row, a repeat in the file or a «Можливий дубль» is written; any other outcome (a duplicate, a
              // manual or pending transaction that is the same operation) is not — one operation, once.
              if (o.kind === "import" || o.kind === "repeat" || o.kind === "possible-duplicate")
                create.push(
                  importedRowInput(f.fileId, f.accountId, byRow.get(o.row)!, pendingOutsideBalance),
                );
              else if (o.kind === "replace") {
                // IMP-01@engine FR 3, AC 4: the rollback gave the «в обробці» one back outside the balance; the completed
                // row replaces it again, or the operation would never move the balance. Switch off: a posted one stays.
                const amount = outside.get(o.replaces.toLowerCase());
                if (amount !== undefined)
                  create.push({
                    ...importedRowInput(f.fileId, f.accountId, byRow.get(o.row)!, pendingOutsideBalance),
                    replaces: { transactionId: o.replaces, amount },
                  });
              } else if (o.kind === "duplicate") {
                const ofBatchId = batchOf.get(o.of.toLowerCase());
                // The original kept by the rollback (changed by hand) is a duplicate in the batch just rolled back: the
                // operation exists, the row is settled — not skipped again against a batch that cannot take it.
                if (ofBatchId !== undefined && ofBatchId !== batchId && ofBatchId !== job.batchId)
                  again.push({ fileId: f.fileId, row: o.row, ofTransactionId: o.of, ofBatchId });
              }
            }
            for (const s of revertedAlready(f.accountId, batchId, f.failed, planned, reversals.values()))
              if (s.ofBatchId !== job.batchId)
                again.push({ fileId: f.fileId, row: s.row, ofTransactionId: s.of, ofBatchId: s.ofBatchId });
            // IMP-04@main-flows FR 4 (#1798): a table row another row of the space stands for by its fingerprint now is
            // not written: skipped again against that row's batch, as a duplicate of the plan is (a row of no batch, or of
            // this one, is the operation already — settled).
            const { held } = await context.create(create);
            for (const h of held)
              if (h.ofBatchId !== null && h.ofBatchId !== batchId && h.ofBatchId !== job.batchId)
                again.push({ fileId: h.fileId, row: h.row, ofTransactionId: h.of, ofBatchId: h.ofBatchId });
          }
        },
      )
      .catch((error: unknown) => takeBack(ports, rollback.rolledBackBy, gone.wallets, error));
    // The batch was rolled back meanwhile (its rollback is recorded in module transactions): nothing was done.
    if (!out.written) continue;
    // The batch a row is skipped again against is locked before the row is bound to it: its rollback (step C, which
    // queues its restore) waits for this job; one already rolled back meanwhile — the job is tried again, and then the
    // row is written (its transactions are hidden from the plan).
    for (const ofBatchId of [...new Set(again.map((a) => a.ofBatchId))].sort()) {
      const target = await tx.lockBatch(ofBatchId);
      if (!target || target.state !== "applied") throw new RestoreNotReady();
    }
    for (const a of again) await tx.repointSkipped(batchId, a.fileId, a.row, a);
    const skippedAgain = new Set(again.map((a) => `${a.fileId}:${a.row}`));
    // A row the parse does not give (any more) was not written: it stays recorded, never marked as restored.
    const read = new Set(files.flatMap((f) => [...f.rows, ...f.failed].map((r) => `${f.fileId}:${r.row}`)));
    await tx.markRestored(
      batchId,
      rows
        .filter(
          (r) => read.has(`${r.batchFileId}:${r.row}`) && !skippedAgain.has(`${r.batchFileId}:${r.row}`),
        )
        .map((r) => ({ batchFileId: r.batchFileId, row: r.row })),
      deps.now(),
    );
    if (out.created > 0) {
      const handOff: BatchHandOff = {
        entityId: batchId,
        actorAccountId: rollback.rolledBackBy,
        action: "update",
        changeId: deps.newId(),
        changes: [{ field: "rows.restored", before: null, after: String(out.created) }],
      };
      await tx.enqueueHandOff(handOff);
    }
    restored += out.created;
  }
  return { restored };
}

/**
 * IMP-01@engine FR 3, AC 4: the skipped «в обробці» rows whose completed copy is there already — a row of the same
 * restore, or a transaction that replaced nothing (FR 6's window and tolerance, one to one). Writing such a row would
 * count the operation twice. Each with the transaction that covers it; null — a row of the same restore.
 */
export function coveredPending(
  rows: readonly ApplyRow[],
  planned: Awaited<ReturnType<ApplyPorts["plan"]>>,
  completed: readonly KnownTransaction[],
): ReadonlyMap<number, string | null> {
  const byRow = new Map(rows.map((r) => [r.row, r]));
  const written = planned.flatMap((o) =>
    o.kind === "import" || o.kind === "repeat" || o.kind === "possible-duplicate" ? [byRow.get(o.row)!] : [],
  );
  const free: { readonly of: string | null; readonly amount: ApplyRow["amount"]; readonly date: string }[] = [
    ...written.filter((r) => r.bankStatus !== "processing").map((r) => ({ ...r, of: null })),
    ...completed.map((t) => ({ of: t.transactionId, amount: t.bankAmount ?? t.amount, date: t.date })),
  ];
  // By currency, day and a cell of the tolerance's cap, then by the exact amount (each list in the order of `free`): a
  // row looks only at the amounts near its own on the days of the window, never at every completed one.
  const cell = (amount: ApplyRow["amount"]) => amount.amount.div(REPLACE_TOLERANCE).floor();
  const slot = (currency: string, date: string, at: string) => `${currency} ${date} ${at}`;
  const near = new Map<string, Map<string, number[]>>();
  for (let i = free.length - 1; i >= 0; i--) {
    const c = free[i]!;
    const key = slot(c.amount.currency, c.date, cell(c.amount).toFixed());
    const amounts = near.get(key) ?? new Map<string, number[]>();
    near.set(key, amounts);
    const exact = c.amount.amount.toString();
    const list = amounts.get(exact);
    if (list) list.push(i);
    else amounts.set(exact, [i]);
  }
  const windows = new Map<string, readonly string[]>();
  const windowOf = (date: string) => {
    const days =
      windows.get(date) ??
      Array.from({ length: REPLACE_WINDOW_DAYS + 1 }, (_, n) =>
        new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10),
      );
    windows.set(date, days);
    return days;
  };
  const covered = new Map<number, string | null>();
  for (const r of written) {
    if (r.bankStatus !== "processing") continue;
    const at = cell(r.amount);
    const cells = [at.minus(1), at, at.plus(1)].map((c) => c.toFixed());
    let first: number[] | null = null;
    for (const day of windowOf(r.date))
      for (const c of cells)
        for (const list of near.get(slot(r.amount.currency, day, c))?.values() ?? []) {
          const i = list.at(-1);
          if (i !== undefined && (first === null || i < first.at(-1)!) && completes(free[i]!, r))
            first = list;
        }
    if (first) covered.set(r.row, free[first.pop()!]!.of);
  }
  return covered;
}

/**
 * #1814: the write failed; when module accounts made a wallet for it (their transaction is their own) it is taken back
 * before the failure goes on, so no wallet outlives the record the failure rolls back and the retry makes and records
 * it again. A wallet that holds something stays (`kept`). Best effort: its own failure never hides the write's.
 */
async function takeBack(
  ports: Pick<RestorePorts, "removeWallet">,
  actorId: string,
  wallets: readonly AddedWallet[],
  error: unknown,
): Promise<never> {
  const remove = ports.removeWallet;
  if (remove) for (const w of wallets) await remove(actorId, w.accountId, w.currency).catch(() => undefined);
  throw error;
}

/**
 * #1802: of the wallets the rolled-back batch `from` added, those the rows `files` (of one later batch) need and the
 * account does not have now. `add` is what the write may add to a single-currency account (the person's decision is not
 * asked again: the batch's own record is the decision).
 *
 * IMP-05@main-flows FR 12 (#2485): a filled row may be held in another currency than the rolled-back batch wrote, so no
 * record of that batch names it. Its wallet is the one the later batch's own apply would have made (`own`, the person's
 * «+ додати ще валюту» of that batch; an account in several currencies takes it without one).
 */
async function missingWallets(
  tx: Pick<AddedWalletsTx, "addedWallets">,
  ports: Pick<RestorePorts, "walletCurrencies">,
  from: string,
  files: readonly { accountId: string; rows: readonly ApplyRow[] }[],
  own: Readonly<Record<string, readonly string[]>>,
): Promise<{ readonly wallets: readonly AddedWallet[]; readonly add: Record<string, string[]> }> {
  const none = { wallets: [], add: {} };
  if (!ports.walletCurrencies) return none;
  const recorded = await tx.addedWallets(from, ADDED_WALLETS_MAX);
  if (recorded.length === 0 && !files.some((f) => f.rows.some((r) => r.filled))) return none;
  const wallets: AddedWallet[] = [];
  const add: Record<string, string[]> = {};
  for (const accountId of [...new Set(files.map((f) => f.accountId))].sort()) {
    const id = accountId.toLowerCase();
    const decided = recorded.filter((w) => w.accountId.toLowerCase() === id).map((w) => w.currency);
    const have = await ports.walletCurrencies(accountId);
    if (have === null) return none;
    const rows = files.filter((f) => f.accountId === accountId).flatMap((f) => f.rows);
    const currencies = rows.map((r) => r.amount.currency);
    const missing = [...new Set(currencies)].filter((c) => !have.includes(c));
    const mine = Object.entries(own).find(([k]) => k.toLowerCase() === id)?.[1] ?? [];
    const chosen = walletsAdded(
      accountId,
      have,
      missing.filter((c) => !decided.includes(c) && rows.some((r) => r.filled && r.amount.currency === c)),
      mine,
    );
    // sec1809 round 2: a currency the record does not name refuses the whole write (module transactions). The wallets
    // are made in module accounts' own transaction and the record in the job's, so a wallet made before that refusal
    // would stay without a record: then nothing is made at all.
    if (missing.some((c) => !decided.includes(c) && !chosen.some((w) => w.currency === c))) return none;
    if (missing.length === 0) continue;
    const made = [...walletsAdded(accountId, have, currencies, decided), ...chosen];
    wallets.push(...made);
    add[accountId] = made.map((w) => w.currency);
  }
  return { wallets, add };
}
