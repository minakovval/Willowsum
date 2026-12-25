// Unpacking the parts of a book over node:zlib: the `Unzip` port of the engine's Excel reader.
import { crc32, inflateRawSync } from "node:zlib";

import type { Unzip } from "../../domain/engine/index.ts";

export const zlibUnzip: Unzip = {
  inflate(data, cap) {
    try {
      return inflateRawSync(data, { maxOutputLength: Math.max(cap, 1) });
    } catch (error) {
      return (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "too-large" : "damaged";
    }
  },
  crc32: (bytes) => crc32(bytes),
};
