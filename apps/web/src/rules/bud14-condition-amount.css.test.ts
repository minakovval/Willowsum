import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "rules.css"), "utf8");

describe("BUD-14@poc: the condition «Сума» of a rule", () => {
  it("BUD-14@poc: the amount has a line of its own and room for «1 234 567,89»", () => {
    expect(css).toMatch(/\.rules-cond > \.rules-cond-amount \{[^}]*grid-column: 1 \/ 4;[^}]*grid-row: 2;/);
    expect(css).toMatch(/\.rules-cond-amount \{[^}]*minmax\(calc\(var\(--ws-space-8\) \* 3\), 1fr\) auto/);
  });
});
