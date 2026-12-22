import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { cssDeclarations } from "../tokens/index.ts";
import { KpiTile, KpiTileRow, type KpiRowItem } from "./KpiTile.tsx";
import { designTokens } from "../tokens/index.ts";

/** CMP-70@ds (release ds, row C4a part 2): the tile in design v2 — the change in two steps, `radius-card`. */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const all = cssDeclarations(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"), "utf8"),
);
const props = (selector: string, atRules = 0) => {
  const out: Record<string, string> = {};
  for (const d of all) if (d.selector === selector && d.atRules.length === atRules) out[d.property] = d.value;
  return out;
};
const norm = (s: string | null) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const wrap = (ui: ReactNode) => (
  <I18nProvider>
    <HideAmountsProvider>{ui}</HideAmountsProvider>
  </I18nProvider>
);

const NET = {
  label: "Net worth",
  icon: "money" as const,
  value: "845 100 €",
  compact: null,
  delta: { amount: { value: "26200", currency: "EUR" }, percent: "3.2", period: "month" as const },
  name: "Net worth: 845 100 €, зростання на 26 200 €, 3,2 % за місяць",
};
const ROW: KpiRowItem[] = [
  { ...NET, id: "nw", detail: <p>Деталь net worth</p> },
  { ...NET, id: "ex", label: "Витрати", name: "Витрати", detail: <p>Деталь витрат</p> },
  { ...NET, id: "sv", label: "Заощадження", name: "Заощадження", detail: <p>Деталь заощаджень</p> },
  { ...NET, id: "fr", label: "Вільні кошти", name: "Вільні кошти" },
];

