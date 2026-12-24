// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  asDesignV1,
  brandColors,
  colors,
  cssDeclarations,
  layers,
  layout,
  radii,
  shadows,
  space,
  SCRIM_BLUR,
  widthClasses,
} from "../tokens/index.ts";

/**
 * DS-09@poc items 1–8 and criteria 1, 2, 3, 4 and 6 on the real stylesheets (light theme, 1280 px): the scales,
 * the radii of the named components, the shadow levels and the layers. Criterion 5 is `tokens/no-literals.test.ts`.
 */
const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const read = (file: string) => readFileSync(file, "utf8");
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const full = join(dir, n);
    if (n === "node_modules") return [];
    return statSync(full).isDirectory() ? walk(full) : [full];
  });

const tokensCss = read(here("./tokens.css"));
const sheetFiles = [
  ...walk(here("../")).filter((f) => f.endsWith(".css") && !f.endsWith("tokens.css")),
  ...walk(here("../../../../apps/web/src/")).filter((f) => f.endsWith(".css")),
];
/** Design v1 (asked for by name; the default is v2): a size only design v2 has takes its v1 fallback. */
const v1 = (file: string) => asDesignV1(read(file), tokensCss);
const decls = sheetFiles.flatMap((f) => cssDeclarations(v1(f)));
const uiDecls = ["base.css", "components.css", "shell.css"].flatMap((f) =>
  cssDeclarations(v1(here(`./${f}`))),
);
const find = (selector: string, property: string) =>
  uiDecls.find((d) => d.selector === selector && d.property === property && d.atRules.length === 0)?.value;
const rootVars = (css: string): Map<string, string> => {
  const m = new Map<string, string>();
  for (const d of cssDeclarations(css))
    if (/^:root\b/.test(d.selector) && d.atRules.length === 0 && !/dark/.test(d.selector))
      m.set(d.property, d.value);
  return m;
};
const vars = rootVars(tokensCss);
/** `:root` holds the default design (v2); design v1 writes its own values again under its own selector. */
const v1Vars = new Map([
  ...vars,
  ...cssDeclarations(tokensCss)
    .filter(
      (d) => d.selector.includes(':root[data-design="v1"] [data-theme="light"]') && d.atRules.length === 0,
    )
    .map((d) => [d.property, d.value] as const),
]);

/** A radius or length value (`var(--ws-radius-md)`, `calc(… ± …)`) resolved to px. */
function px(value: string): number {
  const expr = value
    .replace(/var\((--ws-[a-z0-9-]+)\)/g, (_m, name: string) => {
      const v = vars.get(name);
      if (v === undefined) throw new Error(`unknown ${name}`);
      return String(parseFloat(v));
    })
    .replace(/px/g, "")
    .replace(/^calc/, "");
  if (!/^[\d\s+\-*/().]+$/.test(expr)) throw new Error(`cannot resolve ${value}`);
  return Function(`return (${expr})`)() as number;
}
/** «R, G, B» of the named colour navy: scrim, overlay and the shadows are navy at some opacity. */
const navy = [1, 3, 5].map((i) => parseInt(brandColors.navy.slice(i, i + 2), 16)).join(", ");
const navyAlphas = (value: string) => [...value.matchAll(/rgba\(([^)]*), [\d.]+\)/g)].map((m) => m[1]);
const radius = (selector: string) => px(find(selector, "border-radius") ?? "");
const z = (selector: string) => px(find(selector, "z-index") ?? "");

