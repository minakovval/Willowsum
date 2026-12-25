import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  duplicateKey,
  normalizeDescription,
  outcomeCounts,
  planBatch,
  planWindow,
  PLAN_WORK_MAX,
  PlanTooLargeError,
  type IncomingRow,
  type KnownTransaction,
  type RowOutcome,
} from "./index.ts";

/**
 * IMP-04@poc a) (wave 2 row 43): the plan of an import batch, pure. Synthetic rows and ids only; amounts are exact
 * decimals (Money), never floats.
 */
const ACCOUNT = "acc-1";
const BATCH = "batch-new";
const EUR = (a: string) => Money.of(a, "EUR");

let nextRow = 1;
function row(over: Partial<IncomingRow> & { amount: Money; date: string }): IncomingRow {
  return { row: nextRow++, description: null, balance: null, status: "posted", ...over };
}

let nextTx = 1;
function tx(over: Partial<KnownTransaction> & { amount: Money; date: string }): KnownTransaction {
  return {
    transactionId: `t${String(nextTx++).padStart(4, "0")}`,
    accountId: ACCOUNT,
    description: null,
    balanceAfter: null,
    status: "posted",
    source: "imported",
    importBatchId: "batch-old",
    hidden: false,
    transfer: false,
    matched: false,
    ...over,
  };
}

const plan = (
  rows: readonly IncomingRow[],
  existing: readonly KnownTransaction[] = [],
  sameFile: string | null = null,
  creditCard = false,
) =>
  planBatch({ batchId: BATCH, accountId: ACCOUNT, rows, existing, sameFileAppliedIn: sameFile, creditCard });

/** The rows the apply step creates a transaction for. */
const CREATES = new Set(["import", "repeat", "possible-duplicate", "replace"]);
const created = (outcomes: readonly RowOutcome[]) => outcomes.filter((o) => CREATES.has(o.kind)).length;
const kinds = (outcomes: readonly RowOutcome[]) => outcomes.map((o) => o.kind);

