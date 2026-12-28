// ENG-09@engine FR 7, FR 13: after a rule of an account's memory is corrected, the applied imports it may have affected.
// The imports themselves are not changed: they are read again only after they are cancelled.
import type { BatchState } from "../domain/index.ts";
import type { FormatUse } from "./format-use.ts";
import { mayCancelImport, rollbackUntil } from "./rollback.ts";
import { transactionsWritten } from "./record.ts";

export const AFFECTED_IMPORTS_MAX = 100;
/** One past what is shown, so that «more» is known. */
export const AFFECTED_IMPORTS_READ = AFFECTED_IMPORTS_MAX + 1;

/** A use with its batch and file as they are now. */
export interface AppliedUse extends FormatUse {
  readonly state: BatchState;
  readonly applying: boolean;
  readonly appliedAt: Date;
  readonly createdBy: string;
  readonly fileName: string;
  readonly counts: Readonly<Record<string, number>>;
}

export interface FormatUsesTx {
  recordUse(use: FormatUse): Promise<void>;
  usesOfBatch(batchId: string): Promise<FormatUse[]>;
  /**
   * The uses a correction affects (`affects`), newest apply first; with `than`, only those of other batches applied no
   * later than it.
   */
  affectedUses(correction: Correction, limit: number, than?: EarlierThan): Promise<AppliedUse[]>;
}

export interface EarlierThan {
  readonly batchId: string;
  readonly appliedAt: Date;
}

/** Some of `fields` of a format were corrected, and the format's version from then on is `version`. */
export interface Correction {
  readonly formatId: string;
  readonly fields: readonly string[];
  readonly version: number;
}

/** A file is affected when it confirmed a corrected field of that format by an earlier version and is still applied. */
export const affects = (use: AppliedUse, correction: Correction): boolean =>
  use.formatId === correction.formatId &&
  use.formatVersion < correction.version &&
  correction.fields.some((f) => use.fields.includes(f)) &&
  use.state === "applied" &&
  !use.applying;

export interface AffectedImport {
  readonly batchId: string;
  readonly fileId: string;
  readonly fileName: string;
  readonly accountId: string;
  readonly appliedAt: Date;
  /** How many transactions the import wrote, as the history of imports shows. */
  readonly transactions: number;
  /** Whether the caller may cancel the import now (IMP-16 FR 1). */
  readonly cancellable: boolean;
}

/** The affected files among `uses`, each once, newest apply first; `more` — there are others past the bound. */
export function affectedImports(
  uses: readonly AppliedUse[],
  corrections: readonly Correction[],
  caller: Parameters<typeof mayCancelImport>[0],
  now: Date,
): { items: AffectedImport[]; more: boolean } {
  const found = new Map<string, AppliedUse>();
  for (const use of uses) if (corrections.some((c) => affects(use, c))) found.set(use.fileId, use);
  const items = [...found.values()]
    .sort((a, b) => b.appliedAt.getTime() - a.appliedAt.getTime() || a.fileId.localeCompare(b.fileId))
    .slice(0, AFFECTED_IMPORTS_MAX)
    .map((u) => ({
      batchId: u.batchId,
      fileId: u.fileId,
      fileName: u.fileName,
      accountId: u.accountId,
      appliedAt: u.appliedAt,
      transactions: transactionsWritten(u.counts),
      cancellable: mayCancelImport(caller, u) && now <= rollbackUntil(u.appliedAt),
    }));
  return { items, more: found.size > items.length };
}
