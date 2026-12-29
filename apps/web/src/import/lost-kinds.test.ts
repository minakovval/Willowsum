import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOGUES } from "@willowsum/i18n";
import { describe, expect, it } from "vitest";

const contract = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/api-contract/openapi.json",
);

/** Every list of kinds under a `decisionsLost` of the API contract. */
function lostKinds(node: unknown, found: Set<string> = new Set()): Set<string> {
  if (typeof node !== "object" || node === null) return found;
  for (const [key, value] of Object.entries(node)) {
    if (key === "decisionsLost") {
      const kind = (value as { items?: { properties?: { kind?: { enum?: string[] } } } }).items?.properties
        ?.kind;
      for (const k of kind?.enum ?? []) found.add(k);
    }
    lostKinds(value, found);
  }
  return found;
}

describe("IMP-08@main-flows FR 7: what a new reading drops is said in words", () => {
  const kinds = [...lostKinds(JSON.parse(readFileSync(contract, "utf8")))];

  it("IMP-08@main-flows FR 7: every kind of the API contract has a text in both languages", () => {
    expect(kinds.length).toBeGreaterThan(0);
    for (const locale of ["uk", "en"] as const)
      expect(kinds.filter((k) => !(`reparse.lost.${k}` in CATALOGUES[locale]))).toEqual([]);
  });
});
