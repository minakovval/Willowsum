import { connect, type AddressInfo } from "node:net";
import { PassThrough, type Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../process/server.ts";
import { installProblemHandlers } from "./api.ts";
import { UPLOAD_IDLE_TIMEOUT_MS } from "./limits.ts";
import { ApiProblem } from "./problem.ts";
import { MULTIPART_RE, OVER_LIMIT_LINGER_MS, uploadInput } from "./upload.ts";
import type * as Signals from "../telemetry/signals.ts";

const events = vi.hoisted(() => [] as string[]);
vi.mock("../telemetry/signals.ts", async (importOriginal) => {
  const real = await importOriginal<typeof Signals>();
  return {
    ...real,
    logEvent: (...args: Parameters<typeof Signals.logEvent>) => {
      events.push(args[0]);
      real.logEvent(...args);
    },
  };
});

/** Security review of PR 818 (IMP-19@PoC FR 2): the upload idle bound on the real server, its default and its end. */
const PART = '--b\r\nContent-Disposition: form-data; name="files"; filename="a.csv"\r\n\r\n';
const HEAD =
  "POST /up HTTP/1.1\r\nHost: x\r\nContent-Type: multipart/form-data; boundary=b\r\nTransfer-Encoding: chunked\r\n\r\n";
const chunk = (data: string) => `${Buffer.byteLength(data).toString(16)}\r\n${data}\r\n`;

async function serve(idleMs: number) {
  const app = buildServer({ readiness: async () => ({ ready: true }) });
  installProblemHandlers(app);
  app.addContentTypeParser(MULTIPART_RE, (_request, payload, done) => done(null, payload));
  app.post("/up", async (request) => {
    const input = uploadInput(request.body as Readable, request.headers, {
      maxFiles: 5,
      maxBytes: 1 << 20,
      idleMs,
    });
    for await (const part of input.files) for await (const _ of part.stream) void _;
    return { ok: true };
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  return { app, port: (app.server.address() as AddressInfo).port };
}

function open(port: number) {
  const socket = connect(port, "127.0.0.1");
  const seen = { out: "", closedAfterMs: -1 };
  const t0 = Date.now();
  socket.on("data", (c) => (seen.out += c.toString("latin1")));
  socket.on("error", () => undefined);
  const closed = new Promise<void>((resolve) =>
    socket.on("close", () => {
      seen.closedAfterMs = Date.now() - t0;
      resolve();
    }),
  );
  return { socket, seen, closed };
}

afterEach(() => {
  vi.useRealTimers();
  events.length = 0;
});

describe("sec818: the upload idle bound (IMP-19@PoC FR 2, security review of PR 818)", () => {
  it("sec818: on the API server a quiet upload body gets 408 and its connection ends within the linger, not at keep-alive", async () => {
    const { app, port } = await serve(300);
    try {
      const c = open(port);
      c.socket.write(HEAD + chunk(PART + "a,b\r\n"));
      await c.closed;
      expect(c.seen.out.startsWith("HTTP/1.1 408")).toBe(true);
      expect(c.seen.closedAfterMs).toBeLessThan(300 + OVER_LIMIT_LINGER_MS + 2_000);
      expect(events).toContain("api.request_body_deadline");
    } finally {
      await app.close();
    }
  }, 30_000);

  it("sec818: after an upload that finished, the idle bound never fires: no deadline event and the keep-alive connection serves the next request", async () => {
    const { app, port } = await serve(200);
    try {
      const c = open(port);
      c.socket.write(HEAD + chunk(PART + "a,b\r\n\r\n--b--\r\n") + "0\r\n\r\n");
      await vi.waitFor(() => expect(c.seen.out).toMatch(/^HTTP\/1\.1 200/), { timeout: 5_000 });
      await new Promise((r) => setTimeout(r, 200 * 4 + OVER_LIMIT_LINGER_MS));
      expect(events).not.toContain("api.request_body_deadline");
      c.socket.write("GET /health/live HTTP/1.1\r\nHost: x\r\n\r\n");
      await vi.waitFor(() => expect(c.seen.out.match(/HTTP\/1\.1 200/g)?.length).toBe(2), { timeout: 5_000 });
      c.socket.destroy();
    } finally {
      await app.close();
    }
  }, 30_000);

  it("sec818: without an explicit bound an upload uses UPLOAD_IDLE_TIMEOUT_MS (what the API routes get)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const raw = new PassThrough();
    const input = uploadInput(
      raw,
      { "content-type": "multipart/form-data; boundary=b" },
      { maxFiles: 5, maxBytes: 1 << 20 },
    );
    const first = input.files[Symbol.asyncIterator]().next();
    raw.write(PART + "a,b\r\n");
    const part = await first;
    const read = (async () => {
      for await (const _ of (part.value as { stream: AsyncIterable<Uint8Array> }).stream) void _;
    })().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(UPLOAD_IDLE_TIMEOUT_MS - 50);
    expect(events).not.toContain("api.request_body_deadline");
    await vi.advanceTimersByTimeAsync(100);
    const error = await read;
    expect(error).toBeInstanceOf(ApiProblem);
    expect((error as ApiProblem).code).toBe("REQUEST_TIMEOUT");
    raw.destroy();
  });
});
