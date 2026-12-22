import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Release ds, row D1: the empty card of a table and the required mark of a list or date field in design v2. */
const css = readFileSync(join(import.meta.dirname, "components.css"), "utf8");

function rule(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`No rule for ${selector}`);
  return css.slice(start, css.indexOf("}", start));
}

describe("design v2", () => {
  it("pads the empty and error state inside a table's frame", () => {
    expect(rule('[data-design="v2"] .ws-dtable-frame > .ws-state[data-placement="block"]')).toMatch(
      /padding:\s*var\(--ws-space-4\)/,
    );
  });

  it("shows only «*» on a required list or date field; the word stays for screen readers", () => {
    const hidden = rule('[data-design="v2"] .ws-select-required');
    expect(hidden).toMatch(/position:\s*absolute/);
    expect(hidden).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(hidden).not.toMatch(/display:\s*none|visibility:\s*hidden/);
  });
});
