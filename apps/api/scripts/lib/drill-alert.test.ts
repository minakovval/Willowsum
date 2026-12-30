import { BRAND_NAME } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { syntheticMailSender } from "../../src/platform/adapters/mail/index.ts";
import { sendAlert } from "./backup-alert.ts";
import { drillAlertMessage, isDrillArgs, parseDrill } from "./drill-alert.ts";

// CICD-07@cloud FR 3 (the letters of the weekly restore drill), CICD-07@cloud FR 6 (through the mail adapter, no sums,
// names or personal data). Synthetic recipient only.
describe("restore drill alert letter", () => {
  it("CICD-07@cloud FR 3: names a leftover environment older than 6 hours with its age and the limit", () => {
    const { subject, text } = drillAlertMessage(parseDrill(["drill=400", "drill=500"]));
    expect(subject).toBe(`${BRAND_NAME}: перевірка відновлення з копії`);
    expect(text).toContain("старіше за ліміт: 400 хв (ліміт 360 хв)");
    expect(text).toContain("500 хв (ліміт 360 хв)");
  });

  it("CICD-07@cloud FR 3: says how many hours there was no successful drill, or that the age is unknown", () => {
    expect(drillAlertMessage(parseDrill(["nodrill=250"])).text).toContain("немає 250 год (ліміт 192 год)");
    expect(drillAlertMessage(parseDrill(["nodrill=?"])).text).toContain(
      "вік не вдалося визначити (ліміт 192 год)",
    );
  });

  it("CICD-07@cloud FR 3: a failed drill names its step from the fixed list", () => {
    expect(drillAlertMessage(parseDrill(["drillfail=verify"])).text).toContain(
      "кроці: перевірка цілісності й кількості записів",
    );
  });

  it("CICD-07@cloud FR 3: a pull of the drill image that failed has its own step", () => {
    expect(drillAlertMessage(parseDrill(["drillfail=image"])).text).toContain(
      "кроці: завантаження образу перевірки з реєстру",
    );
  });

  it("CICD-07@cloud FR 6: only the closed vocabulary gets in; free text, repeats, unknown steps and no arguments are refused", () => {
    for (const bad of [
      [],
      ["drill=abc"],
      ["drill=5 6"],
      ["drill=-1"],
      ["nodrill=5", "nodrill=6"],
      ["nodrill=1.5"],
      ["drillfail=bucket-name"],
      ["drillfail=verify", "drillfail=restore"],
      ["drillfail=verify\nBcc: x"],
      ["drill=5", "wal=5"],
    ])
      expect(() => parseDrill(bad), JSON.stringify(bad)).toThrow();
    expect(isDrillArgs(["drill=5", "wal=5"])).toBe(false);
    expect(isDrillArgs(["wal=5"])).toBe(false);
  });

  it("CICD-07@cloud FR 6: sends one letter to the owner's address through the mail port", async () => {
    const mail = syntheticMailSender();
    await sendAlert(drillAlertMessage(parseDrill(["nodrill=200"])), mail, "owner@example.com");
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe("owner@example.com");
  });
});
