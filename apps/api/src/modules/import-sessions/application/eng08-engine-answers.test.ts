// ENG-08@engine FR 6, FR 7, FR 13: laying a new answer over the kept ones, and telling the change. All invented.
import { describe, expect, it } from "vitest";

import { TABLE_ANSWER_KEYS, type EngineAnswers, type EngineTableAnswers } from "../../file-parsers/index.ts";
import {
  ANSWERS_MAX_BYTES,
  AnswersRefused,
  answersPlain,
  auditedAnswers,
  engineAnswersPurpose,
  withAnswer,
  without,
} from "./engine-answers.ts";

const OWNER = "00000000-0000-4000-8000-000000000009";
const FULL: EngineTableAnswers = {
  moneyOrDebt: "money",
  roles: { amount: 2, balance: 3 },
  number: "comma",
  states: [{ value: "done", meaning: "executed" as never }],
  recordClasses: [{ record: 7, value: "operation" }],
  dateOrder: "dmy" as never,
  year: 2026,
  primaryDate: 0,
  currency: { kind: "one", code: "EUR" },
  debited: [{ record: 4, value: "10.50" }],
  direction: [{ field: "table", value: "as-marked" }],
  feeIncluded: true,
};
const STORED: EngineAnswers = {
  encoding: "utf-8",
  delimiter: ";",
  oldYear: 2019,
  accounts: { split: "one", owners: { "0": OWNER } },
  tables: { "1": FULL, "20": FULL },
};

/** The fields of table 1 gone from the answers. */
const gone = (answers: EngineAnswers) =>
  TABLE_ANSWER_KEYS.filter((key) => answers.tables?.["1"]?.[key] === undefined);
const change = (set: EngineTableAnswers) => withAnswer(STORED, { set: { tables: { "1": set } } });

