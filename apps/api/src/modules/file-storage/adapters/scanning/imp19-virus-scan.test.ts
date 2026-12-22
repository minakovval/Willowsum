import { createServer, type Server, type Socket } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  FileScanUnavailableError,
  reportingScanner,
  type ScanFailureReason,
  scanFile,
  storeFile,
  type FilesDeps,
  type VirusScanner,
} from "../../application/index.ts";
import { uploadBudget } from "../../application/upload-budget.ts";
import { linkKey } from "../../application/signed-link.ts";
import { FileRejectedError } from "../../domain/index.ts";
import { clamdScanner } from "./clamd.ts";
import { eicarTestString, missingVirusScanner, testVirusScanner } from "./test-scanner.ts";

const open: Server[] = [];
const sockets: Socket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(open.splice(0).map((server) => new Promise((done) => server.close(done))));
});

/** A stand-in for clamd: hands the received INSTREAM bytes to `answer` once the zero chunk has arrived. */
async function fakeClamd(
  answer: (socket: Socket, body: Buffer, command: string) => void,
  listen: number | string = 0,
): Promise<string> {
  const server = createServer((socket) => {
    sockets.push(socket);
    let received = Buffer.alloc(0);
    socket.on("error", () => undefined);
    socket.on("data", (data) => {
      received = Buffer.concat([received, data]);
      const start = received.indexOf(0) + 1;
      if (start === 0) return;
      const chunks: Buffer[] = [];
      for (let at = start; at + 4 <= received.length;) {
        const length = received.readUInt32BE(at);
        if (length === 0)
          return answer(socket, Buffer.concat(chunks), received.subarray(0, start).toString("latin1"));
        if (at + 4 + length > received.length) return;
        chunks.push(received.subarray(at + 4, at + 4 + length));
        at += 4 + length;
      }
    });
  });
  open.push(server);
  await new Promise<void>((done) =>
    typeof listen === "string" ? server.listen(listen, done) : server.listen(listen, "127.0.0.1", done),
  );
  const address = server.address();
  return typeof address === "string" ? address : `127.0.0.1:${address!.port}`;
}

const reply = (text: string) => (socket: Socket) => void socket.end(`${text}\0`);

describe("IMP-19@import: the virus check of uploads", () => {
  it("BUD-13@import FR 4: clamd gets the whole file over INSTREAM and «OK» means clean", async () => {
    const bytes = Buffer.alloc(200_000, 7);
    let seen: { body: Buffer; command: string } | undefined;
    const address = await fakeClamd((socket, body, command) => {
      seen = { body, command };
      socket.end("stream: OK\0");
    });
    expect(await clamdScanner({ address }).scan(bytes)).toBe("clean");
    expect(seen!.command).toBe("zINSTREAM\0");
    expect(seen!.body.equals(bytes)).toBe(true);
  });

  it("IMP-19@import FR 6: «FOUND» means infected", async () => {
    const address = await fakeClamd(reply("stream: Eicar-Test-Signature FOUND"));
    expect(await clamdScanner({ address }).scan(Buffer.from("x"))).toBe("infected");
  });

  it("IMP-19@import FR 6: clamd answers over a Unix socket too", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ws-clamd-"));
    try {
      const address = await fakeClamd(reply("stream: OK"), path.join(dir, "c.sock"));
      expect(await clamdScanner({ address }).scan(Buffer.from("x"))).toBe("clean");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["an error answer", reply("INSTREAM size limit exceeded. ERROR")],
    ["an odd answer", reply("stream: OK but not really")],
    ["an answer cut before its end", (s: Socket) => void s.end("stream: OK")],
    ["a closed connection", (s: Socket) => void s.destroy()],
    ["no answer in time", () => undefined],
    ["an endless answer", (s: Socket) => void s.write("x".repeat(10_000))],
  ])(
    "IMP-19@import FR 6 (NFR-01@accounts FR 19): %s fails the check, never «clean»",
    async (_name, answer) => {
      const address = await fakeClamd(answer);
      await expect(clamdScanner({ address, timeoutMs: 300 }).scan(Buffer.from("x"))).rejects.toThrow(
        /^clamd: /,
      );
    },
  );

  it("IMP-19@import FR 6: no daemon at the address fails the check", async () => {
    const address = await fakeClamd(reply("stream: OK"));
    await new Promise((done) => open.pop()!.close(done));
    await expect(clamdScanner({ address }).scan(Buffer.from("x"))).rejects.toThrow(/^clamd: /);
  });

  it("IMP-19@import FR 6: a file over the scan limit is not sent and not called clean", async () => {
    const address = await fakeClamd(reply("stream: OK"));
    await expect(clamdScanner({ address, maxBytes: 3 }).scan(Buffer.from("four"))).rejects.toThrow(/limit/);
  });

  it("IMP-19@import FR 6: the test checker finds the EICAR string; without a checker every check fails", async () => {
    const test = testVirusScanner();
    expect(await test.scan(Buffer.from(`a;b\n${eicarTestString()}\n`))).toBe("infected");
    expect(await test.scan(Buffer.from("a;b\n"))).toBe("clean");
    await expect(scanFile(missingVirusScanner(), Buffer.from("a"))).rejects.toBeInstanceOf(
      FileScanUnavailableError,
    );
    const odd = { scan: async () => "maybe" } as unknown as VirusScanner;
    await expect(scanFile(odd, Buffer.from("a"))).rejects.toBeInstanceOf(FileScanUnavailableError);
  });
});

