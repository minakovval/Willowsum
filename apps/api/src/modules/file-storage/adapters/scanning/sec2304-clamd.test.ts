import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { clamdScanner } from "./clamd.ts";

/**
 * IMP-19@import FR 6 (PR 2304 security): the INSTREAM framing clamd really parses, parallel checks on their own
 * connections, and no connection left open after any outcome. Synthetic bytes only.
 */
const CHUNK = 64 * 1024;
let server: Server | undefined;
const live = new Set<Socket>();
afterEach(async () => {
  for (const s of live) s.destroy();
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = undefined;
});

/** Parses the frames strictly; `answer` decides by the received content. */
async function daemon(
  answer: (body: Buffer, frames: number[], socket: Socket) => string | null,
): Promise<string> {
  server = createServer((socket) => {
    live.add(socket);
    socket.on("close", () => live.delete(socket));
    socket.on("error", () => undefined);
    const parts: Buffer[] = [];
    let answered = false;
    socket.on("data", (d) => {
      parts.push(d);
      const all = Buffer.concat(parts);
      if (answered || all.length < 14) return;
      const frames: number[] = [];
      const body: Buffer[] = [];
      for (let at = 10; at + 4 <= all.length;) {
        const n = all.readUInt32BE(at);
        frames.push(n);
        at += 4;
        if (n === 0) {
          answered = true;
          const text =
            all.length === at ? answer(Buffer.concat(body), frames, socket) : "trailing bytes ERROR";
          if (text !== null) socket.write(`${text}\0`); // clamd's side stays open: closing is the client's job
          return;
        }
        if (at + n > all.length) return;
        body.push(all.subarray(at, at + n));
        at += n;
      }
    });
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `127.0.0.1:${(server.address() as { port: number }).port}`;
}

const drained = async () => {
  for (let i = 0; i < 100 && live.size > 0; i++) await new Promise((r) => setTimeout(r, 10));
  return live.size;
};

describe("PR 2304 security: clamd INSTREAM", () => {
  it.each([0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK])(
    "IMP-19@import FR 6: %i bytes arrive in frames of at most 64 KiB, ended by one zero frame",
    async (size) => {
      let seen: number[] = [];
      let got = -1;
      const address = await daemon((body, frames) => ((seen = frames), (got = body.length), "stream: OK"));
      expect(await clamdScanner({ address, timeoutMs: 3000 }).scan(Buffer.alloc(size, 1))).toBe("clean");
      expect(got).toBe(size);
      expect(seen.at(-1)).toBe(0);
      expect(seen.slice(0, -1).every((n) => n > 0 && n <= CHUNK)).toBe(true);
      expect(await drained()).toBe(0);
    },
  );

  it("IMP-19@import FR 6: parallel checks never mix their answers", async () => {
    const address = await daemon((body) => (body[0] === 1 ? "stream: Synthetic FOUND" : "stream: OK"));
    const scanner = clamdScanner({ address, timeoutMs: 5000 });
    const verdicts = await Promise.all(
      Array.from({ length: 12 }, (_, i) => scanner.scan(Buffer.alloc(100_000 + i, i % 2))),
    );
    expect(verdicts).toEqual(Array.from({ length: 12 }, (_, i) => (i % 2 ? "infected" : "clean")));
    expect(await drained()).toBe(0);
  });

  it.each([
    ["an error answer", "INSTREAM size limit exceeded. ERROR"],
    ["an empty answer", ""],
    ["«OK» of another command", "OK"],
    ["no answer", null],
  ])("IMP-19@import FR 6: %s fails and closes the connection", async (_n, text) => {
    const address = await daemon(() => text);
    await expect(clamdScanner({ address, timeoutMs: 200 }).scan(Buffer.from("a"))).rejects.toThrow(
      /^clamd: /,
    );
    expect(await drained()).toBe(0);
  });
});
