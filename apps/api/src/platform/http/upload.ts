import type { IncomingHttpHeaders } from "node:http";
import type { Readable } from "node:stream";
import { Busboy } from "@fastify/busboy";
import { logEvent } from "../telemetry/signals.ts";
import { UPLOAD_IDLE_TIMEOUT_MS } from "./limits.ts";
import { ApiProblem } from "./problem.ts";
import type { UploadInput, UploadPart } from "./route.ts";

/**
 * The files of an upload route's request (ARC-06 FR 4, NFR-15 FR 18): `multipart/form-data` read by `@fastify/busboy`
 * (MIT, the multipart reader of Fastify and undici, no dependencies) straight from the request stream. Files come one
 * by one, each as a stream the module reads under its own size budget; nothing is buffered here. Fields, more than
 * `maxFiles` files or more than `maxBytes` bytes of the request (counted on the raw stream, skipped files too) end the
 * request: 400 or 413, and the file being read fails with the same problem; over the byte limit the rest is dropped for
 * `OVER_LIMIT_LINGER_MS`, then the connection ends.
 */
export const MULTIPART_RE = /^multipart\/form-data\s*;/i;

/** How long a request over its byte limit is still read (and dropped) after the 413, before its connection ends. */
export const OVER_LIMIT_LINGER_MS = 5_000;

/** `idleMs`: how long the body may send nothing before the request ends with 408 (default `UPLOAD_IDLE_TIMEOUT_MS`). */
type UploadLimits = { readonly maxFiles: number; readonly maxBytes: number; readonly idleMs?: number };

export function uploadInput(raw: Readable, headers: IncomingHttpHeaders, limits: UploadLimits): UploadInput {
  const declared = Number(headers["content-length"]);
  return {
    declaredBytes: Number.isSafeInteger(declared) && declared >= 0 ? declared : undefined,
    files: readFiles(raw, headers, limits),
  };
}

async function* readFiles(
  raw: Readable,
  headers: IncomingHttpHeaders,
  limits: UploadLimits,
): AsyncGenerator<UploadPart> {
  let parser;
  try {
    parser = Busboy({
      headers: headers as IncomingHttpHeaders & { "content-type": string },
      limits: { files: limits.maxFiles, fields: 0, parts: limits.maxFiles, headerPairs: 20 },
    });
  } catch {
    throw new ApiProblem("MALFORMED_REQUEST");
  }
  const queue: (UploadPart | null)[] = [];
  let failure: ApiProblem | undefined;
  let current: Readable | undefined;
  let wake: (() => void) | undefined;
  const notify = () => {
    wake?.();
    wake = undefined;
  };
  const fail = (problem: ApiProblem) => {
    failure ??= problem;
    current?.destroy(failure);
    raw.unpipe(parser);
    raw.resume();
    notify();
  };
  let total = 0;
  let over = false;
  const count = (chunk: Buffer) => {
    total += chunk.length;
    if (total > limits.maxBytes && !over) {
      over = true;
      fail(new ApiProblem("PAYLOAD_TOO_LARGE"));
      // The client gets its 413 (#582 item 8): the rest of the request is read and dropped for a short while
      // («lingering close»), so the answer reaches a client still sending; then the connection ends. The ceiling holds:
      // nothing past it reaches a file.
      const linger = setTimeout(() => raw.destroy(), OVER_LIMIT_LINGER_MS);
      linger.unref();
      raw.once("close", () => clearTimeout(linger));
    }
  };
  // IMP-19 FR 2: a body that sends nothing for `idleMs` ends with 408 (the whole-request deadline is the server's). The
  // parser and the file stream are released like on any failure, and the connection ends after the same short linger.
  // The bound runs only while the request stream is flowing: when the consumer is slow (storage, backpressure) the
  // stream is paused, nothing can arrive, and the wait is the server's, not the client's.
  let idle: NodeJS.Timeout | undefined;
  let ended = false;
  const stopIdle = () => {
    clearTimeout(idle);
    idle = undefined;
  };
  const armIdle = () => {
    stopIdle();
    if (ended) return;
    idle = setTimeout(onIdle, limits.idleMs ?? UPLOAD_IDLE_TIMEOUT_MS);
  };
  const onIdle = () => {
    if (failure) return;
    logEvent("api.request_body_deadline", "warn", {
      "ws.problem.code": "REQUEST_TIMEOUT",
      "http.response.status_code": 408,
    });
    fail(new ApiProblem("REQUEST_TIMEOUT"));
    parser.destroy();
    const linger = setTimeout(() => raw.destroy(), OVER_LIMIT_LINGER_MS);
    linger.unref();
    raw.once("close", () => clearTimeout(linger));
  };
  const endIdle = () => {
    ended = true;
    stopIdle();
  };
  armIdle();
  raw.on("data", armIdle);
  raw.on("pause", stopIdle);
  // «resume» is emitted on a later tick: by then the stream may be paused again, and the wait is still the server's.
  raw.on("resume", () => {
    if (!raw.isPaused()) armIdle();
  });
  raw.once("close", endIdle);
  raw.once("end", endIdle);
  raw.on("data", count);
  parser.on("file", (_field, stream, fileName) => {
    current = stream;
    // A file's stream fails with the request's problem (`fail`); its reader, if any, gets it from the iterator.
    stream.on("error", () => undefined);
    queue.push({
      fileName,
      stream: {
        // Not destroyed when the reader stops early: the rest of the file is skipped and the next one read.
        [Symbol.asyncIterator]: () => stream.iterator({ destroyOnReturn: false }),
        destroy: () => void stream.resume(),
      },
    });
    notify();
  });
  parser.on("field", () => fail(new ApiProblem("VALIDATION_FAILED")));
  parser.on("fieldsLimit", () => fail(new ApiProblem("VALIDATION_FAILED")));
  parser.on("filesLimit", () => fail(new ApiProblem("PAYLOAD_TOO_LARGE")));
  parser.on("partsLimit", () => fail(new ApiProblem("PAYLOAD_TOO_LARGE")));
  parser.on("error", () => fail(new ApiProblem("MALFORMED_REQUEST")));
  parser.on("finish", () => {
    queue.push(null);
    notify();
  });
  raw.on("aborted", () => fail(new ApiProblem("MALFORMED_REQUEST")));
  raw.pipe(parser);
  let finished = false;
  try {
    for (;;) {
      if (failure) throw failure;
      const next = queue.shift();
      if (next === undefined) {
        await new Promise<void>((resolve) => (wake = resolve));
        continue;
      }
      if (next === null) {
        finished = true;
        return;
      }
      yield next;
      next.stream.destroy();
    }
  } finally {
    if (!finished) {
      // The reader stopped (a problem or its own error): the rest of the request is drained, still counted.
      raw.unpipe(parser);
      current?.resume();
      raw.resume();
    }
  }
}
