import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// jsdom has no layout, so the rule that keeps the line inside the frame is read from the stylesheet.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"), "utf8");

it("CMP-22@PoC AC2: the table's loading frame leaves the slow line its height and the frame's padding", () => {
  const rule = css.match(/\n\.ws-dtable-state \{[^}]*\}/)?.[0] ?? "";
  expect(rule).toContain("padding-block-end: calc(var(--ws-space-4) + var(--ws-text-body-sm-line));");
});
