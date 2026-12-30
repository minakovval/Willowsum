// ENG-09: security review of PR 2793 — what is offered before its field opens, and a new balance column. Pure; invented.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { EngineAnswers, EngineReading } from "../../file-parsers/index.ts";
import type { FoundFormat } from "../../import-recipes/index.ts";
import { fillFromMemory } from "./account-memory.ts";
import { shownRemembered } from "./engine-reading.ts";

const own = (answers: Record<string, unknown>) => ({ tables: { "1": answers } }) as unknown as EngineAnswers;
const open = (field: string, variants: EngineAnswers[] = [], blocks = true) => ({
  field,
  table: 1,
  block: null,
  blocks,
  variants: variants.map((answers) => ({ answers })),
  example: null,
  unshown: 0,
});
const DATES = ["2026-05-02", "2026-05-04", "2026-05-06"];
const reading = (fields: ReturnType<typeof open>[]) =>
  ({
    refused: null,
    tables: [
      {
        firstRecord: 1,
        columns: ["date", "description", "amount", "fee"].map((role, column) => ({
          column,
          header: `h${column}`,
          role,
        })),
        roles: { amount: 2, balance: null, date: 0 },
        operations: DATES.map((date, i) => ({
          record: i + 2,
          row: i + 2,
          date,
          amount: `-${i + 5}`,
          text: `shop ${i}`,
          marks: [],
        })),
        chronological: null,
      },
    ],
    report: [],
    blocks: [],
    open: fields,
    rejected: [],
    unplaced: [],
    status: { status: "unverified", groups: [], outOfMovement: [] },
  }) as unknown as EngineReading;
const person = (value: unknown, columns: number[]) => ({ ground: "person", value, columns });

const dmy = own({ dateOrder: "dmy" });
const marked = own({ direction: [{ field: "table", value: "as-marked" }] });
const separate = own({ feeIncluded: false });

describe("ENG-09 requirement FR-9: an early offer beside a hint taken back", () => {
  it("is not told: it may stand on the hint the account's operations contradict", async () => {
    const plain = reading([open("date-order", [dmy])]);
    const under = reading([open("direction", [marked]), open("fee", [separate])]);
    const fill = (sign: string) =>
      fillFromMemory({
        reads: 4,
        find: async () =>
          ({
            formatId: "f",
            version: 1,
            number: 1,
            similarity: 1,
            changed: [],
            recall: {
              dateOrder: person("dmy", [1]),
              direction: person({ rule: "as-marked" }, [3]),
              fee: person("separate", [4]),
            },
          }) as unknown as FoundFormat,
        read: async (answers) => (answers.tables?.["1"]?.dateOrder ? under : plain),
        person: {},
        reading: plain,
        history: {
          descriptions: new Map(DATES.map((_, i) => [i + 2, `shop ${i}`])),
          currency: "EUR",
          debt: false,
          operations: async () =>
            DATES.map((date, i) => ({
              date,
              description: `shop ${i}`,
              amount: new Decimal(`${sign}${i + 5}`),
              currency: "EUR",
            })),
          previousEnd: async () => null,
        },
      });
    const told = async (sign: string) =>
      shownRemembered(plain.open, await fill(sign))[0]!.fields.map((f) => [f.field, f.mark]);
    expect(await told("-")).toEqual([
      ["date-order", "as-previous"],
      ["direction", "as-previous"],
      ["fee", "as-previous"],
    ]);
    expect(await told("")).toEqual([["date-order", "as-previous"]]);
  });
});

describe("ENG-09 requirement FR-4: «no balance column» and a new column the engine asks of as a balance", () => {
  it("the sum is not filled: its answer would say that the new column is no balance", async () => {
    // As the engine gives a file with a new «Balance» whose chain is not proven: the amount's variants name no balance,
    // and the balance is an open field of its own, with no variants.
    const roles = own({ roles: { amount: 2, balance: null } });
    const shown = reading([
      open("amount", [roles, own({ roles: { amount: 3, balance: null } })]),
      open("balance", [], false),
    ]);
    const got = await fillFromMemory({
      reads: 4,
      find: async () =>
        ({
          formatId: "f",
          version: 1,
          number: 1,
          similarity: 0.75,
          changed: [{ column: 4, saved: null, name: "balance" }],
          recall: { amount: person("single", [3]), balance: { empty: "format-changed" } },
          held: { balance: { value: "none", columns: [] } },
        }) as unknown as FoundFormat,
      read: async () => shown,
      person: {},
      reading: shown,
    });
    expect(got[0]!.fields).toEqual([{ field: "balance", answers: {}, mark: "format-changed" }]);
  });
});
