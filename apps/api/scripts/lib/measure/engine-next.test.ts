/** ENG-12@engine FR 9, FR 12, FR 13: the adapter of the new engine to the common measure. SYNTHETIC rows. */
import { describe, expect, it } from "vitest";

import {
  parseStatement,
  readEngineFile,
  statementOfEngine,
} from "../../../src/modules/file-parsers/application/index.ts";
import type {
  EngineAnswers,
  EngineOpenField,
  EngineReading,
} from "../../../src/modules/file-parsers/application/index.ts";
import { zlibUnzip } from "../../../src/modules/file-parsers/adapters/excel/unzip.ts";
import { bytesOf, UPLOADED } from "./defect.test-helper.ts";
import {
  balanceOfReading,
  balancesAgreeOf,
  followed,
  merged,
  nextEngine,
  nextReading,
  outcomeOfFields,
} from "./engine-next.ts";
import type { EngineInput } from "./reading.ts";

const INPUT: EngineInput = {
  accountKind: null,
  previousStatement: null,
  memory: null,
  uploadDate: UPLOADED,
};
const csv = (...lines: string[]) => new TextEncoder().encode(lines.join("\n") + "\n");
/** The order of day and month cannot be told; the sums carry their signs. */
const DATES = csv("Date,Description,Amount", "03/04/2026,SAMPLE A,-5.00", "05/06/2026,SAMPLE B,-6.00");

/** The reading and its statement, after the first variant of each question that has one. */
async function parts(bytes: Uint8Array) {
  const old = await parseStatement(new Uint8Array(bytes), {}, { today: UPLOADED });
  const input = { uploadedOn: UPLOADED, country: null, account: null };
  let answers: EngineAnswers = {};
  const read = () => readEngineFile(new Uint8Array(bytes), input, answers, zlibUnzip);
  let reading = read();
  for (let step = 0; step < 4; step++) {
    const next = reading.open.find((f) => f.blocks && f.field !== "owner");
    if (!next?.variants[0]) break;
    answers = merged(answers, next.variants[0].answers);
    reading = read();
  }
  return { reading, statement: statementOfEngine(old, reading, null, true)! };
}

const field = (over: Partial<Record<keyof EngineOpenField, unknown>>) =>
  ({
    field: "amount",
    table: 0,
    block: null,
    blocks: true,
    variants: [{}],
    example: null,
    ...over,
  }) as unknown as EngineOpenField;

describe("ENG-12@engine FR 13: the marks of the new engine cover only what they are about", () => {
  it("ENG-12@engine FR 13: an open field or a mark of an unknown code stops the measure", async () => {
    const { reading, statement } = await parts(DATES);
    const added = { ...reading, open: [...reading.open, field({ field: "new-kind" })] };
    expect(() => nextReading(added, statement)).toThrow("new-kind");
    const marked = {
      ...reading,
      report: [{ ...reading.report[0]!, marks: ["new-mark"] }],
    } as unknown as EngineReading;
    expect(() => nextReading(marked, statement)).toThrow("new-mark");
  });

  it("ENG-12@engine FR 13: an open field covers its own property on the rows of its table", async () => {
    const { reading, statement } = await parts(DATES);
    const table = reading.tables[0]!.firstRecord;
    const covered = (...open: EngineOpenField[]) =>
      nextReading({ ...reading, open }, statement).operations[0]!.covers;
    const without = covered();
    const added = (name: string, over = {}) =>
      covered(field({ field: name, table, ...over })).filter((p) => !without.includes(p));
    expect(without).not.toContain("date");
    expect(added("date-order")).toEqual(["date"]);
    expect(added("balance")).toEqual([]);
    // Another line's question.
    expect(added("record-class", { example: -1 })).toEqual([]);
  });

  it("ENG-12@engine FR 13: a question that left its table with no operation covers only the missing rows", async () => {
    const { reading, statement } = await parts(DATES);
    const elsewhere = { ...reading, open: [field({ field: "date-order", table: 999 })] };
    expect(nextReading(elsewhere, statement).covers).toEqual(["missing"]);
  });

  it("ENG-12@engine FR 13: a mark on a kept operation covers no lost row", async () => {
    const { reading, statement } = await parts(DATES);
    const tables = reading.tables.map((t) => ({
      ...t,
      operations: t.operations.map((o) => ({ ...o, marks: ["possible-total"] })),
    })) as unknown as EngineReading["tables"];
    expect(nextReading({ ...reading, tables }, statement).covers).not.toContain("missing");
  });
});

