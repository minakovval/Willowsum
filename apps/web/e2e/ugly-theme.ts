/* eslint-disable no-restricted-syntax -- U1 writes garish colour literals into the page and compares computed colours: the literals are the test data. */
import { readFileSync } from "node:fs";

/**
 * U1 (release ui-base): the «ugly theme» check. The test swaps the colour, spacing and radius tokens of
 * packages/ui/src/styles/tokens.css for garish values (on the page, from the test only: nothing here is imported by
 * the app or the design system, so no production build carries it) and compares the computed styles before and after.
 * A property that did not change is not drawn from a token: it holds a hard-coded value.
 */

const TOKENS_CSS = new URL("../../../packages/ui/src/styles/tokens.css", import.meta.url);
const COLOUR = /^(#[0-9a-f]{3,8}|rgba?\(.*\)|hsla?\(.*\))$/i;

export interface TokenOverride {
  readonly name: string;
  readonly value: string;
}

/** The spacing tokens of the shell (DS-09@ds FR 8): gaps and margins with their own values, not steps of the space scale. */
const SHELL_SPACING = /^--ws-shell-[a-z-]*(inset|gap|top)$/;

/** The garish replacement for every colour, spacing and radius token of the stylesheet text (var() aliases are left to follow). */
export function ugliedTokens(css: string): TokenOverride[] {
  const seen = new Set<string>();
  const out: TokenOverride[] = [];
  let colours = 0;
  for (const m of css.matchAll(/^\s*(--ws-[a-z0-9-]+):\s*([^;]+);/gm)) {
    const name = m[1] as string;
    const value = (m[2] as string).trim();
    if (seen.has(name)) continue;
    if (/^--ws-space-\d+$/.test(name))
      out.push({ name, value: `${5 + 7 * Number(name.split("-").pop())}px` });
    else if (SHELL_SPACING.test(name)) out.push({ name, value: `${81 + 2 * out.length}px` });
    // The gap between tabs is a spacing token under a name of its own (`tab-gap`).
    else if (name === "--ws-tab-gap") out.push({ name, value: "61px" });
    else if (/^--ws-radius-[a-z0-9-]+$/.test(name)) out.push({ name, value: `${21 + 2 * out.length}px` });
    else if (COLOUR.test(value)) out.push({ name, value: `hsl(${(colours++ * 47) % 360} 100% 50%)` });
    else continue;
    seen.add(name);
  }
  return out;
}

export function readUgliedTokens(): TokenOverride[] {
  return ugliedTokens(readFileSync(TOKENS_CSS, "utf8"));
}

export interface Hardcoded {
  readonly selector: string;
  readonly property: string;
}

/**
 * Runs in the page. Takes the computed styles, swaps the tokens, takes them again and returns the properties that
 * did not move. A colour is blamed on the element that sets it (an inherited text colour is not repeated down the
 * tree); a zero, an auto or a transparent value says nothing and is skipped. Selectors have no line numbers or
 * positions: the tag and classes of the element and its two nearest ancestors.
 */
export function findHardcoded(overrides: readonly TokenOverride[]): Hardcoded[] {
  const sides = ["top", "right", "bottom", "left"] as const;
  const corners = ["top-left", "top-right", "bottom-right", "bottom-left"] as const;
  const props = [
    "color",
    "background-color",
    ...sides.flatMap((s) => [`border-${s}-color`, `padding-${s}`, `margin-${s}`]),
    ...corners.map((c) => `border-${c}-radius`),
    "row-gap",
    "column-gap",
  ];
  const all = Array.from(document.body.querySelectorAll("*")).filter(
    (e) => e.getClientRects().length > 0 && !(e instanceof SVGElement && e.tagName !== "svg"),
  );
  const snap = () =>
    all.map((e) => {
      const cs = getComputedStyle(e);
      const parent = e.parentElement ? getComputedStyle(e.parentElement) : null;
      const m = new Map<string, string>();
      for (const p of props) {
        const v = cs.getPropertyValue(p);
        if (p === "color" && parent && parent.getPropertyValue("color") === v) continue;
        if (
          p.startsWith("border-") &&
          p.endsWith("-color") &&
          cs.getPropertyValue(p.replace("color", "width")) === "0px"
        )
          continue;
        // A native radio or checkbox gets its radius from the browser's own stylesheet (50 % in Chrome 158, nothing in
        // Chrome 153): the value is not the author's and differs between browser versions, so it says nothing.
        if (
          p.endsWith("-radius") &&
          e instanceof HTMLInputElement &&
          (e.type === "radio" || e.type === "checkbox")
        )
          continue;
        if (v === "" || v === "0px" || v === "auto" || v === "normal" || v === "rgba(0, 0, 0, 0)") continue;
        m.set(p, v);
      }
      return m;
    });
  // A colour transition (a button's background) would still hold the old value when the tokens are swapped and the
  // second snapshot is taken in the same frame, and blame a token-driven value as hard-coded: no transitions meanwhile.
  const noMotion = document.createElement("style");
  noMotion.textContent = "*,*::before,*::after{transition:none!important}";
  document.head.append(noMotion);
  const before = snap();
  const root = document.documentElement;
  for (const o of overrides) root.style.setProperty(o.name, o.value, "important");
  const after = snap();
  for (const o of overrides) root.style.removeProperty(o.name);
  noMotion.remove();
  const label = (e: Element) =>
    e.tagName.toLowerCase() +
    Array.from(e.classList)
      .sort()
      .map((c) => `.${c}`)
      .join("");
  const found = new Map<string, Hardcoded>();
  all.forEach((e, i) => {
    const chain = [e, e.parentElement, e.parentElement?.parentElement]
      .filter((x): x is Element => x != null && x !== document.body && x !== document.documentElement)
      .map(label);
    const selector = chain.reverse().join(" > ");
    for (const [p, v] of before[i] as Map<string, string>) {
      if ((after[i] as Map<string, string>).get(p) !== v) continue;
      const property = p.endsWith("-radius")
        ? "border-radius"
        : p.replace(/-(top|right|bottom|left)(-color)?$/, "-*$2");
      found.set(`${selector}|${property}`, { selector, property });
    }
  });
  return [...found.values()];
}

/** The baseline key: page and selector and property, no line numbers. */
export function violationKey(page: string, v: Hardcoded): string {
  return `${page}|${v.selector}|${v.property}`;
}

export interface Verdict {
  /** In the page, not in the baseline: a new hard-coded value. */
  readonly added: string[];
  /** In the baseline, gone from the page: the baseline must be shortened. */
  readonly stale: string[];
}

/** Compares the keys found on a page with that page's baseline keys (the baseline only shrinks, never grows). */
export function compareToBaseline(found: readonly string[], baseline: readonly string[]): Verdict {
  const f = new Set(found);
  const b = new Set(baseline);
  return { added: [...f].filter((k) => !b.has(k)).sort(), stale: [...b].filter((k) => !f.has(k)).sort() };
}
