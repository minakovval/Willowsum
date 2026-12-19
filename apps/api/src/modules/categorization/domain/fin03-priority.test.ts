import { describe, expect, it } from "vitest";
import { CATEGORY_SOURCES, pickCategory, proposalApplies, type CategorySource } from "./index.ts";

/** Synthetic ids, one per source, so a wrong winner names itself. */
const ID: Record<Exclude<CategorySource, "none">, string> = {
  manual: "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e1001",
  file: "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e1006",
  rule: "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e1002",
  merchant: "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e1003",
  bank: "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e1004",
  dictionary: "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e1005",
};
// BUD-01@main-flows FR 4: «з файлу» stands right after «вручну» (G6).
const SOURCES = ["manual", "file", "rule", "merchant", "bank", "dictionary"] as const;

describe("FIN-03@poc categorization priority: manual, the user's rule, the merchant's last manual category, the provider's category, the dictionary", () => {
  it("FIN-03@poc categorization priority, FIN-03@main-flows FR 6: for every adjacent pair that both have a category the higher source wins, in both orders of writing", () => {
    expect(CATEGORY_SOURCES).toEqual([...SOURCES, "none"]);
    SOURCES.slice(0, -1).forEach((higher, i) => {
      const lower = SOURCES[i + 1]!;
      expect(pickCategory({ [lower]: ID[lower], [higher]: ID[higher] })).toEqual({
        categoryId: ID[higher],
        source: higher,
      });
    });
  });

  it("FIN-03@poc categorization priority: a proposal replaces only a lower source — for every adjacent pair, the higher replaces the lower and never the reverse; nothing replaces a manual or a file category (G6)", () => {
    SOURCES.slice(1).forEach((source, i) => {
      const higher = SOURCES[i]!;
      const current = { categoryId: ID[source], source } as const;
      const proposal = { categoryId: ID[higher], source: higher } as const;
      // The row has a category of the lower source: the higher one replaces it unless it is a manual one.
      expect(proposalApplies(current, proposal)).toBe(higher !== "manual");
      expect(proposalApplies(proposal, current)).toBe(false);
    });
    for (const protectedSource of ["manual", "file"] as const)
      for (const source of SOURCES)
        expect(
          proposalApplies(
            { categoryId: ID[protectedSource], source: protectedSource },
            { categoryId: ID[source], source },
          ),
        ).toBe(false);
  });
});
