/**
 * #2528, security review of #2865: what else could lend a row of «Credit (USD)» the account's UAH — a fee named in UAH,
 * and an account the person creates for a file with several. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import { lentCurrency } from "./apply.ts";
import type { Decided, FileReview } from "./review.ts";

const parse = (lines: string[]) =>
  isolatedStatementParser().parse(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    { today: "2026-12-22", account: { currencies: ["UAH"], multiCurrency: false } },
  );

describe("IMP-02@PoC FR 9: the side's own currency outlives the other readings", () => {
  it("IMP-02@PoC FR 9: a fee named in UAH does not make a sum under «Credit (USD)» one in UAH", async () => {
    const { events, analysis } = await parse([
      "Date,Description,Debit (UAH),Credit (USD),Fee (UAH)",
      "2026-05-01,shop,5.00,,1.00",
      "2026-05-02,pay,,7.00,1.00",
      "2026-05-03,cafe,3.00,,1.00",
    ]);
    const review = { batchFileId: "f", accountId: null, checks: {} } as unknown as FileReview;
    const credit = eventsInAccountCurrency(events.events, review, [], analysis)[1]!;
    expect(credit.fee?.amount).toBe("1.00");
    expect(credit.currency ?? lentCurrency(credit, "UAH")).toBeNull();
  });

  it("IMP-02@PoC FR 9: an account created in UAH lends nothing to a sum under «Credit (USD)»", async () => {
    const { events, analysis } = await parse([
      "Date,Description,Debit (UAH),Credit (USD)",
      "2026-05-01,shop,5.00,",
      "2026-05-02,pay,,7.00",
      "2026-05-03,cafe,3.00,",
    ]);
    const review = { batchFileId: "f", accountId: null, checks: { accounts: {} } } as unknown as FileReview;
    const created = {
      slot: "file-account:f:a0",
      fileId: "f",
      decision: { kind: "file-account", fileId: "f", account: "a0", action: "create", currency: "UAH" },
      decidedBy: "u",
      decidedAt: new Date(0),
    } as unknown as Decided;
    const rows = events.events.map((e) => ({ ...e, account: "a0" }));
    const read = eventsInAccountCurrency(rows, review, [created], analysis);
    expect(read.map((e) => e.currency ?? lentCurrency(e, "UAH"))).toEqual(["UAH", null, "UAH"]);
  });
});
