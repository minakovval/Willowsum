// ENG-07@engine FR 12: the balance of an account before a day, for a file's start. Doubtful means none. Invented data.
import { describe, expect, it, vi } from "vitest";

import { balanceBeforeDay } from "./start-balance.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const ACCOUNT = "00000000-0000-4000-8000-000000000005";
const tx = {
  subaccounts: async () => [{ id: "sub", currency: "EUR", ledgerAccountId: "ledger" }],
};

async function ask(opened: string | null, earliest: string | null, currency = "EUR", day = "2026-05-01") {
  const balanceAt = vi.fn(async () => ({ toDecimalString: () => "1000.00" }));
  const ledger = {
    liveEntries: vi.fn(async () => (opened === null ? [] : [{ operationDate: opened }])),
    earliestOperationDate: vi.fn(async () => earliest),
    balanceAt,
  };
  const found = await balanceBeforeDay({ ledger } as never, tx as never, HOUSEHOLD, ACCOUNT, currency, day);
  return { found, balanceAt };
}

describe("ENG-07@engine FR 12: the app's balance before the first operation of a file", () => {
  it("ENG-07@engine FR 12: the journal's balance at the end of the day before", async () => {
    const { found, balanceAt } = await ask("2026-04-01", "2026-04-15");
    expect(found).toBe("1000.00");
    expect(balanceAt).toHaveBeenCalledWith(HOUSEHOLD, "ledger", "2026-04-30");
    expect((await ask("2026-04-30", null)).found).toBe("1000.00");
  });

  it.each([
    ["no opening balance: the journal holds movements only", null, "2026-04-15"],
    ["an opening balance on the first operation's day", "2026-05-01", null],
    ["an opening balance after it", "2026-06-01", null],
    ["an operation before the opening balance", "2026-04-10", "2026-04-09"],
    ["an operation on the opening's day, which may be in it already", "2026-04-10", "2026-04-10"],
  ])("ENG-07@engine FR 12: none with %s", async (_name, opened, earliest) => {
    const { found, balanceAt } = await ask(opened, earliest);
    expect(found).toBeNull();
    expect(balanceAt).not.toHaveBeenCalled();
  });

  it("ENG-07@engine FR 12: none in a currency the account does not hold", async () => {
    expect((await ask("2026-04-01", null, "USD")).found).toBeNull();
  });
});
