import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { goalProgressColour } from "../chart/math.ts";
import { space } from "../tokens/spacing.ts";
import { RingProgress, type RingProgressProps } from "./RingProgress.tsx";

/** CMP-49@ds: markup, text, ARIA, edge cases. Sizes and colours of the parts are in `RingProgress.css.test.ts`. */

const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
function ring(props: Partial<RingProgressProps> & { percent: number }, locale: "uk" | "en" = "uk") {
  return render(
    <I18nProvider initialLocale={locale}>
      <RingProgress label="Відпустка" goal {...props} />
    </I18nProvider>,
  ).container;
}
const arc = (c: HTMLElement) => c.querySelector<SVGCircleElement>(".ws-ring-arc");
const track = (c: HTMLElement) => c.querySelector<SVGCircleElement>(".ws-ring-track")!;
const colour = (c: HTMLElement) => arc(c)!.style.getPropertyValue("--ws-ring-arc");
const centre = (c: HTMLElement) => norm(c.querySelector(".ws-ring-value")!.textContent);
const circumference = (size: number) => 2 * Math.PI * ((size - space["space-2"]) / 2);
/** The share of the circle the arc covers, 0 … 1 (no dash pattern: the whole circle). */
function share(c: HTMLElement, size = 96) {
  const dash = arc(c)!.getAttribute("stroke-dasharray");
  return dash === null ? 1 : parseFloat(dash) / circumference(size);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CMP-49@ds: the goal progress ring", () => {
  it("CMP-49@ds AC1: a goal at 62 % has an arc of 62 % in the goal scale colour at 62 % and «62 %» in the centre", () => {
    const c = ring({ percent: 62 });
    expect(share(c)).toBeCloseTo(0.62, 4);
    expect(colour(c)).toBe(goalProgressColour(62));
    expect(colour(c)).toMatch(/goal-80.*goal-55/);
    expect(centre(c)).toBe("62 %");
  });

  it("CMP-49@ds AC1, AC2: a reached goal is a full `goal-100` arc with «Готово», at 100 % and above it", () => {
    for (const percent of [100, 130]) {
      const c = ring({ percent });
      expect(share(c)).toBe(1);
      expect(colour(c)).toBe("var(--ws-goal-100)");
      expect(centre(c)).toBe("Готово");
      expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
      cleanup();
    }
    expect(centre(ring({ percent: 100 }, "en"))).toBe("Done");
  });

  it("CMP-49@ds AC3: not a goal, the arc is `brand` at any percent: no goal scale, no amber", () => {
    for (const percent of [40, 100]) {
      const c = ring({ percent, goal: false });
      expect(colour(c)).toBe("var(--ws-brand)");
      cleanup();
    }
  });

  it("CMP-49@ds AC4: the progressbar is named, has 0 … 100 and speaks «Відпустка, 62 %»", () => {
    ring({ percent: 62 });
    const bar = screen.getByRole("progressbar", { name: "Відпустка" });
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("100");
    expect(bar.getAttribute("aria-valuenow")).toBe("62");
    expect(norm(bar.getAttribute("aria-valuetext"))).toBe("Відпустка, 62 %");
    expect(bar.getAttribute("tabindex")).toBeNull();
  });

  it("CMP-49@ds AC4: a ring that is a link takes the focus and is named by the goal and the percent", () => {
    ring({ percent: 62, href: "#goal" });
    const link = screen.getByRole("link", { name: /Відпустка,\s62\s%/ });
    expect(link.getAttribute("href")).toBe("#goal");
    link.focus();
    expect(document.activeElement).toBe(link);
    expect(link.querySelector("[tabindex]")).toBeNull();
  });

  it("CMP-49@ds FR 1: the ring is a square of the given size, 96 px by default, with the arc starting at the top", () => {
    for (const size of [undefined, 64]) {
      const c = ring({ percent: 25, ...(size ? { size } : {}) });
      const px = size ?? 96;
      const svg = c.querySelector("svg")!;
      expect(svg.getAttribute("width")).toBe(String(px));
      expect(svg.getAttribute("height")).toBe(String(px));
      expect(track(c).getAttribute("r")).toBe(String((px - space["space-2"]) / 2));
      expect(arc(c)!.getAttribute("r")).toBe(track(c).getAttribute("r"));
      expect(arc(c)!.getAttribute("transform")).toBe(`rotate(-90 ${px / 2} ${px / 2})`);
      expect(share(c, px)).toBeCloseTo(0.25, 4);
      cleanup();
    }
  });

  it("CMP-49@ds FR 2: 0 % shows the track only, so a round cap leaves no dot", () => {
    for (const percent of [0, -5, Number.NaN]) {
      const c = ring({ percent });
      expect(track(c)).not.toBeNull();
      expect(arc(c)).toBeNull();
      expect(centre(c)).toBe("0 %");
      expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0");
      cleanup();
    }
  });

  it("CMP-49@ds FR 2: 99.6 % is not «100 %» and not «Готово»: the percent is rounded down, as the goals pass it to the linear bar", () => {
    const c = ring({ percent: 99.6 });
    expect(centre(c)).toBe("99 %");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("99");
    expect(share(c)).toBeLessThan(1);
  });

  it("CMP-49@ds FR 3: the label stands under the ring; cut off, it takes the focus and shows a tooltip; fitting, neither", () => {
    const label = () => document.querySelector<HTMLElement>(".ws-ring-label")!;
    ring({ percent: 40 });
    expect(label().textContent).toBe("Відпустка");
    expect(label().getAttribute("tabindex")).toBeNull();
    cleanup();
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(96);
    ring({ percent: 40 });
    expect(label().getAttribute("tabindex")).toBe("0");
    fireEvent.focus(label());
    expect(screen.getByRole("tooltip").textContent).toBe("Відпустка");
  });

  it("CMP-49@ds FR 3: in a link a cut label gives the tooltip to the link itself, with no second focus stop", () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(96);
    ring({ percent: 40, href: "#goal" });
    const link = screen.getByRole("link");
    expect(link.querySelector("[tabindex]")).toBeNull();
    fireEvent.focus(link);
    expect(screen.getByRole("tooltip").textContent).toBe("Відпустка");
  });

  it("CMP-49@ds FR 3: a link whose label fits has no tooltip", () => {
    ring({ percent: 40, href: "#goal" });
    fireEvent.focus(screen.getByRole("link"));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("CMP-49@ds FR 2: loading is a skeleton circle of the ring's size, busy, with no value and no link", () => {
    const size = 64;
    const c = ring({ percent: 40, loading: true, size, href: "#goal" });
    expect(c.querySelector(".ws-ring")!.getAttribute("aria-busy")).toBe("true");
    const circle = c.querySelector<HTMLElement>(".ws-skeleton.ws-ring-skeleton")!;
    expect(circle.style.inlineSize).toBe(`${size}px`);
    expect(circle.style.blockSize).toBe(`${size}px`);
    expect(circle.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
