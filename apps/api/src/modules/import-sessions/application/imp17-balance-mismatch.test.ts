import { describe, expect, it } from "vitest";
import type { StatementChecks, StatementEvent } from "../../file-parsers/index.ts";
import { accountBalanceOf, withAccountBalances } from "./account-balances.ts";
import { readiness, type FileReview } from "./review.ts";

/**
 * IMP-17@import FR 4, FR 5: the question of the «Перевірка» step carries the difference and the first row of the break;
 * a file with several accounts keeps a warning (owner decision 2026-12-18), with the same 1 minor unit. Synthetic rows.
 */
const FILE = "00000000-0000-4000-8000-000000000001";

const row = (n: number, amount: string, balance: string | null, currency: string): StatementEvent =>
  ({
    row: n,
    date: `2026-03-0${n}`,
    legs: [{ amount, currency }],
    fee: null,
    balance,
    account: "a0",
  }) as unknown as StatementEvent;

describe("IMP-17@import FR 5: the question shows the difference and the first broken row", () => {
  it("IMP-17@import FR 5: the refusal's flag keeps `difference` and `row`", () => {
    const flag = {
      code: "checksum-mismatch",
      severity: "review",
      check: "balance-chain",
      difference: "0.02",
      row: 3,
    } as const;
    const review = {
      batchFileId: FILE,
      accountId: "00000000-0000-4000-8000-0000000000a1",
      accountCurrency: "EUR",
      checks: {
        currency: "EUR",
        controls: [],
        flags: [flag],
        clarifications: [],
        signs: { rows: [], unconfirmed: [] },
        account: { status: "match", reasons: [] },
      } as unknown as StatementChecks,
    } as unknown as FileReview;
    expect(readiness([review], []).refusals).toEqual([
      { code: "flags", files: [{ fileId: FILE, flags: [{ ...flag, choices: ["update", "keep"] }] }] },
    ]);
  });
});

describe("IMP-17@import FR 4: each account of a file with several", () => {
  const cases = [
    { currency: "JPY", open: "100", next: ["70", "71", "72"], difference: "2" },
    { currency: "EUR", open: "1.00", next: ["0.70", "0.71", "0.72"], difference: "0.02" },
    { currency: "KWD", open: "0.100", next: ["0.070", "0.071", "0.072"], difference: "0.002" },
  ] as const;
  const amount = { JPY: "-30", EUR: "-0.30", KWD: "-0.030" } as const;
  for (const { currency, open, next, difference } of cases)
    next.forEach((balance, off) => {
      it(`IMP-17@import FR 4: ${currency}, ${off} units off — ${off === 2 ? "a warning" : "none"}`, () => {
        const rows = [row(1, open, open, currency), row(2, amount[currency], balance, currency)];
        expect(accountBalanceOf("a0", rows)).toEqual(
          off === 2
            ? { key: "a0", status: "mismatch", difference, row: 2, breaks: 1 }
            : { key: "a0", status: "verified", difference: null, row: null, breaks: 0 },
        );
      });
    });

  it("IMP-17@import FR 4: a break across a row without a balance is a warning; without one the account stays unchecked", () => {
    const rows = (last: string) => [
      row(1, "100.00", "100.00", "UAH"),
      row(2, "-10.00", null, "UAH"),
      row(3, "-20.00", last, "UAH"),
    ];
    expect(accountBalanceOf("a0", rows("70.00")).status).toBe("not-checked");
    expect(accountBalanceOf("a0", rows("65.00"))).toEqual({
      key: "a0",
      status: "mismatch",
      difference: "-5.00",
      row: 3,
      breaks: 1,
    });
  });
});

describe("IMP-17@import FR 4: a file with several accounts stays a warning (owner decision 2026-12-18)", () => {
  it("IMP-17@import FR 4: the file-level question is set aside and a 2-kopiyka break of one account is reported on it", () => {
    const events = [
      row(1, "1.00", "1.00", "UAH"),
      row(2, "-0.30", "0.72", "UAH"),
      { ...row(3, "5.00", "5.00", "UAH"), account: "a1" },
      { ...row(4, "-1.00", "4.01", "UAH"), account: "a1" },
    ];
    const account = (key: string) => ({ key, name: key, source: "column", currency: "UAH" });
    const checks = withAccountBalances(
      {
        controls: [{ kind: "balance-chain", status: "mismatch" }],
        flags: [{ code: "checksum-mismatch", severity: "review", check: "balance-chain" }],
        accounts: { source: "column", accounts: [account("a0"), account("a1")] },
      } as unknown as StatementChecks,
      events,
    );
    expect(checks.flags).toEqual([]);
    expect(checks.accountBalances?.map((b) => [b.key, b.status, b.difference])).toEqual([
      ["a0", "mismatch", "0.02"],
      ["a1", "verified", null],
    ]);
  });
});
