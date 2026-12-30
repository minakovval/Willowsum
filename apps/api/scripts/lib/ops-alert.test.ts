import { BRAND_NAME } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { syntheticMailSender } from "../../src/platform/adapters/mail/index.ts";
import { OPS_EVENTS, opsAlertMessage, parseOpsAlert, sendOpsAlert } from "./ops-alert.ts";

// CICD-09@cloud FR 1 (a critical alert also by email), CICD-07@cloud FR 6 (a letter sent by the app through its mail
// adapter, no sums, account names or personal data), NFR-10 (no personal data in what operations see). Synthetic only.
describe("delivery alert letter", () => {
  it("CICD-09@cloud FR 1: every kind of failure has a fixed text and names the release tag", () => {
    expect(Object.keys(OPS_EVENTS).sort()).toEqual(
      [
        "deploy-failed",
        "give-up",
        "give-up-open",
        "migration-failed",
        "rollback-failed",
        "rolled-back",
        "watch-blind",
      ].sort(),
    );
    for (const event of Object.keys(OPS_EVENTS) as (keyof typeof OPS_EVENTS)[]) {
      const { subject, text } = opsAlertMessage({ event, tag: "abcdef0" });
      expect(subject).toBe(`${BRAND_NAME}: збій доставки (${event})`);
      expect(text).toContain(`Випуск abcdef0: ${OPS_EVENTS[event]}`);
    }
  });

  it("CICD-07@cloud FR 6: only a closed kind and a release tag get in; free text, repeats, other order and extras are refused", () => {
    expect(parseOpsAlert(["event=give-up", "tag=0a1b2c3"])).toEqual({ event: "give-up", tag: "0a1b2c3" });
    for (const bad of [
      [],
      ["event=give-up"],
      ["tag=abcdef0", "event=give-up"],
      ["event=other", "tag=abcdef0"],
      ["event=give-up", "tag=ABCDEF0"],
      ["event=give-up", "tag=abcdef01"],
      ["event=give-up", "tag=abcdef0 Bcc: x"],
      ["event=give-up", "tag=abcdef0", "extra"],
      ["event=toString", "tag=abcdef0"],
      ["event=__proto__", "tag=abcdef0"],
      // An inherited name that fits the kind pattern: only the own-key check refuses it.
      ["event=constructor", "tag=abcdef0"],
    ])
      expect(() => parseOpsAlert(bad)).toThrow();
  });

  it("NFR-10: the text holds no address, amount or account name", () => {
    for (const event of Object.keys(OPS_EVENTS) as (keyof typeof OPS_EVENTS)[]) {
      const { subject, text } = opsAlertMessage({ event, tag: "abcdef0" });
      expect(`${subject}\n${text}`).not.toMatch(/@|\d+[.,]\d{2}\b|https?:/);
    }
  });

  it("CICD-09@cloud FR 1: sends one letter to the owner's address through the mail port; without WS_ALERT_EMAIL nothing is sent", async () => {
    const mail = syntheticMailSender();
    await sendOpsAlert({ event: "migration-failed", tag: "abcdef0" }, mail, "owner@example.com");
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("owner@example.com");
    expect(mail.sent[0]!.text).toContain("Міграції бази даних не пройшли");
    await expect(sendOpsAlert({ event: "give-up", tag: "abcdef0" }, mail, undefined)).rejects.toThrow(
      "WS_ALERT_EMAIL",
    );
    expect(mail.sent).toHaveLength(1);
  });
});