describe("ENG-08@engine FR 7: a new answer and the ones that depend on it", () => {
  it.each([
    ["roles", { roles: { amount: 4, balance: 3 } }, ["number", "debited", "direction", "feeIncluded"]],
    ["moneyOrDebt", { moneyOrDebt: "debt" }, ["direction"]],
    ["primaryDate", { primaryDate: 1 }, ["dateOrder", "year"]],
    ["dateOrder", { dateOrder: "mdy" }, ["year"]],
    ["currency", { currency: { kind: "one", code: "UAH" } }, ["debited"]],
    ["number", { number: "dot" }, []],
    ["year", { year: 2025 }, []],
    ["feeIncluded", { feeIncluded: false }, []],
    ["states", { states: [{ value: "done", meaning: "cancelled" }] }, []],
    ["recordClasses", { recordClasses: [{ record: 7, value: "summary" }] }, []],
    ["debited", { debited: [{ record: 4, value: "11.00" }] }, []],
    ["direction", { direction: [{ field: "table", value: "reversed" }] }, []],
  ])("ENG-08@engine FR 7: %s reopens what depends on it and nothing else", (_name, set, dependents) => {
    const made = change(set as EngineTableAnswers);
    expect(gone(made.answers)).toEqual(
      TABLE_ANSWER_KEYS.filter((key) => (dependents as readonly string[]).includes(key)),
    );
    expect(made.reopened.map(({ field }) => field).sort()).toEqual([...dependents].sort());
    expect(made.reopened.every(({ table }) => table === 1)).toBe(true);
    // Another table's answers and the file's stay (AC: two tables).
    expect(made.answers.tables!["20"]).toEqual(FULL);
    expect(made.answers).toMatchObject({ encoding: "utf-8", delimiter: ";", accounts: { split: "one" } });
  });

  it.each(["encoding", "delimiter"] as const)(
    "ENG-08@engine FR 7: another %s reopens every table's answers and the accounts",
    (key) => {
      const made = withAnswer(STORED, { set: { [key]: key === "encoding" ? "windows-1251" : "," } });
      expect(made.answers).toEqual({
        ...{ encoding: "utf-8", delimiter: ";", oldYear: 2019 },
        [key]: key === "encoding" ? "windows-1251" : ",",
      });
      expect(made.reopened).toHaveLength(2 * TABLE_ANSWER_KEYS.length + 2);
    },
  );

  it("ENG-08@engine FR 7: the number of accounts reopens their owners alone", () => {
    const made = withAnswer(STORED, { set: { accounts: { split: "several" } } });
    expect(made.reopened).toEqual([{ table: null, field: "owners" }]);
    expect(made.answers.accounts).toEqual({ split: "several" });
    expect(made.answers.tables).toEqual(STORED.tables);
  });

  it("ENG-08@engine FR 7: repeating a kept value changes nothing and reopens nothing", () => {
    for (const set of [STORED, { tables: { "1": { roles: { balance: 3, amount: 2 } } } }, {}]) {
      const made = withAnswer(STORED, { set: set as EngineAnswers });
      expect(made.answers).toEqual(STORED);
      expect(made.reopened).toEqual([]);
    }
  });

  it("ENG-08@engine FR 7: an earlier answer given back beside a new one does not carry over to it", () => {
    const made = change({ ...FULL, roles: { amount: 4, balance: 3 } });
    expect(gone(made.answers)).toEqual(["number", "debited", "direction", "feeIncluded"]);
  });

  it("ENG-08@engine FR 7: a dependent answered anew in the same change stays, with its new items only", () => {
    const made = change({
      currency: { kind: "one", code: "UAH" },
      debited: [
        { record: 4, value: "10.50" },
        { record: 5, value: "3.00" },
      ],
    });
    expect(made.answers.tables!["1"]!.debited).toEqual([{ record: 5, value: "3.00" }]);
    expect(made.reopened).toEqual([]);
  });

  it("ENG-08@engine FR 6: lists are merged by what names an item", () => {
    const made = change({
      states: [{ value: "held", meaning: "pending" as never }],
      direction: [
        { field: "type", type: "cash", value: "out" },
        { field: "row", row: 3, value: "in" },
      ] as never,
      debited: [{ record: 4, value: "12.00" }],
    });
    const own = made.answers.tables!["1"]!;
    expect(own.states).toHaveLength(2);
    expect(own.direction).toHaveLength(3);
    expect(own.debited).toEqual([{ record: 4, value: "12.00" }]);
    const owners = withAnswer(STORED, { set: { accounts: { owners: { "1": "skip" } } } });
    expect(owners.answers.accounts!.owners).toEqual({ "0": OWNER, "1": "skip" });
  });

  it("ENG-08@engine FR 7: a cleared answer is gone, with what depended on it", () => {
    const made = withAnswer(STORED, { clear: [{ table: 1, field: "primaryDate" }] });
    expect(gone(made.answers)).toEqual(["dateOrder", "year", "primaryDate"]);
    expect(made.reopened.map(({ field }) => field)).toEqual(["dateOrder", "year"]);
    const nothing = withAnswer(STORED, { clear: [{ table: 5, field: "roles" }] });
    expect(nothing).toEqual({ answers: STORED, reopened: [] });
  });

  it("ENG-08@engine FR 7: a refused answer is taken out whole, an unknown table with all of its own", () => {
    const made = without(STORED, [
      { table: 1, field: "states" },
      { table: 20, field: "tables" },
      { table: null, field: "oldYear" },
      { table: 3, field: "roles" },
    ]);
    expect(made.answers.tables!["20"]).toBeUndefined();
    expect(made.answers.tables!["1"]!.states).toBeUndefined();
    expect(made.answers.oldYear).toBeUndefined();
    expect(made.dropped).toHaveLength(TABLE_ANSWER_KEYS.length + 2);
  });

  it("ENG-08@engine FR 6: answers longer than their bound are refused, never cut", () => {
    const sized = (length: number) => ({ encoding: "x".repeat(length) });
    const bare = answersPlain(sized(0)).length;
    expect(answersPlain(sized(ANSWERS_MAX_BYTES - bare))).toHaveLength(ANSWERS_MAX_BYTES);
    expect(() => answersPlain(sized(ANSWERS_MAX_BYTES - bare + 1))).toThrow(AnswersRefused);
  });

  it("the answers are sealed for the file of the batch, not for a parse", () => {
    expect(engineAnswersPurpose(OWNER)).toBe("engine-answers:00000000000040008000000000000009");
  });
});

