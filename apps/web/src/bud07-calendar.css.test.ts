import { readFileSync } from "node:fs";
import { join } from "node:path";

/** BUD-07 calendar: jsdom has no layout, so the rules are read. */
const css = readFileSync(join(import.meta.dirname, "app.css"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\s+/g, " ");

describe("the calendar of «Регулярні платежі»", () => {
  it("BUD-07@poc: does not clip the day's list, whatever `.rec-card` says", () => {
    expect(css).toMatch(/\.rec-calendar \{ overflow: visible; \}/);
    expect(css.indexOf(".rec-calendar {")).toBeGreaterThan(css.indexOf(".rec-card {"));
  });

  it("BUD-07@poc: takes «ще N» out of the flow of its day, so the days keep one height", () => {
    expect(css).toMatch(/\.rec-cal-cell \{ position: relative;/);
    expect(css).toMatch(/\.rec-cal-more \{ position: absolute;/);
    expect(css).toMatch(/\.rec-cal-more \.ws-popover-host > button \{ min-height: var\(--ws-space-5\);/);
  });

  it("BUD-07@poc: puts the marker beside the name, so a long amount can't grow the day", () => {
    expect(css).toMatch(/\.rec-cal-cell > \.rec-cal-items > \.rec-cal-item \{ display: grid;/);
    expect(css).toMatch(/> \.rec-cal-amount \{ grid-area: 2 \/ 1 \/ auto \/ -1; white-space: nowrap; \}/);
  });
});
