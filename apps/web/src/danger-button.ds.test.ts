// @vitest-environment node
// The sources and the stylesheet are read from disk.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cssDeclarations } from "../../../packages/ui/src/tokens/index.ts";

/** CMP-01@ds FR 2, AC12: the red button stands only in the action bar of a confirmation dialog. */
const src = dirname(fileURLToPath(import.meta.url));
const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
  .map((f) => ({ file: relative(src, join(src, f)), text: readFileSync(join(src, f), "utf8") }));
const components = readFileSync(resolve(src, "../../../packages/ui/src/styles/components.css"), "utf8");

describe("CMP-01@ds AC12: `danger` outside a confirmation dialog", () => {
  it("CMP-01@ds AC12: no screen puts a `danger` button on the page; it stands only in a dialog action bar", () => {
    const found = sources.filter((s) => /variant=("danger"|\{[^}]*"danger")/.test(s.text)).map((s) => s.file);
    // UX-09 (ux-guide 7.6): «Видалити назавжди» of the clear-data dialog is red like every confirmed deletion.
    expect(found.sort()).toEqual(["pages/ButtonDemo.tsx", "settings/ClearData.tsx"]);
    for (const { text } of sources.filter((s) => found.includes(s.file)))
      for (const at of text.matchAll(/variant="danger"/g))
        expect(text.slice(0, at.index).lastIndexOf("ws-dialog-actions")).toBeGreaterThan(
          text.slice(0, at.index).lastIndexOf("</div>"),
        );
  });

  it("CMP-01@ds AC12: the screens that had it keep the red outline in design v1 only", () => {
    const kept = sources.filter((s) => s.text.includes("ws-v1-danger")).map((s) => s.file);
    expect(kept.sort()).toEqual([
      "auth/NotMePage.tsx",
      "importHistory/HistoryTab.tsx",
      "planning/budget/SettingsPage.tsx",
    ]);
    const selectors = cssDeclarations(components)
      .filter((d) => d.selector.includes("ws-v1-danger"))
      .flatMap((d) => d.selector.split(", "));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors)
      expect(selector).toMatch(/^\[data-design="v1"\] \.ws-button\.ws-v1-danger/);
  });
});
