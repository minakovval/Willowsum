import { describe, expect, it, vi } from "vitest";
import { REQUEST_HEADERS_TIMEOUT_MS, REQUEST_TIMEOUT_MS, UPLOAD_IDLE_TIMEOUT_MS } from "../http/limits.ts";
import { buildServer } from "./server.ts";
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

describe("IMP-19@PoC FR 2: the server bounds the time to receive a request (follow-up of PR 817)", () => {
  it("IMP-19@PoC FR 2: headers and whole request have a deadline, the headers one shorter, and an upload idle bound exists", () => {
    const app = buildServer({ readiness: async () => ({ ready: true }) });
    expect(app.server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);
    expect(app.server.headersTimeout).toBe(REQUEST_HEADERS_TIMEOUT_MS);
    expect(REQUEST_HEADERS_TIMEOUT_MS).toBeLessThan(REQUEST_TIMEOUT_MS);
    // 150 MiB (+ framing) within the whole-request deadline needs at least ~256 KiB/s: a slow but real connection.
    expect((150 * 1024 * 1024) / (REQUEST_TIMEOUT_MS / 1000)).toBeLessThan(300 * 1024);
    expect(UPLOAD_IDLE_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);
    expect(UPLOAD_IDLE_TIMEOUT_MS).toBeLessThan(REQUEST_TIMEOUT_MS);
  });

  it("IMP-19@PoC FR 2: the headers and whole-request timeout is answered 408 with the problem code REQUEST_TIMEOUT and logged", () => {
    const app = buildServer({ readiness: async () => ({ ready: true }) });
    const written: string[] = [];
    const socket = {
      destroyed: false,
      writable: true,
      bytesWritten: 0,
      write: (chunk: string) => written.push(chunk),
      destroy: () => undefined,
    };
    events.length = 0;
    app.server.emit(
      "clientError",
      Object.assign(new Error("timeout"), { code: "ERR_HTTP_REQUEST_TIMEOUT" }),
      socket,
    );
    const answer = written.join("");
    expect(answer.startsWith("HTTP/1.1 408 Request Timeout\r\n")).toBe(true);
    const body = JSON.parse(answer.slice(answer.indexOf("\r\n\r\n") + 4)) as Record<string, unknown>;
    expect(body).toMatchObject({
      status: 408,
      code: "REQUEST_TIMEOUT",
      type: "urn:willowsum:problem:request-timeout",
    });
    expect(events).toContain("api.request_deadline");
    // Other parser errors are not timeouts: no code of the timeout, no event.
    written.length = 0;
    events.length = 0;
    app.server.emit("clientError", Object.assign(new Error("bad"), { code: "HPE_INVALID_METHOD" }), socket);
    expect(written.join("").startsWith("HTTP/1.1 400 Bad Request\r\n")).toBe(true);
    expect(written.join("")).not.toContain("REQUEST_TIMEOUT");
    expect(events).not.toContain("api.request_deadline");
  });
});