describe("DS-09@poc scales (stylesheets)", () => {
  it("DS-09@poc FR 1: the spacing steps are 4, 8, 12, 16, 24, 32, 48 and 64 px, and no stylesheet spaces anything with a literal length", () => {
    const steps = Object.entries(space).map(([k, v]): [string, string] => [`--ws-${k}`, `${v}px`]);
    expect(steps.map(([k]) => k)).toHaveLength(8);
    for (const [k, v] of steps) expect(vars.get(k)).toBe(v);
    expect(steps.map(([, v]) => parseInt(v))).toEqual([4, 8, 12, 16, 24, 32, 48, 64]);
    const spacing = uiDecls.filter((d) =>
      /^(padding|margin|gap|row-gap|column-gap)(-[a-z]+)*$/.test(d.property),
    );
    expect(spacing.length).toBeGreaterThan(200);
    for (const d of spacing) {
      if (d.value === "-1px") continue; // the visually-hidden clip, not layout
      // Only tokens, 0, auto and the 1 px visually-hidden offset: «Відступи — лише кроки шкали».
      const rest = d.value.replace(/var\(--[a-z0-9-]+\)/g, "").replace(/\b(0|auto|calc|inherit)\b/g, "");
      expect(rest, `${d.selector} ${d.property}: ${d.value}`).not.toMatch(/\d+(\.\d+)?(px|rem|em)/);
    }
  });

  it("DS-09@poc FR 2: card padding and the grid gap are 16 px under 600 px and 24 px from 600 px", () => {
    // The 16 and 24 are pinned in tokens.test.ts (DS-10 width classes).
    const { narrow, medium: m } = widthClasses;
    expect(vars.get("--ws-card-padding")).toBe(`${narrow.cardPadding}px`);
    expect(vars.get("--ws-gutter")).toBe(`${narrow.gutter}px`);
    const medium = cssDeclarations(tokensCss).filter((d) =>
      d.atRules.includes(`@media (min-width: ${m.from}px)`),
    );
    expect(medium.find((d) => d.property === "--ws-card-padding")?.value).toBe(`${m.cardPadding}px`);
    expect(medium.find((d) => d.property === "--ws-gutter")?.value).toBe(`${m.gutter}px`);
    expect(find(".ws-card", "padding")).toBe("var(--ws-card-padding)");
  });

  it("DS-09@poc FR 3: the radius tokens are 0, 4, 8, 14, 16 and 999 px and the product uses them as listed", () => {
    expect(radii).toEqual({
      "radius-none": 0,
      "radius-sm": 4,
      "radius-md": 8,
      "radius-lg": 14,
      "radius-xl": 16,
      "radius-pill": 999,
    });
    for (const [k, v] of Object.entries(radii)) expect(vars.get(`--ws-${k}`)).toBe(`${v}px`);
    // Navigation items and badges 4; buttons, fields, cards, menus, segmented control 8; dialogs 16; bars and tabs pill.
    expect(radius(".ws-badge")).toBe(4);
    expect(radius(".ws-button")).toBe(8);
    expect(radius(".ws-field-box")).toBe(8);
    expect(radius(".ws-card")).toBe(8);
    expect(radius(".ws-menu")).toBe(8);
    expect(radius(".ws-segmented-options")).toBe(8);
    expect(radius(".ws-menu-item")).toBe(4);
    expect(radius(".ws-dialog")).toBe(16);
    expect(radius(".ws-dialog-icon")).toBe(16);
    expect(radius(".ws-progress-track")).toBe(999);
    expect(radius(".ws-progress-fill")).toBe(999);
    expect(radius(".ws-switch-track")).toBe(999);
    expect(radius(".ws-dialog-close.ws-icon-button")).toBe(999);
  });

  it("DS-09@poc FR 4: besides the scale only 6 px (segment, menu item, skeleton), 10 px and 12 px radii exist", () => {
    const values = new Set<number>();
    for (const d of decls) {
      if (d.property !== "border-radius") continue;
      const parts = d.value.match(/calc\((?:[^()]|\([^()]*\))*\)|var\([^)]*\)|[\d.]+(?:px|%)?/g) ?? [];
      expect(parts.length, `${d.selector}: ${d.value}`).toBeGreaterThan(0);
      for (const part of parts) {
        if (part.endsWith("%")) continue;
        const v = px(part);
        // CMP-70@ds FR 5: the 2 px KPI handle exists only under design v2, which DS-09@poc FR 4 does not govern.
        if (v === 2 && d.selector === '[data-design="v2"] .ws-kpi-handle') continue;
        values.add(v);
      }
    }
    const allowed = new Set([0, 4, 6, 8, 10, 12, 14, 16, 999]);
    for (const v of values)
      expect(allowed.has(v), `radius ${v}px is not on the scale or in the canvas list`).toBe(true);
    expect(radius(".ws-segmented-option")).toBe(6);
    expect(radius(".ws-skeleton")).toBe(6);
    expect(radius(".ws-field-box")).toBe(radii["radius-md"]);
  });

  it("DS-09@poc FR 5: shadow levels — flat surface has none; raised, popover and dialog have the listed light values; scrim and overlay are navy", () => {
    // The listed values are pinned in tokens.test.ts («canvas P0 tokens»); here every shadow is navy.
    for (const level of ["shadow-raised", "shadow-popover", "shadow-dialog"] as const) {
      expect(navyAlphas(shadows[level].light).length, level).toBeGreaterThan(0);
      for (const c of navyAlphas(shadows[level].light)) expect(c, level).toBe(navy);
    }
    expect(v1Vars.get("--ws-shadow-raised")).toBe(shadows["shadow-raised"].light);
    expect(v1Vars.get("--ws-shadow-popover")).toBe(shadows["shadow-popover"].light);
    expect(v1Vars.get("--ws-shadow-dialog")).toBe(shadows["shadow-dialog"].light);
    expect(vars.get("--ws-scrim")).toBe(colors.scrim.light);
    expect(vars.get("--ws-overlay")).toBe(colors.overlay.light);
    expect(navyAlphas(colors.scrim.light)).toEqual([navy]);
    expect(navyAlphas(colors.overlay.light)).toEqual([navy]);
    expect(vars.get("--ws-scrim-blur")).toBe(`${SCRIM_BLUR}px`);
    // Level 0: a card is a 1 px `line` border without a shadow; only `.ws-card-raised` lifts it.
    expect(find(".ws-card", "border")).toBe("1px solid var(--ws-line)");
    expect(find(".ws-card", "box-shadow")).toBeUndefined();
    expect(find(".ws-card-raised", "box-shadow")).toBe("var(--ws-shadow-raised)");
    expect(find(".ws-segmented-option:has(input:checked)", "box-shadow")).toBe("var(--ws-shadow-raised)");
    for (const sel of [".ws-menu", ".ws-dropdown-panel", ".ws-tooltip", ".ws-filter-panel"])
      expect(find(sel, "box-shadow"), sel).toBe("var(--ws-shadow-popover)");
    expect(find(".ws-dialog", "box-shadow")).toBe("var(--ws-shadow-dialog)");
  });

  it("DS-09@poc FR 6: there are no other shadow levels — every outer shadow is one of the three tokens (v2 adds `shadow-toast`, CMP-20@ds FR3); the rest are inset markers, a 1 px divider or no shadow", () => {
    const shadowDecls = decls.filter((d) => d.property === "box-shadow" || d.property === "text-shadow");
    expect(shadowDecls.length).toBeGreaterThan(10);
    for (const d of shadowDecls) {
      expect(d.property).toBe("box-shadow");
      const ok =
        /^var\(--ws-shadow-(raised|popover|dialog)\)$/.test(d.value) ||
        // Design v2 only: the toast's own shadow, and the tooltip that drops v1's (CMP-20@ds FR3, CMP-25@ds FR2).
        (d.selector.startsWith('[data-design="v2"] ') &&
          (d.value === "var(--ws-shadow-toast)" || d.value === "none")) ||
        /^inset /.test(d.value) ||
        d.value === "0 -1px 0 var(--ws-line)";
      expect(ok, `${d.selector}: ${d.value}`).toBe(true);
    }
    expect(Object.keys(shadows)).toEqual(["shadow-raised", "shadow-popover", "shadow-dialog"]);
  });

  it("DS-09@poc FR 7: the z-index scale is 0, 1–4, 10, 30, 40, 45, 50, 60 and 1000, and the layers the product sets are on it", () => {
    expect(Object.values(layers)).toEqual([0, 1, 2, 3, 4, 10, 30, 40, 45, 50, 60, 1000]);
    for (const [k, v] of Object.entries(layers)) expect(vars.get(`--ws-${k}`)).toBe(String(v));
    const used = decls.filter((d) => d.property === "z-index");
    expect(used.length).toBeGreaterThan(10);
    for (const d of used) expect(d.value, d.selector).toMatch(/^var\(--ws-layer-[a-z0-9-]+\)$/);
    // Quick navigation 40, anchored panels and labels 30, toast 60; the skip link and the floating full-value tooltip 1000;
    // local layers inside components 1–2.
    expect(z(".ws-header")).toBe(40);
    for (const sel of [".ws-menu", ".ws-dropdown-panel", ".ws-filter-panel"]) expect(z(sel), sel).toBe(30);
    expect(z(".ws-tooltip")).toBe(1000);
    expect(z(".ws-toast")).toBe(60);
    expect(z(".ws-skip")).toBe(1000);
    expect(z(".ws-segmented-option input")).toBe(1);
    expect(z(".ws-select-chevron")).toBe(2);
    expect(z(".ws-toast")).toBeGreaterThan(z(".ws-header"));
    expect(z(".ws-header")).toBeGreaterThan(z(".ws-menu"));
    // Modal dialogs and sheets use the browser's top layer: no z-index on the dialog.
    expect(find(".ws-dialog", "z-index")).toBeUndefined();
  });

  it("DS-09@ds FR 8: the content is at most 1200 px wide; the header is 68 px and the row of pages 48 px; the rail token stays 64 px", () => {
    expect(layout["content-max"]).toBe(1200);
    expect(layout["rail-width"]).toBe(64);
    expect(layout["shell-header-height"]).toBe(68);
    expect(layout["shell-row-height"]).toBe(48);
    expect(vars.get("--ws-content-max")).toBe(`${layout["content-max"]}px`);
    expect(vars.get("--ws-rail-width")).toBe(`${layout["rail-width"]}px`);
    expect(vars.get("--ws-shell-header-height")).toBe(`${layout["shell-header-height"]}px`);
    expect(vars.get("--ws-shell-row-height")).toBe(`${layout["shell-row-height"]}px`);
    expect(find(".ws-main-inner", "max-width")).toBe("var(--ws-content-max)");
    expect(find(".ws-header", "height")).toBe("var(--ws-shell-header-height)");
    expect(find(".ws-subnav", "height")).toBe("var(--ws-shell-row-height)");
  });
});

