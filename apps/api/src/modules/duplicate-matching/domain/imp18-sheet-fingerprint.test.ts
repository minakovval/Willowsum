import { createHash } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  compareSheet,
  fingerprintRows as fingerprintRowsWith,
  parseFingerprint,
  sheetFingerprint as sheetFingerprintWith,
  type KnownSheetRow,
  type SheetRow,
} from "./index.ts";

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const sheetFingerprint = (row: SheetRow, n: number) => sheetFingerprintWith(row, n, sha256Hex);
const fingerprintRows = (rows: readonly SheetRow[]) => fingerprintRowsWith(rows, sha256Hex);

/** IMP-18@main-flows FR 1, FR 2, AC2; IMP-04@main-flows FR 3, AC4, AC8 (the plan of the re-import; the apply step, its defaults chosen in the step and the fingerprint after it are part 2): the table row's fingerprint and the re-import. Synthetic. */
const ACC = "11111111-1111-4111-8111-111111111111";
const UAH = (a: string) => Money.of(a, "UAH");
const coffee: SheetRow = {
  accountId: ACC,
  date: "2025-11-03",
  amount: UAH("-65.00"),
  description: "Кава",
  category: "Кафе",
};
const FP_SHAPE = /^[A-Za-z0-9:_-]{8,200}$/;

const known = (id: string, row: SheetRow, n = 1, extra: Partial<KnownSheetRow> = {}): KnownSheetRow => ({
  transactionId: id,
  accountId: ACC,
  fingerprint: sheetFingerprint(row, n),
  ...extra,
});
const incoming = (row: number, r: SheetRow, n = 1) => ({
  row,
  accountId: ACC,
  fingerprint: sheetFingerprint(r, n),
});

describe("table row fingerprint", () => {
  it("IMP-18@main-flows FR 1: holds hashes and the date, never the text, and fits the stored column", () => {
    const fp = sheetFingerprint(coffee, 1);
    expect(fp).toMatch(FP_SHAPE);
    expect(fp).not.toContain("Кава");
    expect(parseFingerprint(fp)).toMatchObject({ date: "2025-11-03", occurrence: 1 });
    expect(parseFingerprint("garbage")).toBeNull();
  });

  it("IMP-18@main-flows FR 1: the description is compared normalized, the category and the split as written", () => {
    expect(sheetFingerprint({ ...coffee, description: "  КАВА " }, 1)).toBe(sheetFingerprint(coffee, 1));
    expect(sheetFingerprint({ ...coffee, category: "Їжа" }, 1)).not.toBe(sheetFingerprint(coffee, 1));
    const split = {
      ...coffee,
      parts: [
        { category: "Кафе", amount: UAH("-40.00") },
        { category: "Побут", amount: UAH("-25.00") },
      ],
    };
    expect(sheetFingerprint(split, 1)).not.toBe(sheetFingerprint(coffee, 1));
    expect(sheetFingerprint({ ...coffee, amount: Money.of("-65.00", "EUR") }, 1)).not.toBe(
      sheetFingerprint(coffee, 1),
    );
  });

  it("IMP-18@main-flows FR 2: identical rows get the occurrence number in table order", () => {
    const [a, b, c] = fingerprintRows([coffee, coffee, { ...coffee, date: "2025-11-04" }]);
    expect(parseFingerprint(a!)?.occurrence).toBe(1);
    expect(parseFingerprint(b!)?.occurrence).toBe(2);
    expect(parseFingerprint(c!)?.occurrence).toBe(1);
    expect(sheetFingerprint(coffee, 2)).toBe(b);
    expect(() => sheetFingerprint(coffee, 0)).toThrow(RangeError);
  });

  it("plan of a re-import (apply is part 2): a row merged with a statement row is «без змін» on the second import of the same table", () => {
    // The merge never changes the fingerprint, so the table's row finds its transaction again.
    const result = compareSheet([incoming(1, coffee)], [known("t1", coffee, 1, { hasStatement: true })]);
    expect(result.rows).toEqual([{ row: 1, kind: "unchanged", of: "t1" }]);
    expect(result.counts).toMatchObject({ unchanged: 1, new: 0, missing: 0 });
  });

  it("IMP-18@main-flows AC2: two identical rows imported are both «без змін» again", () => {
    const result = compareSheet(
      [incoming(1, coffee, 1), incoming(2, coffee, 2)],
      [known("t1", coffee, 1), known("t2", coffee, 2)],
    );
    expect(result.rows.map((r) => r.kind)).toEqual(["unchanged", "unchanged"]);
    expect(new Set(result.rows.map((r) => (r.kind === "unchanged" ? r.of : "")))).toEqual(
      new Set(["t1", "t2"]),
    );
  });
});

