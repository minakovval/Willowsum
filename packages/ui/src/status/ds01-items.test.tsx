import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { colors, CHART_CATEGORY_PALETTE } from "../tokens/index.ts";
import { ErrorState } from "../states/ErrorState.tsx";
import { NO_MARKER, STATUS_DICTIONARY } from "./dictionary.ts";
import { DeviationMark } from "./DeviationMark.tsx";
import { deviation, overLevel, usageFill, usageState } from "./rules.ts";
import { StatusMark } from "./StatusMark.tsx";
import { UsageStatus } from "./UsageStatus.tsx";

/**
 * DS-01@poc (principles of the interface), the part the design system owns in code: a value is never carried by
 * colour alone (FR 6, AC3), the one limit-usage scale (FR 25, AC17) and the better / worse colour of a deviation
 * (FR 26). Items about the whole app are in `apps/web/src/ds01-*.test.tsx`.
 */
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00a0\u202f]/g, " ").trim();
const wrap = (ui: React.ReactElement) => render(<I18nProvider initialLocale="uk">{ui}</I18nProvider>);
const visible = (root: ParentNode) =>
  norm(
    [...root.querySelectorAll('[aria-hidden="true"]')]
      .filter((n) => !n.querySelector('[aria-hidden="true"]'))
      .map((n) => n.textContent)
      .join(" "),
  );

afterEach(cleanup);

describe("DS-01@poc FR 6: a value is never carried by colour alone", () => {
  it("DS-01@poc FR 6: every status of the dictionary has a marker from ✓ ! ✕ i • (or an arrow, a dash, a number) and a word", () => {
    const allowed = new Set(["✓", "!", "✕", "i", "•", "▲▼", "▲", "▼", "—", "–", "№"]);
    for (const e of STATUS_DICTIONARY) {
      if (NO_MARKER.includes(e.id)) continue;
      expect(allowed.has(e.marker), `${e.id}: «${e.marker}»`).toBe(true);
    }
    const { container } = wrap(<StatusMark id="a.almost" params={{ percent: "86 %" }} />);
    expect(visible(container)).toBe("! майже вичерпано · 86 %");
  });

  it("DS-01@poc FR 6, AC3: a change of an amount is an arrow ▲ ▼ or a dash «—» without the colour: the marker is in the text", () => {
    const up = wrap(
      <DeviationMark currency="EUR" value="550.2" base="500" kind="expense" amount="50,20 €" />,
    );
    expect(visible(up.container)).toBe("▲ 50,20 €");
    cleanup();
    const down = wrap(<DeviationMark currency="EUR" value="580" base="620" kind="expense" amount="40 €" />);
    expect(visible(down.container)).toBe("▼ 40 €");
    cleanup();
    const same = wrap(<DeviationMark currency="EUR" value="5600" base="5600" kind="income" amount="0 €" />);
    expect(visible(same.container)).toBe("—");
  });

  it("DS-01@poc FR 6, AC3: an error is the word «Помилка» with the marker «✕» in `loss`", () => {
    const { container } = wrap(<ErrorState text="Не вдалося завантажити." onRetry={() => {}} />);
    const title = container.querySelector(".ws-state-title")!;
    expect(norm(title.textContent)).toBe("✕ Помилка");
    expect(title.querySelector('[aria-hidden="true"]')!.textContent).toContain("✕");
  });

  it("DS-01@poc AC3: a status is told by its marker and word; the six usage states each have their own", () => {
    const states = [
      ["a.notStarted", "•"],
      ["a.remaining", "•"],
      ["a.almost", "!"],
      ["a.limitReached", "✓"],
      ["a.exhausted", "!"],
      ["a.over", "✕"],
    ] as const;
    for (const [id, marker] of states) {
      const { container } = wrap(<StatusMark id={id} params={{ percent: "86 %" }} />);
      expect(visible(container).startsWith(marker), id).toBe(true);
      expect(visible(container).length, id).toBeGreaterThan(2);
      cleanup();
    }
  });
});