describe("IMP-04@poc FR 1: the duplicate key and max(0, n − k)", () => {
  it("IMP-04@poc FR 1: three rows of a key against one transaction of the account — one duplicate, two imported (IMP-18@poc FR 2, AC2)", () => {
    const e = tx({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" });
    const rows = [1, 2, 3].map(() => row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" }));
    const out = plan(rows, [e]);
    expect(out[0]).toMatchObject({ kind: "duplicate", of: e.transactionId, occurrence: 1 });
    expect(kinds(out.slice(1))).toEqual(["repeat", "repeat"]);
    expect(created(out)).toBe(2);
  });

  it("IMP-04@poc FR 1: one row against two transactions of the key — a duplicate, nothing created (max(0, 1 − 2) = 0) (IMP-18@poc FR 2)", () => {
    const existing = [1, 2].map(() => tx({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" }));
    const out = plan([row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" })], existing);
    expect(kinds(out)).toEqual(["duplicate"]);
  });

  it("IMP-04@poc FR 1: each part of the key counts — another date, amount, currency, description or account is no duplicate (IMP-18@poc FR 1)", () => {
    const e = tx({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" });
    const others = [
      row({ amount: EUR("-3.20"), date: "2026-05-05", description: "Кава" }),
      row({ amount: EUR("-3.21"), date: "2026-05-04", description: "Кава" }),
      row({ amount: Money.of("-3.20", "USD"), date: "2026-05-04", description: "Кава" }),
      row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Чай" }),
    ];
    expect(plan(others, [e]).filter((o) => o.kind === "duplicate")).toEqual([]);
    const elsewhere = tx({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "Кава",
      accountId: "acc-2",
    });
    expect(
      kinds(plan([row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" })], [elsewhere])),
    ).toEqual(["import"]);
  });

  it("IMP-04@poc FR 1: the balance after the operation is a part of the key when both sides have one (IMP-18@poc FR 1)", () => {
    const at100 = tx({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "Кава",
      balanceAfter: EUR("100.00"),
    });
    const other = row({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "Кава",
      balance: EUR("96.80"),
    });
    expect(plan([other], [at100])[0]!.kind).not.toBe("duplicate");
    const same = row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава", balance: EUR("100") });
    expect(plan([same], [at100])[0]).toMatchObject({ kind: "duplicate", of: at100.transactionId });
    const noBalance = tx({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" });
    expect(plan([other], [noBalance])[0]).toMatchObject({ kind: "duplicate", of: noBalance.transactionId });
  });

  it("IMP-04@poc FR 1: an exact balance match is taken first, so a row without a match of its balance gets the other", () => {
    const a = tx({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" });
    const b = tx({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "Кава",
      balanceAfter: EUR("96.80"),
    });
    const first = row({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "Кава",
      balance: EUR("100.00"),
    });
    const second = row({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "Кава",
      balance: EUR("96.80"),
    });
    const out = plan([first, second], [a, b]);
    expect(out.map((o) => (o.kind === "duplicate" ? o.of : o.kind))).toEqual([
      a.transactionId,
      b.transactionId,
    ]);
  });

  it("IMP-04@poc FR 4: a credit card's overlapping statements stored in the debt basis and as printed — the shared rows are duplicates (#654)", () => {
    // The first statement, applied with the debt basis confirmed (IMP-05 FR 6): its balances stored negative.
    const debt = [
      tx({ amount: EUR("-40.00"), date: "2026-05-04", description: "SHOP", balanceAfter: EUR("-140.00") }),
      tx({ amount: EUR("-10.00"), date: "2026-05-05", description: "CAFE", balanceAfter: EUR("-150.00") }),
    ];
    // The overlapping one, its «знак картки» confirmed as printed: the same balances, positive.
    const printed = [
      row({ amount: EUR("-40.00"), date: "2026-05-04", description: "SHOP", balance: EUR("140.00") }),
      row({ amount: EUR("-10.00"), date: "2026-05-05", description: "CAFE", balance: EUR("150.00") }),
      row({ amount: EUR("-5.00"), date: "2026-05-06", description: "BUS", balance: EUR("155.00") }),
    ];
    const out = plan(printed, debt, null, true);
    expect(kinds(out)).toEqual(["duplicate", "duplicate", "import"]);
    expect(created(out)).toBe(1);
    // Another size of the balance is still another operation.
    const other = row({
      amount: EUR("-40.00"),
      date: "2026-05-04",
      description: "SHOP",
      balance: EUR("141.00"),
    });
    expect(plan([other], [debt[0]!], null, true)[0]!.kind).not.toBe("duplicate");
  });

  it("IMP-04@poc FR 1: on an account that is not a credit card a balance matches by value only — a stored +10.00 is no duplicate of a row with −10.00 (#655)", () => {
    const stored = tx({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "COFFEE",
      balanceAfter: EUR("10.00"),
    });
    // The new file starts in the middle of the day: only the later coffee, after it −10.00.
    const later = row({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "COFFEE",
      balance: EUR("-10.00"),
    });
    expect(plan([later], [stored])[0]!.kind).not.toBe("duplicate");
    expect(created(plan([later], [stored]))).toBe(1);
    // The same rows on a credit card: either basis of its balance, so a duplicate.
    expect(plan([later], [stored], null, true)[0]).toMatchObject({
      kind: "duplicate",
      of: stored.transactionId,
    });
  });

  it("IMP-04@poc FR 1: a balance that crosses zero — the row with the same balance is the duplicate, the other one is imported", () => {
    // An overdraft account: two coffees of a day, after the first +10.00, after the second −10.00 (rent in between).
    const first = tx({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "COFFEE",
      balanceAfter: EUR("10.00"),
    });
    // The next statement newest first: the −10.00 row comes before the +10.00 one.
    const later = row({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "COFFEE",
      balance: EUR("-10.00"),
    });
    const same = row({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "COFFEE",
      balance: EUR("10.00"),
    });
    const out = plan([later, same], [first]);
    expect(out.find((o) => o.row === same.row)).toMatchObject({ kind: "duplicate", of: first.transactionId });
    expect(out.find((o) => o.row === later.row)!.kind).not.toBe("duplicate");
    expect(created(out)).toBe(1);
  });

  it("IMP-04@poc FR 4: on a credit card too the balance matches by value first — a card balance that crosses zero keeps its +X and −X rows apart (#655)", () => {
    // A card overpaid to +10.00, then a purchase of the day takes it to −10.00 (repayment in between, not in the file).
    const first = tx({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "COFFEE",
      balanceAfter: EUR("10.00"),
    });
    const later = row({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "COFFEE",
      balance: EUR("-10.00"),
    });
    const same = row({
      amount: EUR("-3.20"),
      date: "2026-05-04",
      description: "COFFEE",
      balance: EUR("10.00"),
    });
    // Newest first: the −10.00 row comes before the +10.00 one, so a size match first would give it the transaction.
    const out = plan([later, same], [first], null, true);
    expect(out.find((o) => o.row === same.row)).toMatchObject({ kind: "duplicate", of: first.transactionId });
    expect(out.find((o) => o.row === later.row)!.kind).not.toBe("duplicate");
    expect(created(out)).toBe(1);
  });

  it("IMP-04@poc FR 1: the normalized description — NFKC, lower case, one space, trimmed (IMP-18@poc FR 1)", () => {
    expect(normalizeDescription("  CARD  PAYMENT\tＳｈｏｐ ")).toBe("card payment shop");
    expect(normalizeDescription(null)).toBe("");
    expect(duplicateKey(ACCOUNT, { date: "2026-03-02", amount: EUR("-3.2"), description: "Кава " })).toBe(
      duplicateKey(ACCOUNT, { date: "2026-03-02", amount: EUR("-3.200"), description: "кава" }),
    );
  });

  it("IMP-04@poc FR 1: a hidden imported transaction counts (it stays in the balance)", () => {
    const hidden = tx({ amount: EUR("-9.00"), date: "2026-05-04", description: "Таксі", hidden: true });
    expect(
      plan([row({ amount: EUR("-9.00"), date: "2026-05-04", description: "Таксі" })], [hidden])[0],
    ).toMatchObject({
      kind: "duplicate",
      of: hidden.transactionId,
    });
  });
  it("IMP-04@poc FR 1 (#696): a row of a statement imported before the joined description still finds its transaction", () => {
    for (const over of [{}, { transfer: true }, { hidden: true }]) {
      const e = tx({ amount: EUR("-25.00"), date: "2026-05-04", description: "Compra Mercadona", ...over });
      const out = plan(
        [
          row({
            amount: EUR("-25.00"),
            date: "2026-05-04",
            description: "Compra Mercadona · Tarjeta 1234",
            legacyDescription: "Compra Mercadona",
          }),
        ],
        [e],
      );
      expect(kinds(out)).toEqual(["duplicate"]);
      expect(created(out)).toBe(0);
    }
  });
});

describe("IMP-04@poc FR 2: «повтор у файлі»", () => {
  it("IMP-04@poc AC1: two «Кава 3,20 EUR» of 2026-05-04 in a file create two transactions, the second «повтор у файлі» № 2", () => {
    const rows = [1, 2].map(() => row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" }));
    const out = plan(rows);
    expect(out).toMatchObject([
      { kind: "import", occurrence: 1 },
      { kind: "repeat", occurrence: 2 },
    ]);
    expect(created(out)).toBe(2);
  });

  it("FLW-10@poc EC1, FLW-10@main-flows EC2, IMP-04@main-flows FR 2: identical rows in a file are not an error: both are written as transactions, the repeat carries its occurrence, and no outcome blocks the apply", () => {
    const rows = [1, 2, 3].map(() => row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" }));
    const out = plan(rows);
    expect(out.map((o) => [o.kind, o.occurrence])).toEqual([
      ["import", 1],
      ["repeat", 2],
      ["repeat", 3],
    ]);
    expect(created(out)).toBe(3);
    // The outcome carries the occurrence only: no cell value of the row (nothing raw reaches a warning or a log).
    expect(JSON.stringify(out[1])).not.toContain("Кава");
  });

  it("IMP-04@poc FR 2: the occurrence is in file order and ignores the printed balance", () => {
    const rows = [
      row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава", balance: EUR("100.00") }),
      row({ amount: EUR("-5.00"), date: "2026-05-04", description: "Хліб", balance: EUR("95.00") }),
      row({ amount: EUR("-3.20"), date: "2026-05-04", description: "кава", balance: EUR("91.80") }),
    ];
    expect(plan(rows).map((o) => [o.kind, o.occurrence])).toEqual([
      ["import", 1],
      ["import", 1],
      ["repeat", 2],
    ]);
  });
});

describe("IMP-04@poc FR 3: the same file again", () => {
  it("IMP-04@poc AC2: a file applied before — every row «дубль — уже імпортовано», nothing created (BUD-11@poc FR 6, AC3) (FLW-10@poc AC3, FR 4, FLW-10@main-flows AC3; FLW-17@poc AC7)", () => {
    const rows = [1, 2, 3].map((i) => row({ amount: EUR(`-${i}.00`), date: "2026-05-04" }));
    const out = plan(rows, [], "batch-old");
    expect(out.every((o) => o.kind === "already-imported" && o.batchId === "batch-old")).toBe(true);
    expect(created(out)).toBe(0);
  });

  it("IMP-04@poc FR 3: the same rows as an earlier import (another file, e.g. renamed) are duplicates by the key, nothing created (BUD-11@poc FR 6)", () => {
    const rows = [
      row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" }),
      row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" }),
      row({ amount: EUR("1500.00"), date: "2026-05-05", description: "Зарплата" }),
    ];
    const existing = rows.map((r) => tx({ amount: r.amount, date: r.date, description: r.description }));
    expect(kinds(plan(rows, existing))).toEqual(["duplicate", "duplicate", "duplicate"]);
  });
});

describe("IMP-04@poc FR 4: overlapping periods and another format", () => {
  it("IMP-04@poc AC3: March imported from CSV, then an XLSX of March–April — March rows are duplicates, only April is imported (IMP-18@poc FR 2, AC1)", () => {
    // The CSV import kept the bank's text as printed; the XLSX prints it in another case and spacing, the amount
    // with another scale.
    const march = [
      tx({ amount: EUR("-12.50"), date: "2026-03-03", description: "CARD PAYMENT  Bakery" }),
      tx({ amount: EUR("2000.00"), date: "2026-03-15", description: "Salary" }),
      tx({ amount: EUR("-80.00"), date: "2026-03-28", description: "Groceries" }),
    ];
    const xlsx = [
      row({ amount: EUR("-12.5"), date: "2026-03-03", description: "card payment bakery" }),
      row({ amount: EUR("2000"), date: "2026-03-15", description: "SALARY" }),
      row({ amount: EUR("-80.000"), date: "2026-03-28", description: " Groceries " }),
      row({ amount: EUR("-15.00"), date: "2026-04-02", description: "Pharmacy" }),
      row({ amount: EUR("2000.00"), date: "2026-04-15", description: "Salary" }),
    ];
    const out = plan(xlsx, march);
    expect(kinds(out)).toEqual(["duplicate", "duplicate", "duplicate", "import", "import"]);
    expect(out.slice(0, 3).map((o) => (o.kind === "duplicate" ? o.of : null))).toEqual(
      march.map((t) => t.transactionId),
    );
  });

  it("IMP-04@poc EC1: the overlapped rows of a second file are duplicates", () => {
    const first = [1, 2, 3, 4].map((d) =>
      tx({ amount: EUR(`-${d}.00`), date: `2026-06-0${d}`, description: "x" }),
    );
    const second = [3, 4, 5, 6].map((d) =>
      row({ amount: EUR(`-${d}.00`), date: `2026-06-0${d}`, description: "x" }),
    );
    expect(kinds(plan(second, first))).toEqual(["duplicate", "duplicate", "import", "import"]);
  });

  it("IMP-04@poc EC2: the same account in CSV and XLSX — duplicates by the key", () => {
    const csvRow = tx({ amount: EUR("-7.40"), date: "2026-06-10", description: "Metro Ticket" });
    const xlsxRow = row({ amount: EUR("-7.4"), date: "2026-06-10", description: "METRO TICKET" });
    expect(plan([xlsxRow], [csvRow])[0]).toMatchObject({ kind: "duplicate", of: csvRow.transactionId });
  });
});

describe("IMP-04@poc FR 5: a manual transaction and «Можливий дубль»", () => {
  it("IMP-04@poc FR 5: a single manual −42,00 EUR of 2026-04-10 and a row of 2026-04-11 — merged with it (the audit entry and «Роз'єднати» come with the apply step) (BUD-11@poc FR 7)", () => {
    const manual = tx({ amount: EUR("-42.00"), date: "2026-04-10", source: "manual", importBatchId: null });
    const out = plan(
      [row({ amount: EUR("-42.00"), date: "2026-04-11", description: "RESTAURANT" })],
      [manual],
    );
    expect(out).toEqual([{ row: out[0]!.row, occurrence: 1, kind: "merge", with: manual.transactionId }]);
  });

  it("IMP-04@poc AC5: two manual −42,00 EUR for one row — «Можливий дубль» to «До розбору», no merge (BUD-11@poc FR 7, EC3) (FLW-17@poc AC6)", () => {
    const a = tx({ amount: EUR("-42.00"), date: "2026-04-10", source: "manual", importBatchId: null });
    const b = tx({ amount: EUR("-42.00"), date: "2026-04-12", source: "manual", importBatchId: null });
    const out = plan([row({ amount: EUR("-42.00"), date: "2026-04-11" })], [a, b]);
    expect(out[0]).toMatchObject({
      kind: "possible-duplicate",
      candidates: [a.transactionId, b.transactionId],
    });
    expect(created(out)).toBe(1);
  });

  it("IMP-04@poc FR 5: a manual one merged by a row is matched for the next row — that one is «Можливий дубль»", () => {
    const manual = tx({ amount: EUR("-42.00"), date: "2026-04-10", source: "manual", importBatchId: null });
    const rows = [
      row({ amount: EUR("-42.00"), date: "2026-04-11", description: "A" }),
      row({ amount: EUR("-42.00"), date: "2026-04-12", description: "B" }),
    ];
    expect(kinds(plan(rows, [manual]))).toEqual(["merge", "possible-duplicate"]);
  });

  it("IMP-04@poc FR 5: two rows for one manual transaction — the closer date merges, whatever the file order; a tie merges none", () => {
    const manual = tx({ amount: EUR("-42.00"), date: "2026-04-10", source: "manual", importBatchId: null });
    const far = row({ amount: EUR("-42.00"), date: "2026-04-12", description: "A" });
    const near = row({ amount: EUR("-42.00"), date: "2026-04-10", description: "B" });
    expect(plan([far, near], [manual])).toMatchObject([
      { kind: "possible-duplicate", candidates: [manual.transactionId] },
      { kind: "merge", with: manual.transactionId },
    ]);
    const before = row({ amount: EUR("-42.00"), date: "2026-04-09", description: "C" });
    const after = row({ amount: EUR("-42.00"), date: "2026-04-11", description: "D" });
    expect(kinds(plan([before, after], [manual]))).toEqual(["possible-duplicate", "possible-duplicate"]);
  });

  it("IMP-04@poc FR 5: a manual one matched already, outside ± 3 days, hidden or a side of a transfer — no merge", () => {
    const r = () => row({ amount: EUR("-42.00"), date: "2026-04-11" });
    const manual = (over: Partial<KnownTransaction>) =>
      tx({ amount: EUR("-42.00"), date: "2026-04-10", source: "manual", importBatchId: null, ...over });
    expect(plan([r()], [manual({ matched: true })])[0]!.kind).toBe("possible-duplicate");
    expect(plan([r()], [manual({ date: "2026-04-15" })])[0]!.kind).toBe("import");
    expect(plan([r()], [manual({ hidden: true })])[0]!.kind).toBe("import");
    expect(plan([r()], [manual({ transfer: true })])[0]!.kind).toBe("import");
  });

  it("IMP-04@poc FR 5: a manual one 3 days before or after the row merges (the window on both sides)", () => {
    const r = () => row({ amount: EUR("-42.00"), date: "2026-04-11" });
    const manual = (date: string) =>
      tx({ amount: EUR("-42.00"), date, source: "manual", importBatchId: null });
    expect(plan([r()], [manual("2026-04-08")])[0]!.kind).toBe("merge");
    expect(plan([r()], [manual("2026-04-14")])[0]!.kind).toBe("merge");
  });

  it("IMP-04@poc AC11: an imported −25,00 EUR «CARD PAYMENT 4411» of 2026-05-10 from another batch and a row −25,00 of 2026-05-12 «SHOP ONLINE» — «Можливий дубль», nothing merged or hidden", () => {
    const earlier = tx({ amount: EUR("-25.00"), date: "2026-05-10", description: "CARD PAYMENT 4411" });
    const out = plan(
      [row({ amount: EUR("-25.00"), date: "2026-05-12", description: "SHOP ONLINE" })],
      [earlier],
    );
    expect(out[0]).toMatchObject({ kind: "possible-duplicate", candidates: [earlier.transactionId] });
    expect(created(out)).toBe(1);
  });
});

describe("IMP-04@poc FR 6: «замінено»", () => {
  const pending = (over: Partial<KnownTransaction> = {}) =>
    tx({ amount: EUR("-30.00"), date: "2026-05-01", description: "HOLD SHOP", status: "pending", ...over });

  it("IMP-04@poc AC6: a posted −30,10 EUR three days after a pending −30,00 of a previous import replaces it", () => {
    const p = pending();
    const out = plan([row({ amount: EUR("-30.10"), date: "2026-05-04", description: "SHOP" })], [p]);
    expect(out[0]).toMatchObject({ kind: "replace", replaces: p.transactionId });
  });

  it("IMP-04@poc FR 1: a pending row whose key has a pending and a posted transaction is the duplicate of the earlier one", () => {
    const first = pending({ date: "2026-05-04", description: "SHOP" });
    const second = tx({ amount: EUR("-30.00"), date: "2026-05-04", description: "SHOP" });
    const out = plan(
      [row({ amount: EUR("-30.00"), date: "2026-05-04", description: "SHOP", status: "pending" })],
      [second, first],
    );
    expect(out[0]).toMatchObject({ kind: "duplicate", of: first.transactionId });
  });

  it("IMP-04@poc EC3: pending → posted with the same key is a replacement, not a duplicate", () => {
    const p = pending();
    const out = plan([row({ amount: EUR("-30.00"), date: "2026-05-01", description: "HOLD SHOP" })], [p]);
    expect(out[0]).toMatchObject({ kind: "replace", replaces: p.transactionId });
    const again = row({
      amount: EUR("-30.00"),
      date: "2026-05-01",
      description: "HOLD SHOP",
      status: "pending",
    });
    expect(plan([again], [p])[0]).toMatchObject({ kind: "duplicate", of: p.transactionId });
  });

  it("IMP-04@poc FR 6: the bounds — 0,25 and 10 days are in, 0,26, 11 days, another currency, a manual or the same batch are out", () => {
    const r = (amount: string, date = "2026-05-04", currency = "EUR") =>
      row({ amount: Money.of(amount, currency), date });
    expect(plan([r("-30.25")], [pending()])[0]!.kind).toBe("replace");
    expect(plan([r("-29.75", "2026-05-11")], [pending()])[0]!.kind).toBe("replace");
    expect(plan([r("-30.26")], [pending()])[0]!.kind).not.toBe("replace");
    expect(plan([r("-30.00", "2026-05-12")], [pending()])[0]!.kind).not.toBe("replace");
    expect(plan([r("-30.00", "2026-05-04", "USD")], [pending()])[0]!.kind).not.toBe("replace");
    expect(plan([r("-30.00")], [pending({ source: "manual", importBatchId: null })])[0]!.kind).not.toBe(
      "replace",
    );
    expect(plan([r("-30.00")], [pending({ importBatchId: BATCH })])[0]!.kind).not.toBe("replace");
  });

  it("IMP-04@poc FR 6: the posted date is on the pending date or up to 10 days after it, never before", () => {
    expect(plan([row({ amount: EUR("-30.00"), date: "2026-05-01" })], [pending()])[0]!.kind).toBe("replace");
    expect(plan([row({ amount: EUR("-30.00"), date: "2026-04-30" })], [pending()])[0]!.kind).not.toBe(
      "replace",
    );
    expect(plan([row({ amount: EUR("-30.00"), date: "2026-04-22" })], [pending()])[0]!.kind).not.toBe(
      "replace",
    );
  });

  it("IMP-04@poc FR 6: a posted refund never replaces a pending charge (another sign is not the corresponding row)", () => {
    const hold = pending({ amount: EUR("-0.10"), date: "2026-05-03" });
    const refund = row({ amount: EUR("0.10"), date: "2026-05-04", description: "REFUND" });
    expect(plan([refund], [hold])[0]!.kind).not.toBe("replace");
  });

  it("IMP-04@poc FR 6: each pending one is replaced once, by the closest amount", () => {
    const p = pending();
    const rows = [
      row({ amount: EUR("-30.20"), date: "2026-05-03" }),
      row({ amount: EUR("-30.05"), date: "2026-05-03" }),
    ];
    const out = plan(rows, [p]);
    expect(out.filter((o) => o.kind === "replace")).toHaveLength(1);
    // File order decides between rows; the first row takes it (the closest pending one for that row).
    expect(out[0]).toMatchObject({ kind: "replace", replaces: p.transactionId });
    expect(plan([rows[1]!], [p, pending({ amount: EUR("-30.24") })])[0]).toMatchObject({
      replaces: p.transactionId,
    });
  });
});

describe("IMP-04@poc a): the window and the counts", () => {
  it("IMP-04@poc FR 1: the window is the rows' dates ± 10 days; none for an empty file", () => {
    const rows = [
      row({ amount: EUR("1"), date: "2026-03-05" }),
      row({ amount: EUR("1"), date: "2026-02-27" }),
    ];
    expect(planWindow(rows)).toEqual({ from: "2026-02-17", to: "2026-03-15" });
    expect(planWindow([])).toBeNull();
  });

  it("IMP-04@poc FR 7: the counts by outcome for the stored result", () => {
    const e = tx({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" });
    const rows = [1, 2, 3].map(() => row({ amount: EUR("-3.20"), date: "2026-05-04", description: "Кава" }));
    expect(outcomeCounts(plan(rows, [e]))).toEqual({
      import: 0,
      repeat: 2,
      duplicate: 1,
      "already-imported": 0,
      merge: 0,
      "possible-duplicate": 0,
      replace: 0,
      revert: 0,
    });
  });
});

describe("IMP-04@poc a): the work of one plan is bounded", () => {
  const day = (i: number) =>
    new Date(Date.UTC(2026, 0, 1) + (i % 60) * 86_400_000).toISOString().slice(0, 10);

  it("IMP-04@poc a): 20 000 posted rows against 12 500 pending ones of one amount in the window — refused after bounded work", () => {
    // The work is counted, not timed (a wall-clock limit failed in full parallel runs): every look at a transaction's
    // amount is counted. Unbounded, the plan would look at 20 000 × 12 500 pairs (≥ 250 000 000 reads).
    let reads = 0;
    const existing = Array.from({ length: 12_500 }, (_, i) => {
      const t = tx({ amount: EUR("-3.20"), date: day(i), status: "pending", description: `e ${i}` });
      const amount = t.amount;
      return Object.defineProperty({ ...t }, "amount", {
        enumerable: true,
        get: () => {
          reads++;
          return amount;
        },
      }) as KnownTransaction;
    });
    const rows = Array.from({ length: 20_000 }, (_, i) =>
      row({ amount: EUR("-3.20"), date: day(i), description: `r ${i}` }),
    );
    const started = performance.now();
    expect(() => plan(rows, existing)).toThrow(PlanTooLargeError);
    // The bound itself is pinned: the count below scales with it.
    expect(PLAN_WORK_MAX).toBe(500_000);
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(5 * PLAN_WORK_MAX + 10 * existing.length);
    // A backstop only: the bound above is what this test guards.
    expect(performance.now() - started).toBeLessThan(30_000);
  }, 120_000);

  it("IMP-04@poc a): 20 000 rows against 50 000 posted transactions of spread amounts — planned, not refused", () => {
    const amount = (i: number) => EUR(`-${(i % 997) + 1}.${String(i % 100).padStart(2, "0")}`);
    const existing = Array.from({ length: 50_000 }, (_, i) =>
      tx({ amount: amount(i), date: day(i), description: `e ${i}` }),
    );
    const rows = Array.from({ length: 20_000 }, (_, i) =>
      row({ amount: amount(i * 7), date: day(i), description: `r ${i}` }),
    );
    expect(plan(rows, existing)).toHaveLength(20_000);
  }, 120_000);
});

describe("IMP-04@poc FR 5: a key match with a manual transaction keeps the row as its link (#637 item 6, #654)", () => {
  const manual = (over: Partial<KnownTransaction> = {}) =>
    tx({
      amount: EUR("-42.00"),
      date: "2026-04-11",
      description: "Кафе",
      source: "manual",
      importBatchId: null,
      ...over,
    });
  const r = () => row({ amount: EUR("-42.00"), date: "2026-04-11", description: "Кафе" });

  it("IMP-04@poc FR 5: the same key as a manual one matched with nothing — a duplicate of it, merged into the bank's row (nothing new in the balance)", () => {
    const m = manual();
    const out = plan([r()], [m]);
    expect(out).toEqual([
      { row: out[0]!.row, occurrence: 1, kind: "duplicate", of: m.transactionId, merge: true },
    ]);
    expect(created(out)).toBe(0);
  });

  it("IMP-04@poc FR 5: a manual one matched already, hidden, «Очікує» or a side of a transfer — a plain duplicate, nothing kept", () => {
    for (const over of [
      { matched: true },
      { hidden: true },
      { status: "pending" as const },
      { transfer: true },
    ]) {
      const m = manual(over);
      const rows = over.status === "pending" ? [{ ...r(), status: "pending" as const }] : [r()];
      const out = plan(rows, [m]);
      expect(out[0]).toMatchObject({ kind: "duplicate", of: m.transactionId });
      expect(out[0]).not.toHaveProperty("merge");
    }
  });

  it("IMP-04@poc FR 4: an imported row kept as a link (merged) is still the key match of its row — a duplicate, never merged or offered again", () => {
    const m = manual({ date: "2026-04-10", description: "Обід", matched: true });
    const link = tx({
      amount: EUR("-42.00"),
      date: "2026-04-11",
      description: "Кафе",
      hidden: true,
      merged: true,
    });
    const out = plan([r()], [m, link]);
    expect(out).toEqual([{ row: out[0]!.row, occurrence: 1, kind: "duplicate", of: link.transactionId }]);
    // Another row of the amount: neither the link (merged) nor the manual one (matched) merges it.
    const other = row({ amount: EUR("-42.00"), date: "2026-04-12", description: "Інше" });
    expect(plan([other], [m, link])[0]).toMatchObject({
      kind: "possible-duplicate",
      candidates: [m.transactionId],
    });
  });

  it("IMP-04@poc FR 6: a pending one replaced already (merged into its posted one) is never replaced again; the pending row is its duplicate", () => {
    const replaced = tx({
      amount: EUR("-30.00"),
      date: "2026-05-01",
      description: "HOLD SHOP",
      status: "pending",
      hidden: true,
      merged: true,
    });
    expect(plan([row({ amount: EUR("-30.00"), date: "2026-05-02" })], [replaced])[0]!.kind).toBe("import");
    const again = row({
      amount: EUR("-30.00"),
      date: "2026-05-01",
      description: "HOLD SHOP",
      status: "pending",
    });
    expect(plan([again], [replaced])[0]).toMatchObject({ kind: "duplicate", of: replaced.transactionId });
  });
});

describe("IMP-04@poc FR 5: only a manual transaction takes a link (sec #658)", () => {
  it("IMP-04@poc FR 5: the same key as an imported one of an earlier batch (shown, posted, matched with nothing) — a plain duplicate, nothing kept", () => {
    const earlier = tx({ amount: EUR("-42.00"), date: "2026-04-11", description: "Кафе" });
    const out = plan([row({ amount: EUR("-42.00"), date: "2026-04-11", description: "Кафе" })], [earlier]);
    expect(out[0]).toMatchObject({ kind: "duplicate", of: earlier.transactionId });
    expect(out[0]).not.toHaveProperty("merge");
  });
});

describe("IMP-05@main-flows FR 12, AC13: a filled row already recorded under another chosen column or currency (#2485)", () => {
  const USD = (a: string) => Money.of(a, "USD");
  const day = { date: "2026-03-16", description: "Книга" };
  const recordedIn = (amount: Money, over: Partial<KnownTransaction> = {}) => tx({ amount, ...day, ...over });
  const filled = (amount: Money, over: Partial<IncomingRow> = {}) =>
    row({ amount, ...day, filled: true, ...over });
  const planFilled = (
    rows: readonly IncomingRow[],
    existing: readonly KnownTransaction[],
    filledBefore = [{ batchId: "batch-old", currency: "EUR" }],
  ) =>
    planBatch({
      batchId: BATCH,
      accountId: ACCOUNT,
      rows,
      existing,
      sameFileAppliedIn: null,
      filledBefore,
    });

  it("IMP-05@main-flows FR 12, AC13: another currency or another amount is a duplicate of the recorded one, never a merge", () => {
    for (const amount of [USD("-5.00"), EUR("-6.00")]) {
      const e = recordedIn(EUR("-5.00"));
      const [out] = planFilled([filled(amount)], [e]);
      expect(out).toMatchObject({ kind: "duplicate", of: e.transactionId });
      expect(out).not.toHaveProperty("merge");
    }
  });

  it("IMP-05@main-flows FR 12, AC13: k identical rows against n recorded — min(k, n) matched in row and (date, id) order, the rest written", () => {
    const existing = [recordedIn(EUR("-5.00")), recordedIn(EUR("-5.00"))];
    const rows = [1, 2, 3].map(() => filled(USD("-5.00")));
    const out = planFilled(rows, existing);
    expect(out.map((o) => (o.kind === "duplicate" ? o.of : o.kind))).toEqual([
      existing[0]!.transactionId,
      existing[1]!.transactionId,
      expect.stringMatching(/^(repeat|possible-duplicate)$/),
    ]);
    expect(kinds(planFilled([filled(USD("-5.00"))], existing))).toEqual(["duplicate"]);
  });

  it("IMP-05@main-flows FR 12: a key match takes its transaction first", () => {
    const e = recordedIn(EUR("-5.00"));
    const out = planFilled([filled(USD("-5.00")), filled(EUR("-5.00"))], [e]);
    expect(out[1]).toMatchObject({ kind: "duplicate", of: e.transactionId });
    expect(out[0]!.kind).not.toBe("duplicate");
  });

  it.each(["before", "after"])(
    "IMP-05@main-flows FR 12, AC13: a consented row %s the equal ordinary row — the recorded one stays the ordinary row's",
    (order) => {
      const e = recordedIn(EUR("-5.00"));
      const consented = () => row({ amount: EUR("-5.00"), ...day, consented: true });
      const ordinary = () => row({ amount: EUR("-5.00"), ...day });
      const rows = order === "before" ? [consented(), ordinary()] : [ordinary(), consented()];
      const out = plan(rows, [e]);
      const of = (i: number) => out.find((o) => o.row === rows[i]!.row)!;
      const [yes, plain] = order === "before" ? [0, 1] : [1, 0];
      expect(of(plain!)).toMatchObject({ kind: "duplicate", of: e.transactionId });
      expect(of(yes!).kind).not.toBe("duplicate");
      // With both recorded, the consented row is the duplicate of the other one: nothing twice.
      const two = plan(rows, [e, recordedIn(EUR("-5.00"))]);
      expect(kinds(two)).toEqual(["duplicate", "duplicate"]);
    },
  );

  it.each(["before", "after"])(
    "IMP-05@main-flows FR 12, AC13 (#2545): a filled row %s the equal ordinary one — each keeps its own transaction, and a consent never changes the ordinary row",
    (order) => {
      const [own, other] = [recordedIn(USD("-5.00")), recordedIn(EUR("-5.00"))];
      const ordinary = row({ amount: USD("-5.00"), ...day });
      const at = order === "before" ? ordinary.row - 0.5 : ordinary.row + 0.5;
      const held = { ...filled(USD("-5.00")), row: at };
      const consented = { ...row({ amount: USD("-5.00"), ...day, consented: true }), row: at };
      const of = (out: readonly RowOutcome[], n: number) => out.find((o) => o.row === n)!;
      const out = planFilled([held, ordinary], [own, other]);
      expect(of(out, ordinary.row)).toMatchObject({ kind: "duplicate", of: own.transactionId });
      expect(of(out, at)).toMatchObject({ kind: "duplicate", of: other.transactionId });
      for (const existing of [[own, other], [own], []]) {
        const plain = of(planFilled([held, ordinary], existing), ordinary.row);
        const yes = of(planFilled([consented, ordinary], existing), ordinary.row);
        expect(yes).toEqual(plain);
      }
    },
  );

  it("IMP-05@main-flows FR 12, AC12 (#2545): of the very same file, a consented row holds only what its own row was recorded as — not the row of the same number in another file", () => {
    const consented = row({ amount: USD("-5.00"), ...day, consented: true });
    const recordedFrom = (fileId: string, amount = USD("-5.00"), at = consented.row) =>
      recordedIn(amount, { importRow: { fileId, row: at } });
    const planned = (existing: readonly KnownTransaction[]) =>
      planBatch({
        batchId: BATCH,
        accountId: ACCOUNT,
        rows: [{ ...row({ amount: USD("-5.00"), ...day }), row: consented.row - 0.5 }, consented],
        existing,
        sameFileAppliedIn: null,
        ownFiles: { batchId: "batch-old", fileIds: ["F-SAME"] },
      }).find((o) => o.row === consented.row)!;
    const own = recordedFrom("f-same");
    expect(planned([own])).toMatchObject({ kind: "duplicate", of: own.transactionId });
    for (const not of [
      recordedFrom("f-other"),
      recordedFrom("f-same", USD("-5.00"), consented.row + 100),
      recordedFrom("f-same", EUR("-5.00")),
      { ...own, importBatchId: "batch-later" },
    ])
      expect(planned([not]).kind).not.toBe("duplicate");
  });

  it("IMP-05@main-flows FR 12: ordinary rows, no earlier choice, another batch or currency — planned as before", () => {
    const e = recordedIn(EUR("-5.00"));
    const notHeld = (out: readonly RowOutcome[]) => expect(kinds(out)).not.toContain("duplicate");
    notHeld(planFilled([row({ amount: USD("-5.00"), ...day })], [e]));
    notHeld(plan([filled(USD("-5.00"))], [e]));
    notHeld(planFilled([filled(USD("-5.00"))], [e], []));
    notHeld(planFilled([filled(USD("-5.00"))], [e], [{ batchId: "batch-other", currency: "EUR" }]));
    // An ordinary recorded row in the account's currency is not taken by a row filled from a EUR column.
    notHeld(planFilled([filled(EUR("-5.00"))], [recordedIn(Money.of("-200.00", "UAH"))]));
  });

  it("IMP-05@main-flows FR 12: only an imported transaction of the same date and text", () => {
    for (const over of [
      { source: "manual" as const, importBatchId: null },
      { date: "2026-03-17" },
      { description: "Кава" },
      { accountId: "acc-2" },
    ])
      expect(kinds(planFilled([filled(USD("-5.00"))], [recordedIn(EUR("-5.00"), over)]))).not.toContain(
        "duplicate",
      );
  });

  it("IMP-05@main-flows FR 12: the completed row still replaces its «в обробці» one, whatever filled row is before it", () => {
    for (const bankStatus of ["processing", null] as const) {
      const e = recordedIn(EUR("-5.00"), { bankStatus: "processing" });
      const out = planFilled([filled(EUR("-20.00"), { bankStatus }), filled(EUR("-5.00"))], [e]);
      expect(out[1]).toMatchObject({ kind: "replace", replaces: e.transactionId });
      expect(out[0]!.kind).not.toBe("duplicate");
    }
  });

  it("IMP-05@main-flows FR 12: a completed row takes no «в обробці» one that a completed row replaced already", () => {
    const old = recordedIn(EUR("-5.00"), { bankStatus: "processing", merged: true });
    expect(planFilled([filled(USD("-5.00"))], [old])[0]!.kind).not.toBe("duplicate");
    expect(planFilled([filled(USD("-5.00"), { bankStatus: "processing" })], [old])[0]).toMatchObject({
      kind: "duplicate",
      of: old.transactionId,
    });
  });

  it("IMP-05@main-flows FR 12: a held row leaves the manual transaction to the other row of the amount", () => {
    const e = recordedIn(EUR("-5.00"), { bankStatus: "processing" });
    const manual = tx({ amount: USD("-5.00"), date: "2026-03-17", source: "manual", importBatchId: null });
    const held = filled(USD("-5.00"));
    const other = row({ amount: USD("-5.00"), date: "2026-03-17", description: "Кава" });
    const out = planFilled([held, other], [e, manual]);
    expect(out[0]).toMatchObject({ kind: "duplicate", of: e.transactionId });
    expect(out[1]).toMatchObject({ kind: "merge", with: manual.transactionId });
  });

  it("IMP-05@main-flows FR 12, AC13: a recorded one merged by hand holds its own row, after the shown ones", () => {
    const merged = recordedIn(EUR("-5.00"), { merged: true, hidden: true });
    const kept = recordedIn(EUR("-5.00"));
    const ids = (rows: number) =>
      planFilled(
        Array.from({ length: rows }, () => filled(USD("-5.00"))),
        [merged, kept],
      ).map((o) => (o.kind === "duplicate" ? o.of : o.kind));
    expect(ids(1)).toEqual([kept.transactionId]);
    expect(ids(2)).toEqual([kept.transactionId, merged.transactionId]);
  });

  it("IMP-05@main-flows FR 12, AC13: of two operations of one day and text the recorded one is held, not the new one above it", () => {
    const e = recordedIn(EUR("-5.00"));
    const out = planFilled([filled(USD("-3.00")), filled(USD("-5.00"))], [e]);
    expect(out[1]).toMatchObject({ kind: "duplicate", of: e.transactionId });
    expect(out[0]!.kind).not.toBe("duplicate");
    // Another column of the same currency: the printed balance after the operation tells them apart.
    const printed = recordedIn(EUR("-5.00"), { balanceAfter: EUR("95.00") });
    const other = planFilled(
      [filled(EUR("-6.00"), { balance: EUR("89.00") }), filled(EUR("-10.00"), { balance: EUR("95.00") })],
      [printed],
    );
    expect(other[1]).toMatchObject({ kind: "duplicate", of: printed.transactionId });
    expect(other[0]!.kind).not.toBe("duplicate");
  });

  it("IMP-05@main-flows FR 12, AC13 (sec2530): one recorded as «в обробці» or merged is a recorded operation too, whatever the row's status now", () => {
    for (const over of [
      { status: "pending" as const },
      { bankStatus: "processing" as const },
      { merged: true, hidden: true },
    ])
      for (const now of [{}, { bankStatus: "processing" as const }]) {
        const e = recordedIn(EUR("-5.00"), over);
        const [out] = planFilled([filled(USD("-5.00"), now)], [e]);
        expect(out).toMatchObject({ kind: "duplicate", of: e.transactionId });
      }
  });

  it("IMP-05@main-flows FR 12 (sec2530): a completed row of about the same amount still replaces the «в обробці» one (FR 6), of another amount or direction it repeats it", () => {
    const e = recordedIn(EUR("-100.00"), { bankStatus: "processing" });
    expect(planFilled([filled(EUR("-100.20"))], [e])[0]).toMatchObject({
      kind: "replace",
      replaces: e.transactionId,
    });
    for (const amount of [EUR("-200.00"), EUR("100.00")])
      expect(planFilled([filled(amount)], [e])[0]).toMatchObject({ kind: "duplicate", of: e.transactionId });
  });

  it("IMP-05@main-flows FR 12 (sec2530): a replaced «в обробці» one and its replacement are one operation — a second completed row is written", () => {
    const replaced = recordedIn(EUR("-5.00"), { bankStatus: "processing", merged: true, hidden: true });
    const posted = recordedIn(EUR("-5.00"));
    const out = planFilled([filled(USD("-5.00")), filled(USD("-5.00"))], [replaced, posted]);
    expect(out[0]).toMatchObject({ kind: "duplicate", of: posted.transactionId });
    expect(out[1]!.kind).not.toBe("duplicate");
  });

  it("IMP-05@main-flows FR 12 (sec2530): the identifier names a «в обробці» one whose text the bank has changed since", () => {
    const e = recordedIn(EUR("-5.00"), {
      operationKey: "op-4",
      bankStatus: "processing",
      description: "HOLD",
    });
    expect(planFilled([filled(USD("-5.00"), { operationKey: "op-4" })], [e])[0]).toMatchObject({
      kind: "duplicate",
      of: e.transactionId,
    });
  });

  it("IMP-05@main-flows FR 12 (sec2530): each recorded one holds one row, a posted one before a «в обробці» one; the same amount with another balance is another operation", () => {
    const named = recordedIn(EUR("-5.00"), { operationKey: "op-1" });
    const plain = recordedIn(EUR("-5.00"));
    const rows = ["op-2", "op-3"].map((operationKey) => filled(USD("-5.00"), { operationKey }));
    const out = planFilled(rows, [named, plain]);
    expect(out[0]).toMatchObject({ kind: "duplicate", of: plain.transactionId });
    expect(out[1]!.kind).not.toBe("duplicate");

    const processing = recordedIn(EUR("-5.00"), { bankStatus: "processing" });
    const posted = recordedIn(EUR("-5.00"));
    expect(planFilled([filled(USD("-5.00"))], [processing, posted])[0]).toMatchObject({
      kind: "duplicate",
      of: posted.transactionId,
    });

    const before = recordedIn(EUR("-5.00"), { balanceAfter: EUR("100.00") });
    expect(kinds(planFilled([filled(EUR("-5.00"), { balance: EUR("90.00") })], [before]))).not.toContain(
      "duplicate",
    );
  });

  it("IMP-05@main-flows FR 12 (sec2530): many rows of one identifier stay within the plan's work bound", () => {
    const same = { operationKey: "op-9" };
    const existing = Array.from({ length: 1_100 }, () => recordedIn(EUR("-5.00"), same));
    const rows = Array.from({ length: 1_100 }, () => filled(USD("-5.00"), same));
    expect(() => planFilled(rows, existing)).toThrow(PlanTooLargeError);
  });

  it("IMP-05@main-flows FR 12: the bank's values are compared — corrected by hand, typed or legacy text, an empty text", () => {
    const corrected = recordedIn(EUR("-9.00"), { bankAmount: EUR("-5.00") });
    expect(planFilled([filled(USD("-5.00"))], [corrected])[0]).toMatchObject({ kind: "duplicate" });
    const e = recordedIn(EUR("-5.00"));
    const typed = filled(USD("-5.00"), {
      description: "Інше",
      asRead: { date: day.date, amount: USD("-5.00"), description: "Книга" },
    });
    expect(planFilled([typed], [e])[0]).toMatchObject({ kind: "duplicate", of: e.transactionId });
    const joined = filled(USD("-5.00"), { description: "Книга Київ", legacyDescription: "Книга" });
    expect(planFilled([joined], [e])[0]).toMatchObject({ kind: "duplicate", of: e.transactionId });
    const silent = recordedIn(EUR("-5.00"), { description: null });
    expect(planFilled([filled(USD("-5.00"), { description: null })], [silent])[0]).toMatchObject({
      kind: "duplicate",
    });
    expect(kinds(planFilled([filled(USD("-5.00"))], [silent]))).not.toContain("duplicate");
  });

  it("IMP-05@main-flows FR 12: two bank identifiers are two operations; the same identifier names its transaction", () => {
    const other = recordedIn(EUR("-5.00"), { operationKey: "op-1" });
    expect(kinds(planFilled([filled(USD("-5.00"), { operationKey: "op-2" })], [other]))).not.toContain(
      "duplicate",
    );
    const first = recordedIn(EUR("-5.00"));
    const named = recordedIn(EUR("-5.00"), { operationKey: "op-3", date: day.date });
    const [out] = planFilled([filled(EUR("-6.00"), { operationKey: "op-3" })], [first, named]);
    expect(out).toMatchObject({ kind: "duplicate", of: named.transactionId });
    expect(out).not.toHaveProperty("doubtful");
  });

  it("IMP-05@main-flows FR 12: many identical texts with identifiers of their own are planned, none held", () => {
    const existing = Array.from({ length: 1_000 }, () =>
      recordedIn(EUR("-5.00"), { operationKey: `op-${nextTx}` }),
    );
    const rows = Array.from({ length: 1_000 }, (_, i) => filled(USD("-5.00"), { operationKey: `new-${i}` }));
    expect(kinds(planFilled(rows, existing))).not.toContain("duplicate");
  });

  it("IMP-05@main-flows FR 12: many rows the key left apart by their balance stay within the plan's work bound", () => {
    const side = (i: number) => ({ balanceAfter: EUR(`${i}.00`) });
    const existing = Array.from({ length: 1_500 }, (_, i) => recordedIn(EUR("-5.00"), side(i + 1)));
    const rows = Array.from({ length: 1_500 }, (_, i) =>
      filled(EUR("-5.00"), { balance: EUR(`${i + 5_000}.00`) }),
    );
    expect(() => planFilled(rows, existing)).toThrow(PlanTooLargeError);
  });

  it("IMP-05@main-flows FR 12 (sec2530): the scan of the recorded ones is counted by itself, whatever the later steps read", () => {
    const over = (i: number) => ({ balanceAfter: EUR(`${i}.00`), hidden: true });
    const existing = Array.from({ length: 1_500 }, (_, i) => recordedIn(EUR("-5.00"), over(i + 1)));
    const rows = Array.from({ length: 1_500 }, (_, i) =>
      filled(EUR("-5.00"), { balance: EUR(`${i + 5_000}.00`) }),
    );
    expect(() => planFilled(rows, existing)).toThrow(PlanTooLargeError);
  });

  it("IMP-05@main-flows FR 12 (sec2530): a «в обробці» one of a chosen batch holds filled rows only, none that replaces another one or has its duplicate already", () => {
    const waiting = () => recordedIn(EUR("-5.00"), { bankStatus: "processing" });
    // An ordinary row of the same day and text is another operation.
    expect(kinds(planFilled([row({ amount: USD("-90.00"), ...day })], [waiting()]))).toEqual(["import"]);
    // The row that replaces its own «в обробці» one (FR 6) keeps doing so.
    const own = tx({ amount: USD("-5.00"), date: day.date, description: "KNYHA", bankStatus: "processing" });
    expect(planFilled([filled(USD("-5.00"))], [waiting(), own])[0]).toMatchObject({
      kind: "replace",
      replaces: own.transactionId,
    });
    // A key match with a manual one keeps its link (FR 5), though its identifier names the «в обробці» one.
    const manual = tx({ amount: USD("-5.00"), ...day, source: "manual", importBatchId: null });
    const named = recordedIn(EUR("-5.00"), { bankStatus: "processing", operationKey: "op-9" });
    expect(planFilled([filled(USD("-5.00"), { operationKey: "op-9" })], [manual, named])[0]).toMatchObject({
      kind: "duplicate",
      of: manual.transactionId,
      merge: true,
    });
  });
});
