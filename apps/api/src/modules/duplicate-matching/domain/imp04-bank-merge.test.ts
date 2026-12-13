import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { pairSides, planBatch, type IncomingRow, type MergeKind, type MergeSide } from "./index.ts";

/**
 * IMP-04@main-flows FR 5–7, AC10, AC13; FIN-03@main-flows FR 3, FR 5: the merge of a bank statement
 * with the user's table or a manual record. Synthetic.
 */
const ACC = "acc-eur";
const EUR = (a: string) => Money.of(a, "EUR");
let n = 0;
const side = (kind: MergeKind, amount: Money, date: string, extra: Partial<MergeSide> = {}): MergeSide => ({
  id: `${kind}-${String(++n).padStart(4, "0")}`,
  accountId: ACC,
  amount,
  date,
  sources: [kind],
  incoming: true,
  ...extra,
});
const existing = (kind: MergeKind, amount: Money, date: string, extra: Partial<MergeSide> = {}) =>
  side(kind, amount, date, { incoming: false, ...extra });

describe("bank merge", () => {
  it("IMP-04@main-flows FR 6: a unique pair within exactly 3 days merges automatically, in either import order", () => {
    const table = existing("table", EUR("-25.00"), "2026-05-10", { id: "t" });
    const bank = side("statement", EUR("-25.00"), "2026-05-13", { id: "b" });
    expect(pairSides([table, bank]).auto).toEqual([{ first: "b", second: "t" }]);
    const bankFirst = existing("statement", EUR("-25.00"), "2026-05-13", { id: "b" });
    const tableLater = side("table", EUR("-25.00"), "2026-05-10", { id: "t" });
    expect(pairSides([tableLater, bankFirst]).auto).toEqual([{ first: "b", second: "t" }]);
  });

  it("IMP-04@main-flows FR 7: four days apart is doubtful (date), never automatic", () => {
    const plan = pairSides([
      existing("table", EUR("-25.00"), "2026-05-10", { id: "t" }),
      side("statement", EUR("-25.00"), "2026-05-14", { id: "b" }),
    ]);
    expect(plan.auto).toEqual([]);
    expect(plan.doubtful).toEqual([{ first: "b", second: "t", reason: "date", defaultKeep: "both" }]);
  });

  it("IMP-04@main-flows FR 6: the same amount in another currency is no candidate at all", () => {
    const plan = pairSides([
      existing("table", Money.of("-25.00", "USD"), "2026-05-10", { id: "t" }),
      side("statement", EUR("-25.00"), "2026-05-10", { id: "b" }),
    ]);
    expect(plan).toEqual({ auto: [], doubtful: [], unpaired: ["b"] });
  });

  it("IMP-04@main-flows FR 6: another account is no candidate", () => {
    const plan = pairSides([
      existing("table", EUR("-25.00"), "2026-05-10", { id: "t", accountId: "acc-other" }),
      side("statement", EUR("-25.00"), "2026-05-10", { id: "b" }),
    ]);
    expect(plan.unpaired).toEqual(["b"]);
  });

  it("IMP-04@main-flows FR 6: several candidates on either side make every pair doubtful «ambiguous»", () => {
    const plan = pairSides([
      existing("table", EUR("-9.00"), "2026-05-10", { id: "t1" }),
      existing("manual", EUR("-9.00"), "2026-05-11", { id: "t2" }),
      side("statement", EUR("-9.00"), "2026-05-10", { id: "b" }),
    ]);
    expect(plan.auto).toEqual([]);
    expect(plan.doubtful.map((d) => [d.first, d.second, d.reason])).toEqual([
      ["b", "t1", "ambiguous"],
      ["b", "t2", "ambiguous"],
    ]);
  });

  it("IMP-04@main-flows FR 7: a different amount is never automatic; its default is «Обидві»", () => {
    const plan = pairSides([
      existing("table", EUR("-9.99"), "2025-10-05", { id: "t" }),
      side("statement", EUR("-10.99"), "2025-10-05", { id: "b" }),
    ]);
    expect(plan.auto).toEqual([]);
    expect(plan.doubtful).toHaveLength(1);
    expect(plan.doubtful[0]).toMatchObject({ reason: "amount", defaultKeep: "both" });
    expect(plan.doubtful[0]!.amountDifference?.amount.toString()).toBe("1");
  });

  it("IMP-04@main-flows FR 7: a refund in place of a purchase and a transfer are doubtful", () => {
    const refund = pairSides([
      existing("table", EUR("-30.00"), "2026-05-10", { id: "t" }),
      side("statement", EUR("30.00"), "2026-05-10", { id: "b" }),
    ]);
    expect(refund.doubtful[0]?.reason).toBe("refund");
    const transfer = pairSides([
      existing("table", EUR("-30.00"), "2026-05-10", { id: "t", transfer: true }),
      side("statement", EUR("-30.00"), "2026-05-10", { id: "b" }),
    ]);
    expect(transfer.doubtful[0]?.reason).toBe("transfer");
  });

  it("IMP-04@main-flows FR 6: a transaction already merged, and two sides of one kind, take no partner", () => {
    const plan = pairSides([
      existing("table", EUR("-5.00"), "2026-05-10", { id: "t", sources: ["table", "statement"] }),
      side("statement", EUR("-5.00"), "2026-05-10", { id: "b" }),
      side("table", EUR("-5.00"), "2026-05-10", { id: "t2" }),
    ]);
    expect(plan.auto).toEqual([{ first: "b", second: "t2" }]);
  });

  it("IMP-04@main-flows AC10: a statement over a period the table covers pairs 198 of 214 rows and leaves 16 «Нові без пари»", () => {
    const tableRows = Array.from({ length: 198 }, (_, i) =>
      existing("table", EUR(`-${i + 1}.00`), "2025-09-15", { id: `t${i}` }),
    );
    const statement = Array.from({ length: 214 }, (_, i) =>
      side("statement", EUR(`-${i + 1}.00`), "2025-09-16", { id: `b${String(i).padStart(3, "0")}` }),
    );
    const plan = pairSides([...tableRows, ...statement]);
    expect(plan.auto).toHaveLength(198);
    expect(plan.unpaired).toHaveLength(16);
    // None of these is «дубль — уже імпортовано»: the table's transactions are not key matches of the statement's rows.
    const rows: IncomingRow[] = statement.map((s, i) => ({
      row: i + 1,
      date: s.date,
      amount: s.amount,
      description: `t${i}`,
      balance: null,
      status: "posted",
    }));
    const outcomes = planBatch({
      batchId: "b",
      accountId: ACC,
      rows,
      sameFileAppliedIn: null,
      existing: tableRows.slice(0, 198).map((t, i) => ({
        transactionId: t.id,
        accountId: ACC,
        amount: t.amount,
        date: "2025-09-16",
        description: `t${i}`,
        balanceAfter: null,
        status: "posted",
        source: "imported",
        importBatchId: "tbl",
        hidden: false,
        transfer: false,
        matched: false,
        sheet: true,
      })),
    });
    expect(outcomes.filter((o) => o.kind === "duplicate")).toHaveLength(0);
  });

  it("plan of a merge (apply is part 2): a statement transaction and a table row with one candidate each merge without a question", () => {
    const plan = pairSides([
      existing("statement", EUR("-1284.60"), "2025-11-02", { id: "b" }),
      side("table", EUR("-1284.60"), "2025-11-02", { id: "t" }),
    ]);
    expect(plan.auto).toEqual([{ first: "b", second: "t" }]);
    expect(plan.doubtful).toEqual([]);
  });

  it("plan of a merge (apply is part 2): Spotify −9,99 and −10,99 is doubtful with the difference 1,00 and the default «Обидві»", () => {
    const plan = pairSides([
      existing("table", EUR("-9.99"), "2025-10-05", { id: "t" }),
      side("statement", EUR("-10.99"), "2025-10-05", { id: "b" }),
    ]);
    expect(plan.doubtful[0]).toMatchObject({ reason: "amount", defaultKeep: "both" });
    expect(plan.doubtful[0]!.amountDifference?.toJSON()).toEqual({ amount: "1", currency: "EUR" });
  });

  it("IMP-04@main-flows AC13: two statement rows with the same amount 2 days apart are «Можливий дубль», nothing merged", () => {
    expect(
      pairSides([
        existing("statement", EUR("-25.00"), "2026-05-10", { id: "a" }),
        side("statement", EUR("-25.00"), "2026-05-12", { id: "b" }),
      ]).auto,
    ).toEqual([]);
    const outcomes = planBatch({
      batchId: "new",
      accountId: ACC,
      rows: [
        {
          row: 1,
          date: "2026-05-12",
          amount: EUR("-25.00"),
          description: "SHOP ONLINE",
          balance: null,
          status: "posted",
        },
      ],
      sameFileAppliedIn: null,
      existing: [
        {
          transactionId: "a",
          accountId: ACC,
          amount: EUR("-25.00"),
          date: "2026-05-10",
          description: "CARD PAYMENT 4411",
          balanceAfter: null,
          status: "posted",
          source: "imported",
          importBatchId: "old",
          hidden: false,
          transfer: false,
          matched: false,
        },
      ],
    });
    expect(outcomes[0]).toMatchObject({ kind: "possible-duplicate", candidates: ["a"] });
  });

  it("plan of a merge (apply is part 2): a table transaction and a statement row 2 days apart with one candidate merge automatically", () => {
    expect(
      pairSides([
        existing("table", EUR("-25.00"), "2026-05-10", { id: "t" }),
        side("statement", EUR("-25.00"), "2026-05-12", { id: "b" }),
      ]).auto,
    ).toEqual([{ first: "b", second: "t" }]);
  });

  it("plan of a merge (apply is part 2): a manual entry added before «Застосувати» merges with the table's row", () => {
    const plan = pairSides([
      side("table", Money.of("-146.00", "UAH"), "2025-11-02", { id: "row:1", accountId: "cash" }),
      existing("manual", Money.of("-146.00", "UAH"), "2025-11-02", { id: "m1", accountId: "cash" }),
    ]);
    expect(plan.auto).toEqual([{ first: "m1", second: "row:1" }]);
  });

  it("FIN-03@main-flows FR 5: the result does not depend on the order of the sides", () => {
    const sides = [
      existing("table", EUR("-9.00"), "2026-05-10", { id: "t1" }),
      existing("manual", EUR("-9.00"), "2026-05-11", { id: "t2" }),
      side("statement", EUR("-9.00"), "2026-05-10", { id: "b" }),
      side("statement", EUR("-3.00"), "2026-05-10", { id: "c" }),
    ];
    expect(pairSides([...sides].reverse())).toEqual(pairSides(sides));
  });
});
