import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { withPendingPosted } from "./apply.ts";

/** IMP-08@main-flows FR 8: when an account the batch makes gets no figure for today. Synthetic data only. */
type Prepared = Parameters<typeof withPendingPosted>[1][number];

const fileOf = (id: string, end: string, pending: readonly string[], flags: readonly string[] = []) =>
  ({
    file: {
      review: {
        batchFileId: id,
        accountId: "account",
        checks: {
          engine: { open: [], review: null },
          controls: [],
          flags: flags.map((code) => ({ code, severity: "review" })),
          bounds: { end, ...(pending.length > 0 && { pendingRows: "outside" }) },
        },
      },
    },
    rows: pending.map((amount, at) => ({
      row: at + 2,
      date: end,
      amount: Money.of(amount, "EUR"),
      bankStatus: "processing",
    })),
  }) as unknown as Prepared;
const printed = (id: string, end: string) => ({
  batchFileId: id,
  accountId: "account",
  end,
  closing: "880.00",
  currency: "EUR",
  choice: null,
});

describe("IMP-08@main-flows FR 8: no figure for today which «в обробці» rows may be missing from", () => {
  it("IMP-08@main-flows FR 8: an older file of the account has such a row too — none from the newer one", () => {
    const older = fileOf("older", "2026-03-31", ["-7.00"]);
    const newer = fileOf("newer", "2026-04-16", ["-50.00"]);
    const { today } = withPendingPosted([printed("newer", "2026-04-16")], [older, newer]);
    expect(today.get("newer")).toBeNull();
  });

  it("IMP-08@main-flows FR 8: the file's balances do not agree — none", () => {
    const file = fileOf("only", "2026-04-16", ["-50.00"], ["checksum-mismatch"]);
    const { today, statements } = withPendingPosted([printed("only", "2026-04-16")], [file]);
    expect(today.get("only")).toBeNull();
    expect(statements[0]!.closing).toBe("880.00");
  });
});
