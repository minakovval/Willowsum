import { FILE_LIMITS, reject } from "../domain/index.ts";

/**
 * Sizes on the request stream (ARC-06@PoC FR 4, NFR-15@PoC FR 18): one budget per upload request, shared by its
 * files. A declared length of the request over 600 MiB refuses the first read before any byte is pulled (not the
 * factory, so the space check of `storeFile` runs first and a full space gets its 100 GB message); each file is read
 * chunk by chunk and the reading stops — the stream is destroyed — the moment the file passes 100 MiB or the request
 * passes 600 MiB, before the rest is buffered or its type is checked. Every upload path reads files through a budget.
 */
export interface UploadBudget {
  /** The file's bytes, read from the stream under both limits. */
  read(stream: AsyncIterable<Uint8Array> & { destroy?(): void }): Promise<Buffer>;
  /** Bytes of the request read so far. */
  readonly used: number;
}

export function uploadBudget(declaredRequestBytes?: number, limits = FILE_LIMITS): UploadBudget {
  const declaredOver = declaredRequestBytes !== undefined && declaredRequestBytes > limits.requestBytes;
  let used = 0;
  return {
    get used() {
      return used;
    },
    async read(stream) {
      if (declaredOver) {
        stream.destroy?.();
        reject("REQUEST_TOO_LARGE");
      }
      const chunks: Buffer[] = [];
      let size = 0;
      try {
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
          chunks.push(Buffer.from(chunk));
        }
      } catch (error) {
        stream.destroy?.();
        throw error;
      }
      return Buffer.concat(chunks, size);
    },
  };
}
