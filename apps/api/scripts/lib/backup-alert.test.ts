import { BRAND_NAME } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { syntheticMailSender } from "../../src/platform/adapters/mail/index.ts";
import { backupAlertMessage, parseStale, sendBackupAlert } from "./backup-alert.ts";

// NFR-16@cloud FR 5 (the letter of a stale copy), CICD-07@cloud FR 6 (through the app's mail adapter, no sums, account
// names or personal data). Synthetic recipient only.
describe("backup alert letter", () => {
  it("NFR-16@cloud FR 5: names the stale kinds with their age and limit", () => {
    const { subject, text } = backupAlertMessage(parseStale(["wal=22", "files=?"]));
    expect(subject).toBe(`${BRAND_NAME}: резервна копія застаріла`);
    expect(text).toContain("Останній заархівований сегмент WAL на сервері: 22 хв (ліміт 15 хв).");
    expect(text).toContain(
      "Остання копія файлів документів і експортів: вік не вдалося визначити (ліміт 15 хв).",
    );
  });

  it("CICD-07@cloud FR 6: only the closed vocabulary gets in; free text, repeats and no arguments are refused", () => {
    for (const bad of [
      ["wal=1 2"],
      ["wal=abc"],
      ["other=5"],
      ["wal=5", "wal=6"],
      [],
      ["wal=-1"],
      ["wal=5\nBcc: x"],
    ])
      expect(() => parseStale(bad)).toThrow();
  });

  it("CICD-07@cloud FR 6: sends one letter to the owner's address through the mail port", async () => {
    const mail = syntheticMailSender();
    await sendBackupAlert(parseStale(["base=2000"]), mail, "owner@example.com");
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("owner@example.com");
    expect(mail.sent[0]!.text).toContain("Остання базова копія бази даних: 2000 хв (ліміт 1560 хв).");
  });

  it("CICD-07@cloud FR 6: without WS_ALERT_EMAIL nothing is sent and the call fails", async () => {
    const mail = syntheticMailSender();
    await expect(sendBackupAlert(parseStale(["wal=30"]), mail, undefined)).rejects.toThrow("WS_ALERT_EMAIL");
    expect(mail.sent).toHaveLength(0);
  });
});
