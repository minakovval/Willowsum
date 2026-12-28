import { describe, expect, it } from "vitest";
import {
  AccountFormatError,
  changeField,
  contentOf,
  describeField,
  type AccountFormat,
  type FileTable,
} from "./account-format.ts";

const look = { type: null, dateOrder: null, decimalMark: null, signNotation: null } as const;
const table: FileTable = {
  headed: true,
  columns: ["Дата", "Сума", "Стан"].map((header) => ({ header, look })),
};
const saved: AccountFormat = contentOf({
  table,
  fields: {
    dateOrder: { ground: "proof", value: "dmy", columns: [1] },
    states: {
      ground: "person",
      value: [
        { value: "Completed", meaning: "passed" },
        { value: "Declined", meaning: "void" },
      ],
      columns: [3],
    },
  },
});

describe("ENG-09 requirement FR-13: a field changed by a person", () => {
  it("ENG-09 requirement FR-13: the new value gets the ground «person», the other fields stay", () => {
    const next = changeField(saved, "dateOrder", { value: "mdy", columns: [1] });
    expect(next?.fields.dateOrder).toEqual({ ground: "person", value: "mdy", columns: [1] });
    expect(next?.fields.states).toEqual(saved.fields.states);
    expect(next?.columns).toEqual(saved.columns);
  });

  it("ENG-09 requirement FR-12 and FR-13: a field may be set to «not told apart», or be added", () => {
    expect(changeField(saved, "dateOrder", { undistinguished: true })?.fields.dateOrder).toEqual({
      undistinguished: true,
    });
    expect(changeField(saved, "fee", { value: "none", columns: [] })?.fields.fee).toMatchObject({
      ground: "person",
    });
  });

  it("ENG-09 requirement FR-13: the same value, however ordered, is no change", () => {
    expect(changeField(saved, "dateOrder", { value: "dmy", columns: [1] })).toBeNull();
    const states = [
      { value: "Declined", meaning: "void" },
      { value: "Completed", meaning: "passed" },
    ];
    expect(changeField(saved, "states", { value: states, columns: [3] })).toBeNull();
  });

  it("ENG-09 requirement FR-13: a column the format has not, a wrong or an unsafe value is refused", () => {
    const refused = [
      () => changeField(saved, "dateOrder", { value: "mdy", columns: [4] }),
      () => changeField(saved, "dateOrder", { value: "mdy", columns: [1, 1] }),
      () => changeField(saved, "dateOrder", { value: "ydm", columns: [1] }),
      () => changeField(saved, "dateOrder", { value: undefined, columns: [1] }),
      () => changeField(saved, "roles", { value: ["date", "amount"], columns: [1] }),
      () =>
        changeField(saved, "states", {
          value: [{ value: "4111 1111 1111 1111", meaning: "void" }],
          columns: [3],
        }),
      () =>
        changeField(saved, "states", {
          value: [
            { value: "Done", meaning: "void" },
            { value: "Done", meaning: "passed" },
          ],
          columns: [3],
        }),
    ];
    for (const change of refused) expect(change).toThrow(AccountFormatError);
  });
});

describe("ENG-09 requirement FR-14: a field as the audit log holds it", () => {
  it("ENG-09 requirement FR-14: columns by number, state words only counted", () => {
    expect(describeField(saved.fields.states)).toBe(
      '{"ground":"person","value":{"passed":1,"void":1},"columns":[3]}',
    );
    expect(describeField(saved.fields.dateOrder)).toBe('{"ground":"proof","value":"dmy","columns":[1]}');
    expect(describeField({ undistinguished: true })).toBe('{"undistinguished":true}');
    expect(describeField(undefined)).toBeNull();
  });

  it("ENG-09 requirement FR-14: type words only counted by side; a long list is cut to counts", () => {
    expect(
      describeField({
        ground: "person",
        value: {
          rule: "type",
          types: [
            { value: "Списання", side: "out" },
            { value: "Зарахування", side: "in" },
          ],
        },
        columns: [2],
      }),
    ).toBe('{"ground":"person","value":{"rule":"type","in":1,"out":1},"columns":[2]}');
    const columns = Array.from({ length: 500 }, (_, i) => i + 1);
    const long = describeField({
      ground: "person",
      value: columns.map(() => "description" as const),
      columns,
    })!;
    expect(long.length).toBeLessThanOrEqual(1000);
    expect(long).toBe('{"ground":"person","value":{"description":500},"columns":500}');
  });
});