describe("DS-01@poc FR 25: one scale of limit usage", () => {
  it("DS-01@poc FR 25: the gradient stops and the eight overspend shades are the values of the requirement", () => {
    // The values are pinned in tokens/tokens.test.ts («DS-01@poc FR 25 and FR 26 …»); here: the five stops and
    // the eight shades are tokens of their own, each a distinct colour, and the fill names the stop token.
    const light = (n: keyof typeof colors) => colors[n].light.toUpperCase();
    const stops = (["usage-0", "usage-30", "usage-55", "usage-75", "usage-95"] as const).map(light);
    const shades = ([1, 2, 3, 4, 5, 6, 7, 8] as const).map((i) => light(`over-${i}`));
    expect(new Set(stops).size).toBe(5);
    expect(new Set(shades).size).toBe(8);
    expect(usageFill("30")).toContain("var(--ws-usage-30)");
    expect(usageFill("30")).toContain("in oklch");
    expect(usageFill("99")).toBe("var(--ws-usage-95)");
  });

  it("DS-01@poc FR 25: the states — 0 «не почато», below 80 % «є залишок», 80 % to below 100 % «майже вичерпано», exactly 100 % «ліміт вичерпано» (mandatory) or «вичерпано», above «перевищено»", () => {
    expect(usageState("0", "100", false)).toBe("notStarted");
    expect(usageState("79.99", "100", false)).toBe("remaining");
    expect(usageState("80", "100", false)).toBe("almost");
    expect(usageState("99.99", "100", false)).toBe("almost");
    expect(usageState("100", "100", true)).toBe("limitReached");
    expect(usageState("100", "100", false)).toBe("exhausted");
    expect(usageState("100.01", "100", false)).toBe("over");
  });

  it("DS-01@poc FR 25: the overspend level is the share of the sum of optional limits: 5 / 10 / 20 / 50 / 100 / 200 / 500 %, no optional limits — level 8", () => {
    const at = (pct: string) => overLevel(pct, "100");
    expect([at("4.99"), at("5"), at("10"), at("20"), at("50"), at("100"), at("200"), at("500")]).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(overLevel("1", "0")).toBe(8);
  });

  it("DS-01@poc AC17: «Транспорт» 100 of 10, «Кафе» 1000 of 500, «Подорожі» 2600 of 200 (optional limits 2000), «Оренда» 900 of 900 mandatory, «Одяг» 30 of 100", () => {
    const row = (spent: string, limit: string, mandatory = false) =>
      wrap(<UsageStatus spent={spent} limit={limit} mandatory={mandatory} optionalLimits="2000" />).container
        .firstElementChild as HTMLElement;
    const fillOf = (el: HTMLElement) =>
      el.querySelector<HTMLElement>(".ws-usage-fill")!.style.backgroundColor;
    const sub = (el: HTMLElement) => norm(el.querySelector(".ws-usage-sub")!.textContent);
    const tail = (el: HTMLElement) => el.querySelector<HTMLElement>(".ws-usage-tail")!.style.inlineSize;

    const transport = row("100", "10");
    expect(transport.dataset.level).toBe("1"); // 90 / 2000 = 4,5 %
    expect(fillOf(transport)).toBe("var(--ws-over-1)");
    expect(norm(transport.querySelector(".ws-status")!.textContent)).toContain("перевищено");
    expect(visible(transport)).toContain("✕");
    expect(sub(transport)).toBe("900 % понад ліміт");
    cleanup();

    const cafe = row("1000", "500");
    expect(cafe.dataset.level).toBe("4"); // 500 / 2000 = 25 %
    expect(fillOf(cafe)).toBe("var(--ws-over-4)");
    expect(sub(cafe)).toBe("100 % понад ліміт");
    cleanup();

    const travel = row("2600", "200");
    expect(travel.dataset.level).toBe("6"); // 2400 / 2000 = 120 %
    expect(fillOf(travel)).toBe("var(--ws-over-6)");
    expect(sub(travel)).toBe("1 200 % понад ліміт");
    expect(tail(travel)).toBe("calc(var(--ws-space-1) * 6)");
    cleanup();

    const rent = row("900", "900", true);
    expect(rent.dataset.state).toBe("limitReached");
    expect(norm(rent.querySelector(".ws-status")!.textContent)).toContain("ліміт вичерпано");
    expect(visible(rent)).toContain("✓");
    expect(fillOf(rent)).toBe("var(--ws-ink-muted)");
    expect(sub(rent)).toBe("використано 100 % ліміту");
    cleanup();

    const clothes = row("30", "100");
    expect(clothes.dataset.state).toBe("remaining");
    expect(visible(clothes)).toContain("•");
    expect(fillOf(clothes)).toContain("var(--ws-usage-30)");
    expect(sub(clothes)).toBe("використано 30 % ліміту");
  });
});

