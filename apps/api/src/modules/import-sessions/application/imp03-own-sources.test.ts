import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { ownSourcesOf } from "./apply.ts";

const prepared = (rawText: string | null) =>
  [
    {
      file: { review: { accountId: "acc-card" } },
      rows: [
        {
          row: 1,
          date: "2026-10-20",
          amount: Money.of("600.00", "EUR"),
        },
      ],
      raw: new Map(rawText === null ? [] : [[1, rawText]]),
    },
  ] as unknown as Parameters<typeof ownSourcesOf>[1];

describe("IMP-03@PoC AC15: the own-source check of an apply never fails the apply", () => {
  it("IMP-03@PoC AC15: the unmasked text and the stored line go to the check, and its keys come back", async () => {
    let seen: unknown;
    const keys = await ownSourcesOf(
      {
        ownSources: async (lines) => {
          seen = lines;
          return ["k"];
        },
      },
      prepared("Zahlungseingang UA213223130000026007233561234"),
    );
    expect(keys).toEqual(["k"]);
    expect(seen).toMatchObject([
      { rawText: "Zahlungseingang UA213223130000026007233561234", accountId: "acc-card", date: "2026-10-20" },
    ]);
  });

  it("IMP-03@PoC AC15: a failing own-source check is swallowed — no keys, the lines are only flagged for review (the apply itself is not tested here)", async () => {
    const failing = { ownSources: async () => Promise.reject(new Error("down")) };
    expect(await ownSourcesOf(failing, prepared("x"))).toEqual([]);
  });

  it("IMP-03@PoC FR 15: nothing to check (no port, or no incoming row) asks nobody", async () => {
    expect(await ownSourcesOf({}, prepared("x"))).toEqual([]);
    let called = false;
    await ownSourcesOf({ ownSources: async () => ((called = true), []) }, prepared(null));
    expect(called).toBe(false);
  });

  it("IMP-03@PoC AC15: a line whose original text names only the last 4 characters gets no key — nothing to mark, the line stays flagged for review", async () => {
    let asked: unknown;
    const keys = await ownSourcesOf(
      {
        // The check of module transfer-matching answers no key for a mask (its own tests); the apply adds none.
        ownSources: async (lines) => {
          asked = lines;
          return [];
        },
      },
      prepared("Zahlungseingang ****1234"),
    );
    expect(asked).toMatchObject([{ rawText: "Zahlungseingang ****1234" }]);
    expect(keys).toEqual([]);
  });
});
