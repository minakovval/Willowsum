import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { originalAccount, withoutBalanceChecks, type ParseBatchesTx, type ParsePorts } from "./parse.ts";

/** IMP-14@PoC v2 FR 5: the balance of a corrected error file is not reconciled. */
const control = (kind: string, status: string) => ({
  kind,
  status,
  declared: "1.00",
  computed: "2.00",
  difference: "1.00",
});
const checks = {
  controls: [
    control("opening-balance", "mismatch"),
    control("balance-chain", "mismatch"),
    control("debit-total", "mismatch"),
  ],
  flags: [
    { code: "checksum-mismatch", severity: "review", check: "balance-chain", difference: "1.00" },
    { code: "checksum-mismatch", severity: "review", check: "debit-total", difference: "1.00" },
    { code: "formula-cells", severity: "review", count: 1 },
  ],
} as unknown as StatementChecks;

describe("IMP-14@PoC v2 FR 5: no balance reconciliation for a corrected file", () => {
  it("IMP-14@PoC v2 FR 5: balance checks become «not-checked» without figures, their mismatch flag goes, the other checks and flags stay", () => {
    const out = withoutBalanceChecks(checks);
    expect(out.controls).toEqual([
      { kind: "opening-balance", status: "not-checked", declared: null, computed: null, difference: null },
      { kind: "balance-chain", status: "not-checked", declared: null, computed: null, difference: null },
      control("debit-total", "mismatch"),
    ]);
    expect(out.flags.map((f) => [f.code, f.check])).toEqual([
      ["checksum-mismatch", "debit-total"],
      ["formula-cells", undefined],
      ["balance-not-checked", undefined],
    ]);
    // Already marked by the engine: the mark is not doubled.
    const marked = {
      ...checks,
      flags: [...checks.flags, { code: "balance-not-checked", severity: "review" }],
    };
    expect(
      withoutBalanceChecks(marked as unknown as StatementChecks).flags.filter(
        (f) => f.code === "balance-not-checked",
      ),
    ).toHaveLength(1);
  });
});

describe("IMP-14@PoC v2 FR 4: the account offered for a corrected file", () => {
  const A = "00000000-0000-4000-8000-0000000000a1";
  const B = "00000000-0000-4000-8000-0000000000a2";
  const tx = (...accounts: (string | null)[]) =>
    ({ parses: async () => accounts.map((accountId) => ({ accountId })) }) as unknown as ParseBatchesTx;
  const ports = (active: string[]) =>
    ({ account: async (_h: string, id: string) => (active.includes(id) ? { id } : null) }) as unknown as Pick<
      ParsePorts,
      "account"
    >;

  it("IMP-14@PoC v2 FR 4: the one account of the corrected batch's files, when it is still active, is offered", async () => {
    expect(await originalAccount(tx(A, A), ports([A]), "h", "b")).toBe(A);
  });

  it("IMP-14@PoC v2 FR 4: files of different accounts, a file with none, a closed account or no file offer nothing", async () => {
    expect(await originalAccount(tx(A, B), ports([A, B]), "h", "b")).toBeNull();
    expect(await originalAccount(tx(A, null), ports([A]), "h", "b")).toBeNull();
    expect(await originalAccount(tx(A), ports([]), "h", "b")).toBeNull();
    expect(await originalAccount(tx(), ports([A]), "h", "b")).toBeNull();
  });
});
