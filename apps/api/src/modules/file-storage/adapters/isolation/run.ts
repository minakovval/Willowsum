import { runIsolated } from "../../../../platform/process/isolated.ts";
import { turnsOf } from "../../../../platform/process/turns.ts";
import {
  FileRejectedError,
  INSPECTION_LIMITS,
  PARSE_CEILINGS,
  REJECTION_CODES,
  type RejectionCode,
} from "../../domain/index.ts";
import type { ArchiveMember } from "../inspection/archive.ts";
import type { Ceilings, Inspection } from "../inspection/inspect.ts";

/**
 * Parsing in a separate worker (ARC-06@PoC FR 4 and row «Розбір в окремому процесі», NFR-15@PoC FR 18, IMP-01@PoC
 * FR 13): every uploaded file is inspected in a fresh worker thread with a heap limit (512 MiB) and a time limit
 * (60 s) — the platform's `runIsolated`. A worker that runs out of memory, runs out of time or crashes is ended alone:
 * the file is rejected (PARSE_MEMORY, PARSE_TIMEOUT, CORRUPTED) and the API's own thread keeps answering. The worker
 * gets a copy of the bytes, no environment and no stdout or stderr of its own (nothing of a file reaches the logs).
 * At most `concurrent` inspections of one inspector run at a time; the others wait their turn, in order, holding no
 * copy of the bytes and no worker.
 */
export interface Inspector {
  /** The inspection of the file, or a `FileRejectedError`. */
  inspect(bytes: Uint8Array, history?: boolean): Promise<Inspection>;
  /**
   * IMP-01@import FR 10: the files of a ZIP or GZ archive, unpacked in a worker under the same limits; null when the
   * bytes are not an archive. `name` names the content of a GZ file. A `FileRejectedError` rejects the whole archive.
   */
  expand(bytes: Uint8Array, name: string): Promise<readonly ArchiveMember[] | null>;
}

export interface IsolationOptions {
  readonly memoryMb?: number;
  readonly timeoutMs?: number;
  readonly ceilings?: Ceilings;
  /** Inspection workers at a time; the rest wait in order. Default `PARSE_CEILINGS.concurrent`. */
  readonly concurrent?: number;
  /** The worker script; tests pass one that misbehaves on purpose. */
  readonly workerUrl?: URL;
}

const WORKER_URL = new URL("./worker.ts", import.meta.url);
const CODES: ReadonlySet<string> = new Set(REJECTION_CODES);

export function isolatedInspector(options: IsolationOptions = {}): Inspector {
  const limits = {
    memoryMb: options.memoryMb ?? INSPECTION_LIMITS.memoryMb,
    timeoutMs: options.timeoutMs ?? INSPECTION_LIMITS.timeoutMs,
  };
  const ceilings = options.ceilings ?? PARSE_CEILINGS;
  const url = options.workerUrl ?? WORKER_URL;
  const turns = turnsOf(options.concurrent ?? PARSE_CEILINGS.concurrent);
  async function run<T>(bytes: Uint8Array, job: object): Promise<T> {
    // The turn is taken first: a waiting job holds no copy of the bytes and no worker.
    const outcome = await turns.run(() => {
      const copy = new Uint8Array(bytes);
      return runIsolated<T>(url, { ...job, bytes: copy, ceilings }, [copy.buffer], limits);
    });
    if (outcome.ok) return outcome.value;
    const code: RejectionCode =
      outcome.failure === "memory"
        ? "PARSE_MEMORY"
        : outcome.failure === "timeout"
          ? "PARSE_TIMEOUT"
          : outcome.failure === "refused" && CODES.has(outcome.code)
            ? (outcome.code as RejectionCode)
            : "CORRUPTED";
    throw new FileRejectedError(code);
  }
  return {
    inspect: (bytes, history = false) => run<Inspection>(bytes, { history }),
    expand: (bytes, name) => run<readonly ArchiveMember[] | null>(bytes, { expand: name }),
  };
}