describe("DS-09@poc criteria (stylesheets)", () => {
  it("DS-09@poc AC1: the button, field, card, badge and dialog measure 8, 8, 8, 4 and 16 px; the goal progress bar is a 999 px pill", () => {
    expect([".ws-button", ".ws-field-box", ".ws-card", ".ws-badge", ".ws-dialog"].map(radius)).toEqual([
      8, 8, 8, 4, 16,
    ]);
    expect(radius(".ws-progress-track")).toBe(999);
    expect(radius(".ws-progress-fill")).toBe(999);
  });

  it("DS-09@poc AC2, CMP-53@poc AC1: no screen shows more than one `shadow-raised` card", () => {
    const web = here("../../../../apps/web/src/");
    const sources = walk(web).filter((f) => /\.tsx$/.test(f) && !/\.test\./.test(f));
    expect(sources.length).toBeGreaterThan(20);
    let raised = 0;
    for (const f of sources) {
      const n = (read(f).match(/ws-card-raised/g) ?? []).length;
      raised += n;
      expect(n, f).toBeLessThanOrEqual(1);
    }
    // The only raised card of the product is the one shown on the tokens gallery page.
    expect(raised).toBe(1);
    // In the stylesheets only the raised card, the chosen segment and the header after scrolling (UX-09@ds FR 16) take
    // the level-1 shadow. The raised card has two
    // selectors: the gallery's `.ws-card-raised` and the `Card` component's `tone="raised"` (CMP-53 «raised»: one per screen).
    const holders = decls
      .filter((d) => d.property === "box-shadow" && d.value === "var(--ws-shadow-raised)")
      // Design v2 raises every card on the page (DS-09@ds FR 5); this criterion is about v1.
      .filter((d) => !d.selector.startsWith('[data-design="v2"]'));
    expect(holders.map((d) => d.selector).sort()).toEqual(
      [
        ".tx-segment:has(input:checked)",
        ".ws-header[data-scrolled]",
        '.ws-card[data-tone="raised"]',
        ".ws-card-raised",
        ".ws-segmented-option:has(input:checked)",
      ].sort(),
    );
  });

  it("DS-09@poc AC3: the dialog is a top-layer element above the sticky bar, navigation and toast, and the page under the scrim is blurred 2 px", () => {
    expect(find(".ws-dialog", "z-index")).toBeUndefined();
    expect(find(".ws-dialog::backdrop", "background")).toBe("var(--ws-scrim)");
    expect(find(".ws-dialog::backdrop", "backdrop-filter")).toBe("blur(var(--ws-scrim-blur))");
    expect(vars.get("--ws-scrim-blur")).toBe(`${SCRIM_BLUR}px`); // 2 px: pinned in tokens.test.ts
    // A dialog sits in the browser's top layer, above any z-index; the page layers it covers are all below 1000.
    expect(Math.max(z(".ws-header"), z(".ws-toast"), z(".ws-menu"))).toBeLessThan(layers["layer-top"]);
  });

  it("DS-09@poc AC4: the focused «Перейти до вмісту» link is on layer 1000, at least 44 px tall, and fixed above every page layer", () => {
    expect(z(".ws-skip")).toBe(1000);
    expect(find(".ws-skip", "position")).toBe("fixed");
    expect(find(".ws-skip", "min-height")).toBe("var(--ws-touch-target)");
    expect(layout["touch-target"]).toBeGreaterThanOrEqual(44);
    // Only the floating full-value tooltip shares layer 1000 (FR 7); every other page layer is below it.
    for (const d of decls.filter(
      (x) => x.property === "z-index" && ![".ws-skip", ".ws-tooltip"].includes(x.selector),
    ))
      expect(px(d.value), d.selector).toBeLessThan(1000);
    expect(find(".ws-skip:focus", "transform")).toBe("none");
  });

  it("DS-09@poc AC6: the dialog in the light theme — radius 16, shadow-dialog, scrim 0.36, a 2 px blur behind", () => {
    expect(radius(".ws-dialog")).toBe(16);
    expect(find(".ws-dialog", "box-shadow")).toBe("var(--ws-shadow-dialog)");
    // The light values (shadow-dialog, scrim 0.36) are pinned in tokens.test.ts.
    expect(v1Vars.get("--ws-shadow-dialog")).toBe(shadows["shadow-dialog"].light);
    expect(vars.get("--ws-scrim")).toBe(colors.scrim.light);
    expect(find(".ws-dialog::backdrop", "background")).toBe("var(--ws-scrim)");
    expect(find(".ws-dialog::backdrop", "backdrop-filter")).toBe("blur(var(--ws-scrim-blur))");
  });
});
