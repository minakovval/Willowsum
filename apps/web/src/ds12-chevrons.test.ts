import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The page and component sources of the web app and the UI package, without tests. */
const sources = [root("./"), root("../../../packages/ui/src/")].flatMap((dir) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".tsx") && !name.endsWith(".test.tsx"))
    .map((name) => ({ name, code: readFileSync(join(dir, name), "utf8") })),
);

describe("DS-12@poc: the chevron of a link or a card", () => {
  it("DS-12@poc: no text glyph «›» stands in the markup in place of the icon (owner 2026-12-28)", () => {
    expect(sources.filter((s) => />\s*›\s*</.test(s.code)).map((s) => s.name)).toEqual([]);
  });

  it("DS-12@poc: every chevron-right icon is 16 px (owner 2026-12-28)", () => {
    const other = sources.filter((s) =>
      [...s.code.matchAll(/<Icon name="chevron-right"[^>]*?size=\{(\d+)\}/g)].some((m) => m[1] !== "16"),
    );
    expect(other.map((s) => s.name)).toEqual([]);
  });
});