describe("ENG-08@engine FR 13: what the audit is told of a change", () => {
  const SECRET = "UA213223130000026007233566001";
  const CARD = "4111111111111111";

  it("ENG-08@engine FR 13: fields, columns, codes and counts; no word, sum or number of the file", () => {
    const secret: EngineAnswers = {
      encoding: CARD,
      delimiter: SECRET,
      oldYear: Number(CARD),
      accounts: { split: SECRET as never, owners: { "0": SECRET, "1": OWNER } },
      tables: {
        "1": {
          moneyOrDebt: SECRET as never,
          roles: { amount: Number(CARD), balance: null },
          number: SECRET as never,
          states: [{ value: SECRET, meaning: CARD as never }],
          recordClasses: [{ record: 1, value: SECRET }],
          dateOrder: SECRET as never,
          year: Number(CARD),
          primaryDate: Number(CARD),
          currency: { kind: "one", code: SECRET },
          debited: [{ record: 1, value: "7777.77" }],
          direction: [{ field: "type", type: SECRET, value: CARD as never }] as never,
          feeIncluded: SECRET as never,
        },
      },
    };
    const told = JSON.stringify([
      ...auditedAnswers({}, secret, []),
      ...auditedAnswers(secret, {}, [{ table: 1, field: "states" }]),
    ]);
    for (const word of [SECRET, CARD, "233566001", "7777", "411111"]) expect(told).not.toContain(word);
  });

  it.each([
    ["states", "meaning", "value"],
    ["recordClasses", "value", "record"],
  ])("ENG-08@engine FR 13: two %s that swap their codes are told as changed", (field, code, id) => {
    const [one, two] = field === "states" ? ["passed", "void"] : ["total", "operation"];
    const own = (a: string, b: string) => ({
      tables: {
        "1": {
          [field]: [
            { [id]: 1, [code]: a },
            { [id]: 2, [code]: b },
          ],
        },
      },
    });
    const [told] = auditedAnswers(own(one!, two!), own(two!, one!), []);
    expect(told!.after).toBe(`${told!.before};changed=2`);
  });

  it("ENG-08@engine FR 13: owners past the eighth are counted, a change of one of them too", () => {
    const owners = (last: string) => ({
      accounts: {
        owners: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [i, i < 8 ? OWNER : last])),
      },
    });
    const [told] = auditedAnswers(owners(OWNER), owners("skip"), []);
    expect(told!.before).toMatch(/,more=1$/);
    expect(told!.after).toBe(`${told!.before};changed=1`);
  });

  it("ENG-08@engine AC16: «порядок дати» before and after, and nothing else of the reading", () => {
    const after = change({ dateOrder: "mdy" as never });
    expect(auditedAnswers(STORED, after.answers, after.reopened)).toEqual([
      { field: "files.answers.t1.dateOrder", before: "dmy", after: "mdy" },
      { field: "files.answers.t1.year", before: "2026", after: "reopened" },
    ]);
  });

  it("ENG-08@engine FR 13: unchanged answers are not told; a long list of changes is cut with its count", () => {
    expect(auditedAnswers(STORED, STORED, [])).toEqual([]);
    const tables = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [String(i), FULL]));
    const told = auditedAnswers({}, { tables }, []);
    expect(told).toHaveLength(200);
    expect(told.at(-1)).toEqual({ field: "files.answers.more", before: null, after: "161" });
  });
});
