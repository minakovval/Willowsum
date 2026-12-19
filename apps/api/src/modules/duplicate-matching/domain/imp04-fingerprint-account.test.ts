import { createHash } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { fingerprintForAccount, sheetFingerprint, type SheetRow } from "./index.ts";

/**
 * IMP-04@main-flows FR 3 («Зіставлення рахунків … з минулого імпорту цієї таблиці діють знову»): the fingerprint of the
 * same table row for another space account — what a re-import looks the person's earlier accounts up by. Synthetic.
 */
const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const row = (accountId: string): SheetRow => ({
  accountId,
  date: "2025-11-03",
  amount: Money.of("-65.00", "UAH"),
  description: "Кава",
  category: "Кафе",
});

describe("fingerprintForAccount", () => {
  it("IMP-04@main-flows FR 3: the fingerprint for another account is the one the row would have had in that account", () => {
    const fp = sheetFingerprint(row("placeholder"), 2, sha256Hex);
    expect(fingerprintForAccount(fp, A, sha256Hex)).toBe(sheetFingerprint(row(A), 2, sha256Hex));
    expect(fingerprintForAccount(fp, B, sha256Hex)).toBe(sheetFingerprint(row(B), 2, sha256Hex));
    expect(fingerprintForAccount(fp, A, sha256Hex)).not.toBe(fingerprintForAccount(fp, B, sha256Hex));
  });

  it("IMP-04@main-flows FR 3: a value that is no fingerprint of this version gives none", () => {
    expect(fingerprintForAccount("s2:abc", A, sha256Hex)).toBeNull();
    expect(fingerprintForAccount("", A, sha256Hex)).toBeNull();
  });
});
