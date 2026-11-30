import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { ApiProblem } from "./problem.ts";
import { uploadInput } from "./upload.ts";

/**
 * Security review of PR 819 (IMP-19@PoC FR 2): the idle bound pauses while the server applies backpressure, and it
 * starts again when the server catches up — also when the client sent nothing more meanwhile.
 */
const PART = '--b\r\nContent-Disposition: form-data; name="files"; filename="a.csv"\r\n\r\n';
const IDLE_MS = 200;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One chunk the parser cannot take at once (the request stream pauses), then nothing more from the client. */
async function behindThenQuiet(settleFirst: boolean) {
  const raw = new PassThrough();
  const input = uploadInput(
    raw,
    { "content-type": "multipart/form-data; boundary=b" },
    { maxFiles: 5, maxBytes: 8 << 20, idleMs: IDLE_MS },
  );
  const first = input.files[Symbol.asyncIterator]().next();
  if (settleFirst) await tick();
  raw.write(Buffer.concat([Buffer.from(PART), Buffer.alloc(1 << 20, 0x61)]));
  const part = await first;
  // The server is the slow side for longer than the bound.
  await sleep(IDLE_MS * 3);
  const chunks = (part.value as { stream: AsyncIterable<Uint8Array> }).stream[Symbol.asyncIterator]();
  let read = 0;
  const caughtUp = Date.now();
  const error = await (async () => {
    for (let next = await chunks.next(); !next.done; next = await chunks.next()) read += next.value.length;
  })().then(
    () => undefined,
    (e: unknown) => e,
  );
  raw.destroy();
  return { read, error, afterMs: Date.now() - caughtUp };
}

describe("sec819: the upload idle bound around backpressure (IMP-19@PoC FR 2, security review of PR 819)", () => {
  it("sec819: a client that goes quiet while the server is behind is cut once the server has caught up", async () => {
    const { read, error, afterMs } = await behindThenQuiet(true);
    expect(read).toBe(1 << 20);
    expect(error).toBeInstanceOf(ApiProblem);
    expect((error as ApiProblem).code).toBe("REQUEST_TIMEOUT");
    // The bound runs again from the moment the server caught up: not never (only the 600 s deadline left).
    expect(afterMs).toBeLessThan(IDLE_MS * 10);
  }, 10_000);

  it("sec819: a stale «resume» right after the pause does not start the bound while the server is behind", async () => {
    const { read, error } = await behindThenQuiet(false);
    expect(read).toBe(1 << 20);
    expect((error as ApiProblem).code).toBe("REQUEST_TIMEOUT");
  }, 10_000);
});
