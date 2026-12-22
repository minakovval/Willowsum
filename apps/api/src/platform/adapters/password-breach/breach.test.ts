import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { exportedText, testTelemetryForFile } from "../../telemetry/testing.ts";
import { outgoingFieldViolations } from "../outgoing.ts";
import { recordingFetch } from "../testing.ts";
import {
  breachedPasswords,
  httpBreachedPasswords,
  PASSWORD_BREACH_PORT,
  SYNTHETIC_BREACHED,
} from "./index.ts";

/** ARC-05 port «breached-passwords» (NFR-01@accounts FR 6, ACC-01@accounts FR 20). No test reaches the network. */
const PASSWORD = "synthetic horse staple battery";
const HASH = createHash("sha1").update(PASSWORD).digest("hex").toUpperCase();
const PREFIX = HASH.slice(0, 5);
const SUFFIX = HASH.slice(5);
const OTHER = "0".repeat(35);

const answering = (body: string, status = 200) => {
  const recorder = recordingFetch(() => new Response(body, { status }));
  const check = httpBreachedPasswords({ baseUrl: "https://breach.test", fetch: recorder.fetch });
  return { recorder, check };
};

const telemetry = testTelemetryForFile();

describe("ARC-05 port «breached-passwords»", () => {
  it("NFR-01@accounts FR 6: only the five-character prefix of the SHA-1 leaves, with padding asked for", async () => {
    const { recorder, check } = answering(`${OTHER}:4\r\n${SUFFIX}:17\r\n`);
    expect(await check.check(PASSWORD)).toBe("breached");
    const request = recorder.requests[0]!;
    expect(request.method).toBe("GET");
    expect(request.url).toBe(`https://breach.test/range/${PREFIX}`);
    expect(request.headers.get("add-padding")).toBe("true");
    expect(request.body).toBeNull();
    const sent = JSON.stringify([request.url, [...request.headers]]);
    expect(sent).not.toContain(SUFFIX);
    expect(sent).not.toContain("horse");
    expect(await outgoingFieldViolations(PASSWORD_BREACH_PORT.operations.range, recorder.requests)).toEqual(
      [],
    );
  });

  it("a tail that is absent, or listed only as padding (count 0), is clean; hex case does not matter", async () => {
    expect(await answering(`${OTHER}:4`).check.check(PASSWORD)).toBe("clean");
    expect(await answering(`${SUFFIX}:0\n${OTHER}:4`).check.check(PASSWORD)).toBe("clean");
    expect(await answering(`${SUFFIX.toLowerCase()}:2`).check.check(PASSWORD)).toBe("breached");
  });

  it("an outage, a refusal or an unreadable answer is «unavailable», never «clean»", async () => {
    for (const [body, status] of [
      ["", 500],
      ["", 429],
      ["", 403],
      ["", 200],
      ["<html>captive portal</html>", 200],
      [`${OTHER}:4\ntruncated`, 200],
    ] as const)
      expect(await answering(body, status).check.check(PASSWORD), `${status} ${body}`).toBe("unavailable");
    const refused = httpBreachedPasswords({
      baseUrl: "https://breach.test",
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    });
    expect(await refused.check(PASSWORD)).toBe("unavailable");
  });

  it("a slow provider is given up on at the time limit, after at most two attempts", async () => {
    const recorder = recordingFetch(() => new Promise<Response>(() => undefined));
    const check = httpBreachedPasswords({
      baseUrl: "https://breach.test",
      fetch: recorder.fetch,
      policy: { timeoutMs: 20 },
    });
    expect(await check.check(PASSWORD)).toBe("unavailable");
    expect(recorder.requests).toHaveLength(2);
  });

  it("NFR-01@accounts FR 6: a failure is logged and traced without the password, the hash or the prefix", async () => {
    await answering("", 503).check.check(PASSWORD);
    await answering(`${SUFFIX}:broken`).check.check(PASSWORD);
    const text = await exportedText(telemetry);
    expect(text).toContain("breached-passwords");
    for (const secret of [PASSWORD, HASH, PREFIX, SUFFIX, "breach.test"]) expect(text).not.toContain(secret);
  });

  it("an error that is not the provider's is not hidden", async () => {
    const { check } = answering(`${OTHER}:4`);
    await expect(check.check(undefined as unknown as string)).rejects.toThrow(TypeError);
  });

  it("FR 2: test mode is synthetic: its fixed password is breached, no live options are read", async () => {
    const check = breachedPasswords("test", () => {
      throw new Error("live options are not read in test mode");
    });
    expect(await check.check(SYNTHETIC_BREACHED)).toBe("breached");
    expect(await check.check(PASSWORD)).toBe("clean");
  });
});
