// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { asDesignV1, cssDeclarations, layout, space } from "../tokens/index.ts";

/**
 * CMP-02@ds FR 7, AC 18 and FR 3, AC 16 on the stylesheet (release ds, row C3b part 2): which drawing of the date field
 * each design version shows, and the currency zone of an amount field. The version is read from custom properties set
 * on `[data-design]` (the nearest one wins, so a v1 frame in a v2 root keeps v1); jsdom resolves no `var()`, so the
 * test resolves them as each version does. The real rendering at 1280 px: the gallery screenshot (PR body).
 */
const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8");
const tokensCss = read("tokens.css");
const componentsCss = read("components.css");
const all = cssDeclarations(componentsCss);
const v1 = cssDeclarations(asDesignV1(componentsCss, tokensCss));

function rule(selector: string, list = all): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of list) if (d.selector === selector && d.atRules.length === 0) out[d.property] = d.value;
  return out;
}

/** The custom properties set on `[data-design="<version>"]`. */
function versionVars(version: "v1" | "v2"): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of all)
    if (d.atRules.length === 0 && d.selector === `[data-design="${version}"]`) out.set(d.property, d.value);
  return out;
}

/** `var(--ws-x, fallback)` as the given version computes it (`initial` and an unset property take the fallback). */
function resolve(value: string, vars: Map<string, string>): string {
  const m = /^var\((--ws-[a-z0-9-]+),\s*(.+)\)$/.exec(value);
  if (!m) return value;
  const own = vars.get(m[1]!);
  return own !== undefined && own !== "initial" ? own : m[2]!.trim();
}
const V1 = versionVars("v1");
const V2 = versionVars("v2");
/** A `border` side as [width in px, style, colour]. */
function line(value: string): [number, string, string] {
  const [width, style, colour] = value.split(" ");
  return [Number.parseFloat(width!), style!, colour!];
}
const shown = (selector: string, vars: Map<string, string>) => resolve(rule(selector)["display"]!, vars);

const LEAD =
  ".ws-date-frame > .ws-icon:first-child, .ws-date .ws-select-trigger > .ws-icon:first-child, .ws-date .ws-select-chevron";

describe("CMP-02@ds FR 7, AC 18: the date field in design v2 (stylesheet)", () => {
  it("CMP-02@ds AC18, FR 7: design v2 shows the calendar on the right, ink-muted, pushed to the 12 px padding, and neither the icon on the left nor a chevron", () => {
    expect(shown(".ws-date-end", V2)).toBe("inline-flex");
    expect(shown(LEAD, V2)).toBe("none");
    expect(shown(".ws-date-open", V2)).toBe("none");
    const end = rule(".ws-date-end");
    expect(end["color"]).toBe("var(--ws-ink-muted)");
    expect(end["margin-inline-start"]).toBe("auto");
    expect(rule(".ws-date-frame")["padding-inline-end"]).toBe("var(--ws-space-3)");
    // The month-only button: 12 px on the right instead of the room for the chevron.
    expect(resolve(rule(".ws-date .ws-select-trigger")["padding-inline-end"]!, V2)).toBe("var(--ws-space-3)");
  });

  it("CMP-02@ds FR 7: the calendar has no hit area of its own (no own cursor change beyond the field's)", () => {
    expect(rule(".ws-date-end")["pointer-events"]).toBeUndefined();
    expect(rule(".ws-date-frame[data-disabled] .ws-date-end")["cursor"]).toBe("not-allowed");
  });

  it("«v1 без змін»: design v1 (and a page without a version) keeps the calendar on the left and the chevron, and hides the one on the right", () => {
    for (const vars of [V1, new Map<string, string>()]) {
      expect(shown(".ws-date-end", vars)).toBe("none");
      expect(shown(LEAD, vars)).toBe("inline-flex");
      expect(shown(".ws-date-open", vars)).toBe("inline-grid");
      expect(resolve(rule(".ws-date .ws-select-trigger")["padding-inline-end"]!, vars)).toBe(
        "calc(var(--ws-space-6) + var(--ws-space-2))",
      );
    }
    // asDesignV1 (the @poc checks' view of the sheet) reads the same.
    expect(rule(".ws-date-end", v1)["display"]).toBe("none");
    expect(rule(".ws-date-open", v1)["display"]).toBe("inline-grid");
  });
});

describe("CMP-02@ds FR 3, AC 16: the currency zone of an amount field (stylesheet)", () => {
  it("CMP-02@ds AC16, FR 3: the zone is apart from the number by a 1 px line, ink-muted, on the full height of the field with a 44 × 44 px hit area", () => {
    const zone = rule(".ws-currency-zone");
    // The line is the wrapper's: the button itself has no outline to hold to 3 : 1 (contrast check of row E2).
    expect(line(rule(".ws-currency-zone-wrap")["border-inline-start"]!)).toEqual([
      1,
      "solid",
      "var(--ws-line)",
    ]);
    expect(zone["border"]).toBe("0");
    expect(zone["color"]).toBe("var(--ws-ink-muted)");
    expect(zone["min-inline-size"]).toBe("var(--ws-touch-target)");
    expect(zone["block-size"]).toBe("var(--ws-touch-target)");
    expect(layout["touch-target"]).toBeGreaterThanOrEqual(layout["control-md"]);
    expect(rule('.ws-field-box[data-zone="end"]')["padding-inline-end"]).toBe("0");
    const start = rule(".ws-currency-zone-wrap[data-start]");
    expect(line(start["border-inline-end"]!)).toEqual([1, "solid", "var(--ws-line)"]);
    expect(start["border-inline-start"]).toBe("0");
  });

  it("CMP-02@ds AC16, FR 3: the list rows are 36 px, «Усі валюти…» stands after a 1 px line; the focus ring is around the whole field", () => {
    expect(rule(".ws-currency-list .ws-select-option")["min-block-size"]).toBe(
      "calc(var(--ws-touch-target) - var(--ws-space-2))",
    );
    expect(layout["touch-target"] - space["space-2"]).toBe(layout["control-md"] - space["space-1"]);
    expect(line(rule(".ws-currency-all")["border-block-start"]!)).toEqual([1, "solid", "var(--ws-line)"]);
    expect(rule(".ws-field-box:has(.ws-currency-zone:focus-visible)")["outline"]).toBe(
      "var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)",
    );
  });
});
