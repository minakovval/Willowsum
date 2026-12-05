import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { MANUAL_FIELDS, manualFieldList, withManualEdit } from "./manual-fields.ts";
import type { StoredTransaction } from "./stored.ts";

/** NFR-05@PoC v2 FR 7 (the imported-records part): the module records which fields of an imported row a person changed. */
const imported: StoredTransaction = {
  id: "t1",
  accountId: "a1",
  subaccountId: "s1",
  amount: Money.of("-12.50", "EUR"),
  date: "2026-10-10",
  counterparty: "SYNTH CAFE",
  description: "SYNTH CAFE *0001",
  status: "pending",
  source: "imported",
  hidden: false,
  split: null,
  transfer: null,
  mergedInto: null,
  note: null,
  tagIds: [],
  oneOff: false,
  review: null,
  version: 1,
  createdAt: "2026-10-10T10:00:00Z",
};

describe("NFR-05@PoC v2 FR 7: the list of fields changed by hand", () => {
  it("NFR-05@PoC v2 FR 7: a person's change of an imported row adds the fields it changes, in a fixed order, each once", () => {
    const first = withManualEdit(imported, {
      ...imported,
      description: "Кава з колегою",
      note: "синтетична",
    });
    expect(first.manualFields).toEqual(["description", "note"]);
    const second = withManualEdit(
      { ...imported, ...first },
      { ...first, counterparty: "Кав'ярня", note: "інша" },
    );
    expect(second.manualFields).toEqual(["counterparty", "description", "note"]);
  });

  it("NFR-05@PoC v2 FR 7: the split counts only as the caller names it; account, amount, date, status, tags, oneOff by comparison", () => {
    const next = withManualEdit(
      imported,
      {
        ...imported,
        subaccountId: "s2",
        amount: Money.of("-13.00", "EUR"),
        date: "2026-10-11",
        status: "posted",
        tagIds: ["tag1"],
        oneOff: true,
      },
      ["split"],
    );
    expect(next.manualFields).toEqual(["account", "amount", "date", "status", "tags", "oneOff", "split"]);
  });

  it("NFR-05@PoC v2 FR 7: a manual row, or a write that changes nothing, keeps the stored list as it is", () => {
    const manual = { ...imported, source: "manual" as const };
    expect(withManualEdit(manual, { ...manual, note: "x" }).manualFields).toBeUndefined();
    const same = withManualEdit({ ...imported, manualFields: ["note"] }, { ...imported, version: 2 });
    expect(same.manualFields).toBeUndefined();
  });

  it("NFR-05@PoC v2 FR 7: the list is bounded to the known names (ARC-05) — unknown names are dropped", () => {
    expect(manualFieldList(["split", "evil", "note", "note", ...MANUAL_FIELDS])).toEqual([...MANUAL_FIELDS]);
    expect(manualFieldList(["evil"])).toEqual([]);
  });
});
