import { FILE_LIMITS, reject } from "../domain/index.ts";

/**
 * Sizes on the request stream (ARC-06@PoC FR 4, NFR-15@PoC FR 18): one budget per upload request, shared by its
 * files. A declared length of the request over 600 MiB refuses the first read before any byte is pulled (not the
 * factory, so the space check of `storeFile` runs first and a full space gets its 100 GB message); each file is read
 * chunk by chunk and the reading stops — the stream is destroyed — the moment the file passes 100 MiB or the request
 * passes 600 MiB, before the rest is buffered or its type is checked. Every upload path reads files through a budget.
 */
export interface UploadBudget {
  /** Gives back the memory the file read last still holds in the shared pool (idempotent); no pool — nothing to give. */
  done(): void;
  /** The file's bytes, read from the stream under both limits. */
  read(stream: AsyncIterable<Uint8Array> & { destroy?(): void }): Promise<Buffer>;
  /** Bytes of the request read so far. */
  readonly used: number;
}

/**
 * One memory limit for every upload of the process (IMP-19 follow-up #1627, owner 2026-12-18): a file is held in memory
 * (up to 100 MiB) while it is read, checked and stored, so the files being held together must stay under `limitBytes`.
 * A read that does not fit is refused at once with `UploadMemoryBusyError` (the API answers 429 with `Retry-After`);
 * it never waits, so a full pool cannot pile up requests. A reservation is given back by its reader on every path.
 */
export class UploadMemoryBusyError extends Error {
  constructor() {
    super("The upload memory of the process is in use");
    this.name = "UploadMemoryBusyError";
  }
}

export interface UploadMemory {
  /** Reserves `bytes` if they fit; false otherwise. */
  tryReserve(bytes: number): boolean;
  release(bytes: number): void;
  /** Bytes reserved now. */
  readonly reserved: number;
  readonly limitBytes: number;
}

export function uploadMemory(limitBytes: number): UploadMemory {
  if (!Number.isSafeInteger(limitBytes) || limitBytes < FILE_LIMITS.fileBytes)
    throw new Error("The upload memory must hold at least one file (100 MiB)");
  let reserved = 0;
  return {
    get reserved() {
      return reserved;
    },
    limitBytes,
    tryReserve(bytes) {
      if (reserved + bytes > limitBytes) return false;
      reserved += bytes;
      return true;
    },
    release(bytes) {
      reserved = Math.max(0, reserved - bytes);
    },
  };
}

export function uploadBudget(
  declaredRequestBytes?: number,
  limits = FILE_LIMITS,
  memory?: UploadMemory,
): UploadBudget {
  const declaredOver = declaredRequestBytes !== undefined && declaredRequestBytes > limits.requestBytes;
  let used = 0;
  let held = 0;
  const give = () => {
    if (held > 0) memory?.release(held);
    held = 0;
  };
  // The file's bytes are kept only up to the file ceiling; what is reserved grows with them, never past it.
  const hold = (bytes: number) => {
    if (!memory || bytes <= held) return;
    if (!memory.tryReserve(bytes - held)) throw new UploadMemoryBusyError();
    held = bytes;
  };
  return {
    get used() {
      return used;
    },
    done: give,
    async read(stream) {
      give(); // the file read before this one is stored by now
      if (declaredOver) {
        stream.destroy?.();
        reject("REQUEST_TOO_LARGE");
      }
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        // The request's declared length bounds this file: reserve that (≤ 100 MiB) before the first byte is pulled.
        hold(
          Math.min(
            limits.fileBytes,
            declaredRequestBytes === undefined ? limits.fileBytes : Math.max(declaredRequestBytes - used, 0),
          ),
        );
        const chunksOf = stream[Symbol.asyncIterator]();
        for (let next = await chunksOf.next(); !next.done; next = await chunksOf.next()) {
          const chunk = next.value;
          size += chunk.length;
          used += chunk.length;
          if (size > limits.fileBytes) {
            chunks.length = 0; // free what was kept: the rest is only counted
            // IMP-19 FR 3: the message names the file's size, so the rest is counted, not kept (nothing is buffered).
            for (let rest = await chunksOf.next(); !rest.done; rest = await chunksOf.next()) {
              size += rest.value.length;
              used += rest.value.length;
              if (used > limits.requestBytes) reject("REQUEST_TOO_LARGE");
            }
            reject("FILE_TOO_LARGE", size);
          }
          if (used > limits.requestBytes) reject("REQUEST_TOO_LARGE");
          hold(size);
          chunks.push(Buffer.from(chunk));
        }
      } catch (error) {
        give();
        stream.destroy?.();
        throw error;
      }
      return Buffer.concat(chunks, size);
    },
  };
}
