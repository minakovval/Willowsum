import { describe, expect, it } from "vitest";
import { reliableCategory } from "./release.ts";

/** Security review of #3018: a category of income or a service one («Переказ») never lets an expense out of the queue. */
type Args = Parameters<typeof reliableCategory>;

const decided = (kind: string) =>
  reliableCategory(
    {
      read: async () => new Map([["t", { categoryId: "c", source: "rule", version: 3 }]]),
    } as unknown as Args[0],
    { categories: { category: async () => ({ kind }) } } as unknown as Args[1],
    "space",
    "t",
  );

describe("BUD-12@PoC: which category is reliable", () => {
  it("BUD-12@PoC AC16: only an expense category is, whoever's rule gave it", async () => {
    expect(await decided("expense")).toEqual({ categoryId: "c", version: 3 });
    expect(await decided("income")).toBeNull();
    expect(await decided("service")).toBeNull();
  });
});
