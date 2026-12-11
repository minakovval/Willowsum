import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(import.meta.dirname, "../app.css"), "utf8");
const block = (selector: string) =>
  new RegExp(`${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";

describe("CMP-01@PoC page header row (board П-1)", () => {
  it("CMP-01@PoC AC 7: the title and the buttons of a page header row stand at least 24 px apart (space-5), the rows wrap 12 px apart", () => {
    const head = block(".app-page-head");
    expect(head).toMatch(/column-gap:\s*var\(--ws-space-5\)/);
    expect(head).toMatch(/row-gap:\s*var\(--ws-space-3\)/);
    expect(head).not.toMatch(/(?<![-\w])gap:/);
  });
});
