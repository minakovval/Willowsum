import { describe, expect, it } from "vitest";
import {
  CATEGORY_SOURCES,
  carryTakes,
  isProtectedSource,
  pickCategory,
  proposalApplies,
  rankOf,
} from "./index.ts";
import { lastManualCategory } from "./suggestion.ts";

const A = "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e2001";
const B = "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e2002";

describe("BUD-01@main-flows FR 2: the source «з файлу» (G6)", () => {
  it("BUD-01@main-flows FR 1, FR 2: the priority is «вручну» > «з файлу» > «за правилом» > «як раніше» > «з банку» > «за словником» > «немає»", () => {
    expect(CATEGORY_SOURCES).toEqual(["manual", "file", "rule", "merchant", "bank", "dictionary", "none"]);
    expect(rankOf("file")).toBe(rankOf("manual") + 1);
  });

  it("BUD-01@main-flows AC1: a category from the file beats the rule's (and every lower source), but not the manual one", () => {
    expect(pickCategory({ file: A, rule: B, merchant: B, bank: B, dictionary: B })).toEqual({
      categoryId: A,
      source: "file",
    });
    expect(pickCategory({ manual: B, file: A })).toEqual({ categoryId: B, source: "manual" });
  });

  it("BUD-14@main-flows FR 7: «вручну» and «з файлу» are protected — no proposal of the rule, the bank or the dictionary replaces them", () => {
    expect([...CATEGORY_SOURCES].filter(isProtectedSource)).toEqual(["manual", "file"]);
    for (const source of ["rule", "merchant", "bank", "dictionary"] as const)
      expect(proposalApplies({ categoryId: A, source: "file" }, { categoryId: B, source }), source).toBe(
        false,
      );
    // The category set by the user is not a proposal; a row of the table never replaces what the user set by hand.
    expect(proposalApplies({ categoryId: A, source: "manual" }, { categoryId: B, source: "file" })).toBe(
      false,
    );
    // A category from the file replaces what a lower source gave.
    expect(proposalApplies({ categoryId: A, source: "dictionary" }, { categoryId: B, source: "file" })).toBe(
      true,
    );
  });

  it("BUD-01@main-flows FR 2: «як раніше» takes the user's last decision, by hand or from the table — the newest first", () => {
    const history = [
      { merchant: "Rozetka", categoryId: A, source: "file" as const },
      { merchant: "Rozetka", categoryId: B, source: "manual" as const },
    ];
    expect(lastManualCategory(history, "Rozetka", () => true)).toBe(A);
    expect(
      lastManualCategory([{ ...history[0]!, source: "dictionary" as const }], "Rozetka", () => true),
    ).toBeNull();
  });

  it("IMP-04@main-flows FR 5: a merge carries the table's category to a bank row without a category or of a weaker source, not over «вручну», nor a weaker source over «з файлу»", () => {
    const file = { categoryId: A, source: "file" as const };
    expect(carryTakes(file, { categoryId: B, source: "rule", version: 2 }, null)).toBe(true);
    expect(carryTakes(file, { categoryId: B, source: "manual", version: 2 }, null)).toBe(false);
    expect(
      carryTakes(
        { categoryId: A, source: "dictionary" },
        { categoryId: B, source: "file", version: 2 },
        null,
      ),
    ).toBe(false);
  });

  it("IMP-04@main-flows FR 5, BUD-01@main-flows FR 2 (G6 part 2, N1): a later file's category against an earlier «з файлу» — an import never replaces it (a protected source), a merge of the two tables takes the later one (equal rank)", () => {
    const earlier = { categoryId: A, source: "file" as const };
    const later = { categoryId: B, source: "file" as const };
    expect(proposalApplies(earlier, later)).toBe(false);
    expect(carryTakes(later, { ...earlier, version: 2 }, null)).toBe(true);
    // «вручну» stays over both ways.
    expect(carryTakes(later, { categoryId: A, source: "manual", version: 2 }, null)).toBe(false);
  });
});
