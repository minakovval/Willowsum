import type { ApiClient } from "@willowsum/api-contract";
import type { Outcome } from "../../auth/api.ts";
import type { ParseView } from "../api.ts";
import { loadReviewRows } from "../reviewApi.ts";
import { bounded } from "../useReviewStep.ts";
import { loadReading, type Reading } from "./readingApi.ts";

/** What «Рахунки» needs of a file read by the new engine (ENG-08@engine FR 4). */
export interface EngineFile {
  /** The fields the parse says are open (`checks.engine.open`). */
  readonly asked: readonly { readonly field: string; readonly table: number | null }[];
  readonly reading: Reading | null;
  /** The row of the file shown as the example of an account, by the account's key («own» — the only one). */
  readonly rows: ReadonlyMap<string, number>;
  /** Rows of the only account while no operation is read: its sum column is not known yet; null otherwise. */
  readonly unread: number | null;
}

/** The only account of a reading while its operations are not read (ENG-08@engine AC 12): its rows and one of them. */
function unreadOf(
  reading: Reading | null,
): { readonly rows: number; readonly row: number | undefined } | null {
  const [only, ...others] = reading?.blocks ?? [];
  if (!reading || !only?.rows || only.records > 0 || others.length > 0) return null;
  return { rows: only.rows, row: reading.lines.find((l) => l.record === only.example)?.row };
}

interface Checks {
  readonly engine?: { readonly open?: EngineFile["asked"] };
  readonly accounts?: { readonly accounts?: readonly { key: string; firstRow?: number }[] } | null;
}

/** The files the new engine read (`checks.engine`): with the engine off there is none, so nothing is requested. */
export async function loadEngineFiles(
  api: ApiClient,
  batchId: string,
  files: ParseView["files"],
): Promise<Outcome<ReadonlyMap<string, EngineFile>>> {
  const out = new Map<string, EngineFile>();
  for (const f of files) {
    const checks = f.checks as Checks | null;
    if (!checks?.engine) continue;
    const reading = await bounded(loadReading(api, batchId, f.fileId));
    if (!reading.ok) return reading;
    const read = reading.data.reading ?? null;
    const unread = checks.accounts ? null : unreadOf(read);
    const rows = new Map<string, number>();
    for (const a of checks.accounts?.accounts ?? []) if (a.firstRow) rows.set(a.key, a.firstRow);
    if (!checks.accounts) {
      // The only account of a file: its first row. Without it the card stands without the example.
      const first = await bounded(loadReviewRows(api, batchId, f.fileId, undefined, null));
      const row = first.ok ? (first.data.items[0]?.row ?? unread?.row) : unread?.row;
      if (row !== undefined) rows.set("own", row);
    }
    out.set(f.fileId, { asked: checks.engine.open ?? [], reading: read, rows, unread: unread?.rows ?? null });
  }
  return { ok: true, data: out };
}