describe("re-import of a table", () => {
  const cafe: SheetRow = {
    ...coffee,
    description: "Кафе Львівська",
    date: "2025-11-07",
    amount: UAH("-180.00"),
  };

  it("IMP-04@main-flows AC4: the pills count all, changed, new, missing and unchanged rows", () => {
    // The shape of 2 843 / 214 / 6 / 1 at a smaller scale: every group is non-empty.
    const base = (i: number): SheetRow => ({
      ...coffee,
      description: `Row ${i}`,
      amount: UAH(`-${i + 1}.00`),
    });
    const old = Array.from({ length: 30 }, (_, i) => known(`t${i}`, base(i)));
    const next = [
      ...Array.from({ length: 20 }, (_, i) => incoming(i + 1, base(i))),
      ...Array.from({ length: 3 }, (_, i) =>
        incoming(21 + i, { ...base(20 + i), amount: UAH(`-${900 + i}.00`) }),
      ),
      ...Array.from({ length: 6 }, (_, i) => incoming(24 + i, { ...base(100 + i), description: `New ${i}` })),
    ];
    const r = compareSheet(next, old);
    expect(r.counts).toEqual({ all: 36, changed: 3, new: 6, missing: 7, unchanged: 20 });
    expect(r.counts.all).toBe(r.counts.changed + r.counts.new + r.counts.missing + r.counts.unchanged);
  });

  it("IMP-04@main-flows AC8: one changed field with a single candidate is «Змінені»; two changed fields are «Новий» and the old one «Зниклий»", () => {
    const one = compareSheet([incoming(1, { ...cafe, amount: UAH("-185.00") })], [known("t1", cafe)]);
    expect(one.rows[0]).toMatchObject({ kind: "changed", of: "t1", field: "amount" });
    const two = compareSheet(
      [incoming(1, { ...cafe, amount: UAH("-185.00"), description: "Інше" })],
      [known("t1", cafe)],
    );
    expect(two.rows[0]).toEqual({ row: 1, kind: "new" });
    expect(two.missing).toEqual([{ transactionId: "t1", decision: "keep" }]);
  });

  it("IMP-04@main-flows FR 3: a date change is «Змінені» up to 3 days and «Новий» at 4 days", () => {
    const at = (date: string) =>
      compareSheet([incoming(1, { ...cafe, date })], [known("t1", cafe)]).rows[0]!.kind;
    expect(at("2025-11-10")).toBe("changed");
    expect(at("2025-11-04")).toBe("changed");
    expect(at("2025-11-11")).toBe("new");
    expect(at("2025-11-03")).toBe("new");
  });

  it("IMP-04@main-flows FR 3: several candidates, or a candidate of another account, make the row «Новий»", () => {
    const a = known("t1", { ...cafe, amount: UAH("-181.00") });
    const b = known("t2", { ...cafe, amount: UAH("-182.00") });
    expect(compareSheet([incoming(1, cafe)], [a, b]).rows[0]!.kind).toBe("new");
    const other = { ...a, accountId: "22222222-2222-4222-8222-222222222222" };
    expect(compareSheet([incoming(1, cafe)], [other]).rows[0]!.kind).toBe("new");
  });

  it("IMP-04@main-flows FR 3: one old row claimed by two new rows is claimed by neither", () => {
    const r = compareSheet(
      [incoming(1, { ...cafe, amount: UAH("-185.00") }), incoming(2, { ...cafe, amount: UAH("-190.00") })],
      [known("t1", cafe)],
    );
    expect(r.rows.map((x) => x.kind)).toEqual(["new", "new"]);
    expect(r.counts.missing).toBe(1);
  });

  it("plan of a re-import (apply is part 2): a field changed by hand defaults to «Як є» with «ваша зміна»", () => {
    const rozetka: SheetRow = { ...cafe, description: "Rozetka", category: "Покупки › Техніка" };
    const r = compareSheet(
      [incoming(1, { ...rozetka, category: "Дім › Побут" })],
      [known("t1", rozetka, 1, { manualFields: ["category"] })],
    );
    expect(r.rows[0]).toMatchObject({ kind: "changed", field: "category", take: "as-is", yourChange: true });
  });

  it("plan of a re-import (apply is part 2): a field nobody changed defaults to «З таблиці»", () => {
    const uklon: SheetRow = { ...cafe, description: "Uklon", category: "" };
    const r = compareSheet([incoming(1, { ...uklon, category: "Транспорт › Таксі" })], [known("t1", uklon)]);
    expect(r.rows[0]).toMatchObject({ kind: "changed", field: "category", take: "sheet", yourChange: false });
  });

  it("plan of a re-import (apply is part 2): an amount that came from the bank defaults to «З банку»", () => {
    const apteka: SheetRow = { ...cafe, description: "Apteka", amount: UAH("-312.90") };
    const r = compareSheet(
      [incoming(1, { ...apteka, amount: UAH("-321.90") })],
      [known("t1", apteka, 1, { hasStatement: true })],
    );
    expect(r.rows[0]).toMatchObject({ kind: "changed", field: "amount", take: "bank" });
  });

  it("plan of a re-import (apply is part 2): a row gone from the table is «Зниклий» and stays unless the person chooses otherwise", () => {
    const r = compareSheet([], [known("t1", { ...cafe, description: "Netflix" })]);
    expect(r.missing).toEqual([{ transactionId: "t1", decision: "keep" }]);
    expect(r.counts).toMatchObject({ all: 1, missing: 1 });
  });
});
