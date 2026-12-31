import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { UsageStatus } from "./UsageStatus.tsx";

/**
 * DS-01@poc AC22, the structure the design system owns: in a budget category row the usage bar (CMP-55) is a block of
 * its own, and the status word with its percent is a separate line under it — never text laid over the bar. The
 * geometry at 1280 px is checked in the browser (apps/web/e2e/ds01-budget-rows.spec.ts).
 */
afterEach(cleanup);
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00a0\u202f]/g, " ").trim();
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at) + 1);
};

describe("DS-01@poc AC22: the bar of a budget category row has its own row", () => {
  it("DS-01@poc AC22: «майже вичерпано · 86 %» — the bar is the first block, empty of text; the word and percent are the next one", () => {
    const { container } = render(
      <I18nProvider initialLocale="uk">
        <UsageStatus spent="430" limit="500" name="Кафе і ресторани" currency="EUR" />
      </I18nProvider>,
    );
    const usage = container.querySelector(".ws-usage")!;
    expect(usage.getAttribute("data-state")).toBe("almost");
    const [track, status, ...rest] = [...usage.children];
    expect(track!.className).toBe("ws-usage-track");
    // Nothing that reads is inside the bar: only the fill.
    expect(norm(track!.textContent)).toBe("");
    expect([...track!.children].map((c) => c.className)).toEqual(["ws-usage-fill"]);
    expect(status!.classList.contains("ws-status")).toBe(true);
    expect(norm(status!.textContent)).toMatch(/майже вичерпано · 86 %$/);
    // The word already names the share, so no second line repeats it (DS-01@PoC FR 25).
    expect(rest).toEqual([]);
    // A column: the bar, then the status, one under the other, never side by side or stacked on each other.
    expect(rule(".ws-usage")).toMatch(/display: flex;[^}]*flex-direction: column;/);
    expect(rule(".ws-usage-track")).toContain("inline-size: 100%;");
    expect(rule(".ws-usage-track")).not.toMatch(/position: absolute/);
  });
});
