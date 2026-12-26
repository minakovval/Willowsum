import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { importedRowInput, type ApplyRow } from "./apply.ts";

/** IMP-01@engine FR 3: only a row «в обробці» is written outside the balance, and only with the switch on. */
const row = (over: Partial<ApplyRow> = {}): ApplyRow =>
  ({
    row: 2,
    amount: Money.of("-20.00", "EUR"),
    date: "2026-04-15",
    description: "HOLD SHOP",
    counterparty: null,
    balanceAfter: null,
    ...over,
  }) as ApplyRow;

describe("IMP-01@engine FR 3: which rows are written «Очікує»", () => {
  it("IMP-01@engine, AC 3: «в обробці» with the switch on, and nothing else", () => {
    const processing = row({ bankStatus: "processing" });
    expect(importedRowInput("f", "a", processing, true).status).toBe("pending");
    expect(importedRowInput("f", "a", processing, false).status).toBeUndefined();
    expect(importedRowInput("f", "a", processing).status).toBeUndefined();
    expect(importedRowInput("f", "a", row(), true).status).toBeUndefined();
  });
});
