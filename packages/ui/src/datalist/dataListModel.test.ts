import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  applyDataListState,
  defaultHidden,
  EMPTY_DATA_LIST_STATE,
  nextSort,
  reconcileState,
  sameState,
  type DataListField,
  type DataListRecord,
} from "./dataListModel.ts";

const fields: DataListField[] = [
  { key: "name", label: "Назва", sortable: true, required: true },
  { key: "kind", label: "Вид", filter: [{ value: "loan", label: "Кредит" }] },
  { key: "note", label: "Нотатка", optional: true },
];
const rec = (id: string, values: DataListRecord["values"]): DataListRecord => ({
  id,
  label: id,
  values,
  cells: {},
  card: { title: id },
});

describe("DAT-01@accounts model", () => {
  it("DAT-01@accounts FR 4: the count of «Фільтри · N» is the number of filters that hold a value", () => {
    expect(activeFilterCount({ ...EMPTY_DATA_LIST_STATE, filters: { kind: ["loan"], x: [] } })).toBe(1);
    expect(activeFilterCount(EMPTY_DATA_LIST_STATE)).toBe(0);
  });

  it("DAT-01@accounts FR 4: a filter keeps the matching records and the sort puts empty values last in both directions", () => {
    const rows = [
      rec("b", { kind: "loan", name: "b" }),
      rec("a", { kind: "card", name: "a" }),
      rec("n", { kind: "loan", name: null }),
    ];
    const s = { ...EMPTY_DATA_LIST_STATE, filters: { kind: ["loan"] } };
    expect(applyDataListState(rows, s).map((r) => r.id)).toEqual(["b", "n"]);
    const asc = applyDataListState(rows, {
      ...EMPTY_DATA_LIST_STATE,
      sort: { key: "name", direction: "asc" },
    });
    const desc = applyDataListState(rows, {
      ...EMPTY_DATA_LIST_STATE,
      sort: { key: "name", direction: "desc" },
    });
    expect(asc.map((r) => r.id)).toEqual(["a", "b", "n"]);
    expect(desc.map((r) => r.id)).toEqual(["b", "a", "n"]);
    expect(
      applyDataListState([rec("x", { n: 2 }), rec("y", { n: 10 })], {
        ...EMPTY_DATA_LIST_STATE,
        sort: { key: "n", direction: "desc" },
      }).map((r) => r.id),
    ).toEqual(["y", "x"]);
  });

  it("DAT-01@accounts FR 4: the sort goes ascending on the first press and descending on the next", () => {
    const a = nextSort(null, "name");
    expect(a).toEqual({ key: "name", direction: "asc" });
    expect(nextSort(a, "name").direction).toBe("desc");
    expect(nextSort(a, "kind").direction).toBe("asc");
  });

  it("DAT-01@accounts FR 11: optional columns are off until the user adds them", () => {
    expect(defaultHidden(fields)).toEqual(["note"]);
  });

  it("DAT-01@accounts FR 7: the state of a view ignores the order of keys and empty filters", () => {
    const a = { ...EMPTY_DATA_LIST_STATE, filters: { kind: ["a", "b"], z: [] }, hidden: ["x", "y"] };
    const b = { ...EMPTY_DATA_LIST_STATE, filters: { kind: ["b", "a"] }, hidden: ["y", "x"] };
    expect(sameState(a, b)).toBe(true);
    expect(sameState(a, { ...b, mode: "table" })).toBe(false);
  });

  it("DAT-01@accounts EC2: a condition on a deleted attribute is switched off, the rest stays", () => {
    const { state, dropped } = reconcileState(
      {
        mode: "table",
        filters: { kind: ["loan"], gone: ["x"] },
        sort: { key: "gone2", direction: "asc" },
        hidden: ["note", "gone3"],
      },
      fields,
    );
    expect(dropped.sort()).toEqual(["gone", "gone2"]);
    expect(state.filters).toEqual({ kind: ["loan"] });
    expect(state.sort).toBeNull();
    expect(state.hidden).toEqual(["note"]);
    expect(state.mode).toBe("table");
  });
});
