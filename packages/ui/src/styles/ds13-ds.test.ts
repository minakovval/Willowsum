// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations, motion, transitionDurationViolations } from "../tokens/index.ts";

/**
 * DS-13@ds AC1–AC6 and EC1 on the stylesheets, design v2 rules included (release ds, row C7). AC7 and item 10:
 * `tabs/Tabs.motion.test.tsx`; the computed values in a browser: apps/web/e2e/ds13-motion.spec.ts.
 */
const read = (name: string) => readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), "utf8");
const sheets = ["base.css", "components.css", "shell.css"].map(read);
const all = sheets.flatMap((s) => cssDeclarations(s));
const tokensCss = read("tokens.css");
const reduced = all.filter((d) => d.atRules.some((a) => a.includes("prefers-reduced-motion")));
const star = (property: string) =>
  reduced.find((d) => d.selector === "*, *::before, *::after" && d.property === property)?.value;
const moving = all.filter((d) => /^(animation|transition)/.test(d.property));

describe("DS-13@ds motion and reduced motion (stylesheets)", () => {
  it("DS-13@ds AC1: with reduced motion nothing on a chart or elsewhere moves longer than 1 ms, in design v2 too, and the skeleton does not pulse", () => {
    expect(star("animation-duration")).toBe("var(--ws-duration-reduced) !important");
    expect(star("transition-duration")).toBe("var(--ws-duration-reduced) !important");
    expect(motion["duration-reduced"]).toBeLessThanOrEqual(1);
    expect(reduced.find((d) => d.selector === ".ws-skeleton" && d.property === "animation")?.value).toBe(
      "none !important",
    );
    // No rule outside that block is `!important`, so none outlasts it.
    for (const d of moving.filter((m) => !reduced.includes(m)))
      expect(d.value, d.selector).not.toContain("!important");
    expect(
      all.find((d) => d.selector === ".ws-chart, .ws-chart *" && d.property === "animation")?.value,
    ).toBe("none");
  });

  it("DS-13@ds AC2: with reduced motion the spinner stays and turns once in 2.4 s", () => {
    expect(
      reduced.find((d) => d.selector === ".ws-spinner" && d.property === "animation-duration")?.value,
    ).toBe("var(--ws-duration-spinner-reduced) !important");
    expect(motion["duration-spinner-reduced"]).toBe(2400);
    expect(
      all.some((d) => d.selector.includes(".ws-spinner") && d.property === "display" && d.value === "none"),
    ).toBe(false);
  });

  it("DS-13@ds AC3: a button's colour changes on hover in 120–200 ms, and no version of the design sets another time", () => {
    for (const d of all.filter((x) => x.selector.includes(".ws-button") && x.property === "transition"))
      expect(d.value).toBe("background-color var(--ws-duration-interaction) var(--ws-easing-out)");
    for (const sheet of sheets) expect(transitionDurationViolations(sheet)).toEqual([]);
    expect(motion["duration-interaction"]).toBeGreaterThanOrEqual(120);
    expect(motion["duration-interaction"]).toBeLessThanOrEqual(200);
    // The longer time is for the tab underline only.
    expect(
      transitionDurationViolations(".ws-button { transition: color var(--ws-duration-tab-slide); }"),
    ).toHaveLength(1);
    for (const selector of [
      ".ws-tabs-panel::after",
      ".ws-button, .ws-tabs::after",
      ".ws-tabs .ws-tab::after",
    ])
      expect(
        transitionDurationViolations(`${selector} { transition: color var(--ws-duration-tab-slide); }`),
        selector,
      ).toHaveLength(1);
  });

  it("DS-13@ds AC4: a chart shows new data with no appearance animation, in design v2 too", () => {
    for (const d of moving.filter((m) => m.selector.includes("chart")))
      expect(d.value, d.selector).toBe("none");
  });

  it("DS-13@ds AC5: with reduced motion the switch thumb moves at once", () => {
    expect(
      all.find((d) => d.selector === ".ws-switch-track::after" && d.property === "transition")?.value,
    ).toBe("transform var(--ws-duration-interaction) var(--ws-easing-out)");
    expect(tokensCss).toMatch(
      /prefers-reduced-motion: reduce\) \{\s*:root \{[^}]*--ws-duration-interaction: 0\.01ms;/,
    );
    expect(star("transition-duration")).toBe("var(--ws-duration-reduced) !important");
  });

  it("DS-13@ds AC6: one pass of the skeleton takes 1.6 s and nothing flashes more than 3 times a second", () => {
    expect(all.find((d) => d.selector === ".ws-skeleton" && d.property === "animation")?.value).toBe(
      "ws-shimmer var(--ws-duration-skeleton) var(--ws-easing-in-out) infinite",
    );
    expect(motion["duration-skeleton"]).toBe(1600);
    for (const d of all.filter((x) => x.property === "animation" && /infinite/.test(x.value))) {
      const token = /var\(--ws-(duration-[\w-]+)\)/.exec(d.value)?.[1] as keyof typeof motion;
      expect(1000 / motion[token], d.selector).toBeLessThan(3);
    }
  });

  it("DS-13@ds EC1: the setting is read by CSS media queries only, so a change on an open page applies at once", () => {
    expect(reduced.length).toBeGreaterThan(5);
    expect(tokensCss).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
