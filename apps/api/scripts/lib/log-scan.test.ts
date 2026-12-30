import { BRAND_NAME } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { syntheticMailSender } from "../../src/platform/adapters/mail/index.ts";
import { logAlertMessage, parseLogFindings, sendLogAlert } from "./log-alert.ts";
import { scanLogLines } from "./log-scan.ts";

// CICD-07@cloud FR 7 (the weekly scan of the server's JSON log lines with the detectors of the exporter filter; a finding
// names the field and the detector, never the value), ARC-09@cloud FR 4 (the alert is a letter through the mail adapter).
// Every value below is synthetic.
const line = (o: Record<string, unknown>) => JSON.stringify(o);
const clean = line({
  time: "2026-12-20T03:00:00.123Z",
  severity: "INFO",
  event: "api.request",
  trace_id: "0af7651916cd43dd8448eb211c80319c",
  span_id: "b7ad6b7169203331",
  attributes: {
    "http.route": "/v1/accounts/:accountId",
    "http.response.status_code": 200,
    "ws.provider.attempts": 2,
  },
  resource: { "service.name": "willowsum-api", "service.version": "1.2.3", "ws.role": "api" },
});

describe("log scan for personal data", () => {
  it("CICD-07@cloud FR 7: clean lines of the exporter's own shape give no finding", () => {
    expect(scanLogLines([clean, clean])).toEqual([]);
  });

  it("CICD-07@cloud FR 7: a value that trips a detector gives the field path and the detector, once per pair", () => {
    const bad = line({ event: "x.y", attributes: { "ws.module": "owner@example.com", note: "a@b.example" } });
    expect(scanLogLines([bad, bad])).toEqual([
      { field: "attributes.ws.module", detector: "email" },
      { field: "attributes.note", detector: "email" },
    ]);
  });

  it("CICD-07@cloud FR 7: the detectors of the filter are the ones used (IBAN, card, amount, currency, token, credential)", () => {
    const found = (value: string) => scanLogLines([line({ f: value })]).map((x) => x.detector);
    expect(found("DE89370400440532013000")).toContain("iban");
    expect(found("4111 1111 1111 1111")).toContain("card-number");
    expect(found("12,50")).toContain("decimal");
    expect(found("100 UAH")).toContain("currency");
    expect(found("eyJhbGciOiJIUzI1NiJ9")).toContain("jwt");
    expect(found("password=hunter2")).toContain("credential");
    expect(found("abcd1234efgh5678ijkl9012")).toContain("opaque-token");
    expect(found("/v1/me?x=1")).toContain("query-string");
  });

  it("CICD-07@cloud FR 7: nested objects and arrays are walked; a number counts as a value", () => {
    const l = line({ a: { b: [{ c: "x@y.example" }, 1234567] } });
    expect(scanLogLines([l])).toEqual([
      { field: "a.b[].c", detector: "email" },
      { field: "a.b[]", detector: "digit-run" },
    ]);
  });

  it("CICD-07@cloud FR 7: the time and the trace and span ids of the exporter's lines are not judged; a closed version is clean", () => {
    expect(scanLogLines([clean])).toEqual([]);
    expect(scanLogLines([line({ time: "owner@example.com" })])).toEqual([
      { field: "time", detector: "email" },
    ]);
  });

  it("ARC-09@cloud FR 4: the report never holds the value, and a key that looks like data is replaced", () => {
    const value = "owner@example.com";
    const l = line({ [value]: value, [`k${"1".repeat(8)}`]: "ok", attributes: { x: `${value} UAH 12.50` } });
    const out = JSON.stringify(scanLogLines([l]));
    expect(out).not.toContain("owner");
    expect(out).not.toContain("12.50");
    expect(out).toContain("_key_");
  });

  it("CICD-07@cloud FR 7: lines that are not JSON, not an object or too long are skipped, not reported", () => {
    expect(scanLogLines(["plain text a@b.example", "[1]", "null", "{broken", "x".repeat(300_000)])).toEqual(
      [],
    );
  });

  it("CICD-07@cloud FR 7: the number of reported findings is capped", () => {
    const o = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, "a@b.example"]));
    expect(scanLogLines([line(o)])).toHaveLength(20);
  });
});

describe("log scan letter", () => {
  const findings = ["logpii=attributes.ws.module:email", "logpii=a.b[]:digit-run"];

  it("ARC-09@cloud FR 4: the letter names the field and the detector in words", () => {
    const { subject, text } = logAlertMessage(parseLogFindings(findings));
    expect(subject).toBe(`${BRAND_NAME}: у логах сервера знайдено персональні дані`);
    expect(text).toContain("поле attributes.ws.module — детектор email");
    expect(text).toContain("поле a.b[] — детектор digit-run");
    expect(text).not.toMatch(/@/);
  });

  it("ARC-09@cloud FR 4: only the closed vocabulary gets in; a value, a free detector, repeats and no arguments are refused", () => {
    for (const bad of [
      [],
      ["logpii=f:nope"],
      ["logpii=f:email", "logpii=f:email"],
      ["logpii=owner@example.com:email"],
      ["logpii=f g:email"],
      ["logpii=f:email\nBcc: x"],
      ["wal=5"],
    ])
      expect(() => parseLogFindings(bad)).toThrow();
  });

  it("CICD-07@cloud FR 7: sends one letter to the owner through the mail port; without the address nothing is sent", async () => {
    const mail = syntheticMailSender();
    await sendLogAlert(parseLogFindings(findings), mail, "owner@example.com");
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("owner@example.com");
    await expect(sendLogAlert(parseLogFindings(findings), mail, undefined)).rejects.toThrow("WS_ALERT_EMAIL");
    expect(mail.sent).toHaveLength(1);
  });
});
