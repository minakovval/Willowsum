import { describe, expect, it } from "vitest";
import { REQUEST_HEADERS_TIMEOUT_MS, REQUEST_TIMEOUT_MS, UPLOAD_IDLE_TIMEOUT_MS } from "../http/limits.ts";
import { buildServer } from "./server.ts";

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
});