describe("IMP-19@import FR 6: a file that did not pass is not stored at all", () => {
  async function stored(scanner: VirusScanner) {
    const touched: string[] = [];
    const note = (what: string) => async () => void touched.push(what);
    const deps: FilesDeps = {
      store: { inSpace: async () => void touched.push("database") as never },
      objects: { put: note("put"), get: async () => null, delete: note("delete") },
      crypto: {
        sealBytes: async () => (touched.push("seal"), Buffer.alloc(1)),
        openBytes: async () => Buffer.alloc(1),
      },
      inspector: {
        inspect: async () => ({ format: "csv", contentType: "text/csv" }),
        expand: async () => null,
      },
      scanner,
      audit: { stored: note("audit"), removed: note("audit") },
      linkKey: linkKey(Buffer.alloc(32, 7)),
      newId: () => "0b7f7f1e-2222-4000-8000-000000000001",
      now: () => new Date(0),
    };
    const error = await storeFile(deps, {
      householdId: "0b7f7f1e-1111-4000-8000-000000000001",
      actorId: "u",
      kind: "statement",
      fileName: "a.csv",
      budget: uploadBudget(),
      body: Readable.from([Buffer.from(`a;b\n${eicarTestString()}\n`)]),
    }).catch((e: unknown) => e);
    return { error, touched };
  }

  it("BUD-13@import FR 4: an infected file is rejected INFECTED with nothing written", async () => {
    const { error, touched } = await stored(testVirusScanner());
    expect(error).toBeInstanceOf(FileRejectedError);
    expect((error as FileRejectedError).rejection).toMatchObject({
      code: "INFECTED",
      status: 422,
      message: { uk: "Файл не пройшов перевірку безпеки" },
    });
    expect(touched).toEqual([]);
  });

  it("IMP-19@import FR 6 (NFR-01@accounts FR 19): with no checker the file is refused with nothing written", async () => {
    const { error, touched } = await stored(missingVirusScanner());
    expect(error).toBeInstanceOf(FileScanUnavailableError);
    expect(touched).toEqual([]);
  });
});

describe("IMP-19@import FR 6: the reason code of a failed check", () => {
  const reasonOf = async (scanner: VirusScanner) => {
    const seen: ScanFailureReason[] = [];
    const reported = reportingScanner(scanner, (reason) => seen.push(reason));
    await expect(scanFile(reported, Buffer.from("x"))).rejects.toBeInstanceOf(FileScanUnavailableError);
    return seen;
  };

  it("IMP-19@import FR 6: tells apart no checker, no connection, a timeout, a closed connection, an odd answer and a file over the limit", async () => {
    const silent = await fakeClamd(() => undefined);
    const closed = await fakeClamd((socket) => socket.end());
    const odd = await fakeClamd((socket) => socket.end("stream: ERROR\0"));
    expect(await reasonOf(missingVirusScanner())).toEqual(["NoChecker"]);
    expect(await reasonOf(clamdScanner({ address: "127.0.0.1:1" }))).toEqual(["Connect"]);
    expect(await reasonOf(clamdScanner({ address: silent, timeoutMs: 200 }))).toEqual(["Timeout"]);
    expect(await reasonOf(clamdScanner({ address: closed }))).toEqual(["Closed"]);
    expect(await reasonOf(clamdScanner({ address: odd }))).toEqual(["Answer"]);
    expect(await reasonOf(clamdScanner({ address: silent, maxBytes: 0 }))).toEqual(["TooLarge"]);
  });
});