describe("ENG-12@engine FR 12: the outcome counts the questions of the card", () => {
  it("ENG-12@engine FR 12: none, one tap, several; no variant is rules; the owner is no tap", () => {
    expect(outcomeOfFields([], false)).toBe("none");
    expect(outcomeOfFields([field({ field: "owner" }), field({ field: "account-currency" })], false)).toBe(
      "none",
    );
    expect(outcomeOfFields([field({}), field({ blocks: false })], false)).toBe("one-tap");
    expect(outcomeOfFields([field({}), field({ field: "number" })], false)).toBe("several");
    expect(outcomeOfFields([field({ variants: [] })], true)).toBe("rules");
  });

  it("ENG-12@engine FR 12: a balance is verified only where every group is, and absent where none is printed", async () => {
    const { reading } = await parts(DATES);
    const [group] = reading.status.groups;
    const of = (...statuses: string[]) =>
      balanceOfReading({
        ...reading,
        status: { ...reading.status, groups: statuses.map((status) => ({ ...group!, status })) },
      } as unknown as EngineReading);
    expect(of("verified")).toBe("verified");
    expect(of("verified", "unverified")).toBe("no-balances");
    expect(balanceOfReading(reading)).toBe("no-balances");
  });
});

describe("ENG-12@engine FR 9: the engine as the product calls it", () => {
  it("ENG-12@engine FR 9: a file the upload check refuses is not read", async () => {
    const junk = new Uint8Array([0, 1, 2, 3, 0, 0, 255, 254, 0, 7]);
    expect((await nextEngine().read(junk, INPUT)).read).toBe(false);
  });

  it("ENG-12@engine FR 9: the reading offered first is the one after the first variants", async () => {
    const reading = await nextEngine().read(bytesOf("defects/d2290-rupee-sign.csv"), INPUT);
    expect(reading.operations.map((o) => o.amount)).toEqual([null, null]);
    expect(reading.offered![0]!.map((o) => o.amount)).toEqual(["-320", "900"]);
  });

  it("ENG-12@engine FR 9: nothing is offered where a question of the card has no variant", async () => {
    const reading = await nextEngine().read(bytesOf("defects/d2491-empty-charge.csv"), INPUT);
    expect(reading.offered).toEqual([]);
  });
});

describe("ENG-12@engine FR 13: the ending «rules» is counted after the answers", () => {
  const variant = (number: string) => ({ answers: { tables: { "0": { number } } } });
  const two = field({ field: "number", variants: [variant("point"), variant("comma")] });
  const bare = field({ field: "amount", variants: [] });
  const attemptOf = (open: EngineOpenField[], read = true) =>
    ({ reading: { read, operations: [] }, engine: { open } }) as unknown as Parameters<typeof followed>[0];

  it("ENG-12@engine FR 13: a field with no variant that goes once another is answered is no dead end", () => {
    expect(followed(attemptOf([two, bare]), () => attemptOf([]))).toEqual({ deadEnd: false, operations: [] });
  });

  it("ENG-12@engine FR 13: a field left without variants after the answers is a dead end", () => {
    expect(followed(attemptOf([two, bare]), () => attemptOf([bare]))).toEqual({
      deadEnd: true,
      operations: null,
    });
    expect(followed(attemptOf([two]), () => attemptOf([bare])).deadEnd).toBe(true);
    expect(followed(attemptOf([two]), () => attemptOf([], false)).deadEnd).toBe(true);
  });

  it("ENG-12@engine FR 13: fields that still have variants after the last step are no dead end", () => {
    expect(followed(attemptOf([two]), () => attemptOf([two]))).toEqual({ deadEnd: false, operations: null });
  });
});

describe("ENG-12@engine FR 13: printed balance checks that agree are not «Перевірено»", () => {
  const facts = async (...lines: string[]) => {
    const reading = await nextEngine().read(csv(...lines), { ...INPUT, accountKind: "bank" });
    return { balance: reading.balance, agree: reading.balancesAgree };
  };
  const CHAIN = [
    "Date,Description,Amount,Balance",
    "2026-03-13,SAMPLE A,-5.00,95.00",
    "2026-03-14,SAMPLE B,-6.00,89.00",
    "2026-03-15,SAMPLE C,40.00,129.00",
    "2026-03-16,SAMPLE D,-7.50,121.50",
    "2026-03-17,SAMPLE E,-11.00,110.50",
    "2026-03-18,SAMPLE F,-3.25,107.25",
    "2026-03-19,SAMPLE G,20.00,127.25",
    "2026-03-20,SAMPLE H,-9.10,118.15",
  ];

  it("ENG-12@engine FR 13: a chain that holds with no opening balance agrees and stays «Не перевірено»", async () => {
    expect(await facts(...CHAIN)).toEqual({ balance: "unverified", agree: true });
  });

  it("ENG-12@engine FR 13: a broken chain and a file with no balance do not agree", async () => {
    const broken = await facts(...CHAIN, "2026-03-21,SAMPLE I,-1.00,50.00");
    expect(broken.agree).toBe(false);
    expect((await nextEngine().read(DATES, INPUT)).balancesAgree).toBe(false);
  });

  it("ENG-12@engine FR 13: a mismatch overrides a group that could be checked", async () => {
    const { reading } = await parts(DATES);
    const group = { status: "mismatch", reason: "check-failed", opening: "1", closing: "2" };
    const made = { ...reading, status: { ...reading.status, groups: [group] } };
    expect(balancesAgreeOf(made as unknown as EngineReading)).toBe(false);
  });
});
