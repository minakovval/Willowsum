import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, type Page } from "@playwright/test";
import { DESIGN_ATTRIBUTE, DESIGN_QUERY_PARAM } from "@willowsum/ui/tokens";
import { findContrastProblems, type ContrastProblem } from "./contrast.ts";
import { findTargetProblems, type TargetProblem } from "./targets.ts";

/**
 * Release ds, row E2: the accessibility check of a rendered page in design v2 — axe-core with the WCAG 2.2 AA rule sets
 * of DS-06@ds AC2 (serious and critical only) plus the contrast check of contrast.ts (text 4.5 : 1, interface elements
 * 3 : 1, NFR-08@ds FR 3), in the light or the dark theme (DS-11@ds FR 10), and in the light theme the tap area and icon
 * hint checks of targets.ts (geometry does not depend on the theme). What a page shows becomes stable finding keys:
 * `axe|<rule>|<element path>`, `contrast|<kind>|<element path>`, `target|<element path>` and `hint|<element path>`,
 * compared with a baseline that only shrinks (a11y-v2-baseline.json).
 * axe-core is the design system's own pinned copy (packages/ui), loaded into the page by evaluation, so the app's
 * Content-Security-Policy stays as it is.
 */
export type Theme = "light" | "dark";
export const THEMES: readonly Theme[] = ["light", "dark"];
/** DS-06@ds AC2: «набори wcag2a, wcag2aa, wcag21aa, wcag22aa». */
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] as const;
export const BLOCKING_IMPACTS = ["serious", "critical"] as const;

const AXE_SOURCE = readFileSync(
  createRequire(new URL("../../../packages/ui/package.json", import.meta.url)).resolve("axe-core/axe.min.js"),
  "utf8",
);

/** `/?design=v2#/planning/budget`: theme-init.js puts the version on the root before the first paint. */
export const v2Url = (path: string): string => `/?${DESIGN_QUERY_PARAM}=v2#${path}`;

export interface AxeViolation {
  readonly rule: string;
  readonly impact: string;
  readonly help: string;
  readonly targets: string[];
}

/** axe-core on the whole document; only serious and critical violations. */
export async function runAxe(page: Page): Promise<AxeViolation[]> {
  if (!(await page.evaluate(() => "axe" in window))) await page.evaluate(AXE_SOURCE);
  return page.evaluate(
    async ({ tags, impacts }) => {
      type Result = {
        violations: {
          id: string;
          impact: string | null;
          help: string;
          nodes: { target: unknown[] }[];
        }[];
      };
      const axe = (window as unknown as { axe: { run: (ctx: Document, o: object) => Promise<Result> } }).axe;
      // The gallery's contrast table draws non-text colour pairs with letters (`data-contrast-kind="ui"`): they are
      // held to 3 : 1 by contrast.ts, so axe's text rule does not judge them.
      const result = await axe.run({ exclude: [["[data-contrast-kind='ui']"]] } as unknown as Document, {
        runOnly: { type: "tag", values: tags },
        resultTypes: ["violations"],
      });
      return result.violations
        .filter((v) => v.impact !== null && impacts.includes(v.impact))
        .map((v) => ({
          rule: v.id,
          impact: v.impact as string,
          help: v.help,
          targets: v.nodes.map((n) => n.target.map(String).join(" ")),
        }));
    },
    { tags: [...AXE_TAGS], impacts: [...BLOCKING_IMPACTS] as string[] },
  );
}

/** The part of an id React `useId` generates («r1», `:r1:`, `_r_kd_`): it says nothing stable about the element. */
const GENERATED_ID = /«r[0-9a-z]+»|:r[0-9a-z]+:|_r_[0-9a-z]+_/g;
/** Generated parts are dropped from ids (`#ws-date_r_kd_-control` → `#ws-date-control`); an id left empty goes. */
export function stablePath(element: string): string {
  return element.replace(/#[^\s.>]+/g, (id) => {
    const bare = id.replace(GENERATED_ID, "");
    return /^#[A-Za-z][\w-]*$/.test(bare) && !/^#r\d/.test(bare) ? bare : "";
  });
}