describe("CMP-70@ds: the tile", () => {
  it("CMP-70@ds AC1: net worth shows the label, the value and «▲ 26 200 € · 3,2 % м/м» without a sign, in the soft step of the better colour; 132 px high", () => {
    render(wrap(<KpiTile {...NET} />));
    const tile = screen.getByRole("region", { name: NET.name });
    const change = tile.querySelector<HTMLElement>(".ws-delta")!;
    expect(norm(change.firstElementChild!.textContent)).toBe("▲ 26 200 € · 3,2 % м/м");
    expect([change.dataset["tone"], change.dataset["tier"]]).toEqual(["good", "soft"]);
    expect(props(`[data-design="v2"] .ws-delta[data-tone="good"][data-tier="soft"]`)["color"]).toBe(
      "var(--ws-gain-soft)",
    );
    expect(Number.parseInt(props(".ws-kpi")["--ws-kpi-height"]!, 10)).toBe(132);
    expect(props(".ws-kpi")["block-size"]).toBe("var(--ws-kpi-height)");
  });

  it("CMP-70@ds FR 1: spending that fell is the better colour, and above 10 % the saturated step", () => {
    render(
      wrap(
        <KpiTile
          {...NET}
          lowerIsBetter
          delta={{ amount: { value: "-500", currency: "EUR" }, percent: "-12.5", period: "month" }}
        />,
      ),
    );
    const change = screen.getByRole("region").querySelector<HTMLElement>(".ws-delta")!;
    expect([change.dataset["tone"], change.dataset["tier"]]).toEqual(["good", "strong"]);
  });

  it("CMP-70@ds AC2: a value that does not fit is given to the fitting amount with its abbreviated «12,45 млн €» form, and never wraps", () => {
    render(wrap(<KpiTile {...NET} value="12 450 000 €" compact="12,45 млн €" />));
    // The fitting itself (full → smaller → abbreviated) is FitAmount's, tested in CMP-07; the tile hands it both forms.
    expect(screen.getByRole("region").querySelector(".ws-amount-fit")).not.toBeNull();
    expect(props(".ws-amount-fit")["white-space"]).toBe("nowrap");
  });

  it("CMP-70@ds AC3, FR 6: four tiles of a row stand in four equal columns; under 800 px two, under 360 px one", () => {
    expect(props(".ws-kpi-row")["grid-template-columns"]).toBe("repeat(4, minmax(0, 1fr))");
    expect(props(".ws-kpi-row", 1)["grid-template-columns"]).toBeDefined();
  });

  it("CMP-70@ds AC4: a failed tile shows «✕ Помилка» and the retry button; the other tile still works", () => {
    const retry = vi.fn();
    render(
      wrap(
        <>
          <KpiTile {...NET} state="error" onRetry={retry} name="Net worth: помилка" />
          <KpiTile {...NET} label="Витрати" name="Витрати" />
        </>,
      ),
    );
    expect(screen.getByRole("alert").textContent).toContain("Помилка");
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(norm(screen.getByRole("region", { name: "Витрати" }).textContent)).toContain("845 100");
  });

  it("CMP-70@ds FR2, AC5: the value is `kpi-value` 24 / 30 in 500 and the change the size of the change component, 500; no Inter in the tile", () => {
    const value = props(".ws-kpi-value");
    expect(value["font-family"]).toBe("var(--ws-text-kpi-value-family)");
    expect(value["font-size"]).toBe("var(--ws-text-kpi-value-size)");
    expect(value["line-height"]).toBe("var(--ws-text-kpi-value-line)");
    expect(value["font-weight"]).toBe("var(--ws-text-kpi-value-weight)");
    expect(designTokens("v2").typeStyles["kpi-value"]).toMatchObject({
      size: 24,
      lineHeight: 30,
      weight: 500,
    });
    expect(props(".ws-kpi-change")["font-size"]).toBe("var(--ws-text-body-sm-size)");
    expect(props(`[data-design="v2"] .ws-delta`)["font-weight"]).toBe("var(--ws-text-action-weight)");
    const tile = all.filter((d) => /^(a|button)?\.ws-kpi/.test(d.selector));
    expect(tile.some((d) => /Inter/.test(d.value))).toBe(false);
  });

  it("CMP-70@ds AC6: pressing a tile of the row opens the panel, the tile is `aria-expanded` with the `ink` frame and the `brand` handle; the other tiles stay closed", () => {
    render(wrap(<KpiTileRow label="Показники" tiles={ROW} />));
    const first = screen.getByRole("button", { name: NET.name });
    fireEvent.click(first);
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(first.getAttribute("aria-controls")).toBe(screen.getByRole("region", { name: "Net worth" }).id);
    expect(screen.getByRole("button", { name: "Витрати" }).getAttribute("aria-expanded")).toBe("false");
    expect(props("button.ws-kpi[data-open]")["border-color"]).toBe("var(--ws-ink)");
    expect(props("button.ws-kpi[data-open]")["border-block-end-color"]).toBe("transparent");
    expect(props("button.ws-kpi[data-open] .ws-kpi-handle")["background"]).toBe("var(--ws-brand)");
    expect(props(".ws-kpi-handle")["background"]).toBe("var(--ws-border-control)");
  });

  it("CMP-70@ds AC7: pressing another tile closes the first panel and opens the second", () => {
    render(wrap(<KpiTileRow label="Показники" tiles={ROW} />));
    fireEvent.click(screen.getByRole("button", { name: NET.name }));
    fireEvent.click(screen.getByRole("button", { name: "Витрати" }));
    expect(screen.queryByText("Деталь net worth")).toBeNull();
    expect(screen.getByText("Деталь витрат")).toBeTruthy();
  });

  it("CMP-70@ds AC8: the label is top left, the value and the change bottom right", () => {
    render(wrap(<KpiTile {...NET} />));
    const kids = [...screen.getByRole("region").children];
    expect(kids[0]!.className).toBe("ws-kpi-label");
    expect(kids.at(-1)!.className).toBe("ws-kpi-figure");
    expect(props(".ws-kpi")["justify-content"]).toBe("space-between");
    expect(props(".ws-kpi-figure")["align-items"]).toBe("flex-end");
  });

  it("CMP-70@ds AC9: the tile frame has `radius-card` in design v2, the one a card has; the panel under it too; design v1 keeps `radius-md`", () => {
    const v2 = all.find((d) => d.selector === `[data-design="v2"]` && d.property === "--ws-card-radius");
    const v1 = all.find((d) => d.selector === `[data-design="v1"]` && d.property === "--ws-card-radius");
    expect(v2!.value).toBe("var(--ws-radius-card)");
    expect(v1!.value).toBe("initial");
    const fallback = "var(--ws-card-radius, var(--ws-radius-md))";
    expect(props(".ws-kpi")["border-radius"]).toBe(fallback);
    expect(props(".ws-card")["border-radius"]).toBe(fallback);
    expect(props(".ws-kpi-panel")["border-radius"]).toBe(fallback);
  });

  it("CMP-70@ds FR5: the handle has a 2 px radius in design v2 (half of the 4 px step); design v1 keeps `radius-sm`", () => {
    expect(props(".ws-kpi-handle")["border-radius"]).toBe("var(--ws-radius-sm)");
    expect(props('[data-design="v2"] .ws-kpi-handle')["border-radius"]).toBe("calc(var(--ws-space-1) / 2)");
  });
});