describe("DS-01@poc FR 26: the colour of a deviation is «краще» or «гірше», not the direction", () => {
  it("DS-01@poc FR 26: less spending is green, more income is green; the opposite is red; «без змін» is `brand` «—»", () => {
    expect(deviation("580", "620", "expense", "EUR")).toMatchObject({ state: "slightlyBetter", arrow: "▼" });
    expect(deviation("700", "620", "expense", "EUR")).toMatchObject({ state: "worse", arrow: "▲" });
    expect(deviation("700", "620", "income", "EUR")).toMatchObject({ state: "better", arrow: "▲" });
    expect(deviation("5600", "5600", "income", "EUR")).toMatchObject({ state: "unchanged", arrow: null });
    const { container } = wrap(
      <DeviationMark currency="EUR" value="5600" base="5600" kind="income" amount="0 €" />,
    );
    expect(container.querySelector(".ws-status")!.getAttribute("data-ink")).toBe("brand");
  });

  it("DS-01@poc FR 26: the soft steps have the token values; 10,04 % shown as «10,0 %» is soft, 10,06 % shown as «10,1 %» is saturated", () => {
    // The soft steps are tokens of their own, in both themes distinct from the saturated step; the values are
    // pinned in tokens/tokens.test.ts («DS-01@poc FR 25 and FR 26 …»).
    for (const theme of ["light", "dark"] as const) {
      expect(colors["gain-soft"][theme], theme).not.toBe(colors.gain[theme]);
      expect(colors["loss-soft"][theme], theme).not.toBe(colors.loss[theme]);
    }
    expect(deviation("550.2", "500", "expense", "EUR")).toEqual({
      state: "slightlyWorse",
      arrow: "▲",
      percent: "10.0",
    });
    expect(deviation("550.3", "500", "expense", "EUR")).toEqual({
      state: "worse",
      arrow: "▲",
      percent: "10.1",
    });
  });
});

describe("DS-01@poc FR 32: the palette of categorical series", () => {
  it("DS-01@poc FR 32: eight different tones `chart-cat-1` … `chart-cat-8`, without the grey `chart-other` and the blue `brand`", () => {
    expect(CHART_CATEGORY_PALETTE).toHaveLength(8);
    const values = CHART_CATEGORY_PALETTE.map((n) => colors[n].light.toUpperCase());
    expect(new Set(values).size).toBe(8);
    expect(values).not.toContain(colors["chart-other"].light.toUpperCase());
    expect(values).not.toContain(colors.brand.light.toUpperCase());
    // The chart-other value is pinned in tokens/tokens.test.ts.
  });

  it("DS-01@poc FR 32: the plan, budget and goal-target lines are one neutral dark `chart-reference`: ink at 60 %", () => {
    const ink = [1, 3, 5].map((i) => parseInt(colors.ink.light.slice(i, i + 2), 16)).join(", ");
    expect(colors["chart-reference"].light).toBe(`rgba(${ink}, 0.6)`); // values pinned in tokens/tokens.test.ts
    expect(colors["chart-reference"].usage).toMatch(/dash 4\/4/);
    expect(colors["chart-reference"].usage).toMatch(/budget dash 12\/4/);
  });
});