/** An axe finding is its rule and the element it names, so a new element breaking a listed rule is a new finding. */
export const axeKey = (rule: string, target: string): string => `axe|${rule}|${stablePath(target)}`;

const targetKey = (p: TargetProblem): string => `${p.kind}|${stablePath(p.element)}`;

export function findingKeys(
  axe: readonly AxeViolation[],
  contrast: readonly ContrastProblem[],
  targets: readonly TargetProblem[] = [],
): string[] {
  const keys = new Set<string>();
  for (const v of axe) for (const t of v.targets) keys.add(axeKey(v.rule, t));
  for (const p of contrast) keys.add(`contrast|${p.kind}|${stablePath(p.element)}`);
  for (const p of targets) keys.add(targetKey(p));
  return [...keys].sort();
}

/**
 * The page is the requested version and theme, loaded and still: no request or loading region left (the gallery shows
 * its loading states on purpose), fonts ready, no finite transition running.
 */
export async function settle(page: Page, theme: Theme): Promise<void> {
  await expect(page.locator("html")).toHaveAttribute(DESIGN_ATTRIBUTE, "v2");
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("[aria-busy='true']:not(main.gallery [aria-busy])")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity)
            .length,
      ),
    )
    .toBe(0);
}

export interface Measured {
  readonly keys: string[];
  /** Keys of hit areas too close to 44 px to judge (targets.ts); not in `keys`. */
  readonly borderline: string[];
  /** The details of every finding, for the failure message. */
  readonly detail: string;
}

/** Every check on the page as it is now. */
export async function measure(page: Page): Promise<Measured> {
  const axe = await runAxe(page);
  // NFR-08@ds FR 3: the value of a disabled field is held to 4.5 : 1 too.
  const contrast: ContrastProblem[] = await page.evaluate(findContrastProblems, {
    disabledFieldValues: true,
  });
  // One line per finding key with an example (a grid repeats the same cell hundreds of times).
  const lines = new Map<string, string>();
  for (const v of axe)
    for (const t of v.targets)
      if (!lines.has(axeKey(v.rule, t))) lines.set(axeKey(v.rule, t), `(${v.impact}: ${v.help}) at ${t}`);
  for (const p of contrast) {
    const key = `contrast|${p.kind}|${stablePath(p.element)}`;
    if (!lines.has(key))
      lines.set(key, `«${p.text}» ${p.ratio} < ${p.required} (${p.foreground} on ${p.background})`);
  }
  // Last: it scrolls the page.
  const dark = await page.evaluate(() => document.documentElement.getAttribute("data-theme") === "dark");
  const targets: TargetProblem[] = dark ? [] : await page.evaluate(findTargetProblems);
  const real = targets.filter((p) => !p.borderline);
  const borderline = [...new Set(targets.filter((p) => p.borderline).map(targetKey))].sort();
  for (const p of real) if (!lines.has(targetKey(p))) lines.set(targetKey(p), p.detail);
  const detail = [...lines].map(([k, v]) => `${k} ${v}`).join("\n");
  return { keys: findingKeys(axe, contrast, real), borderline, detail };
}

/**
 * The baseline: page key (`<state>|<theme>|<route>`) → finding key → the row or follow-up that owns the fix (a C row of
 * release ds, E1, or «дефект #<issue>» — a defect with the issue the lead opened). It only shrinks: a new finding fails, a fixed one that is
 * still listed fails too.
 */
export type Baseline = Record<string, Record<string, string>>;
export const OWNER = /^(C[1-7][a-c]?|E1|дефект #\d+)$/;
export const pageKey = (state: string, theme: Theme, route: string): string => `${state}|${theme}|${route}`;

export function compare(
  found: readonly string[],
  listed: Record<string, string> | undefined,
  borderline: readonly string[] = [],
) {
  const known = Object.keys(listed ?? {});
  return {
    added: found.filter((k) => !known.includes(k)),
    stale: known.filter((k) => !found.includes(k) && !borderline.includes(k)),
  };
}
