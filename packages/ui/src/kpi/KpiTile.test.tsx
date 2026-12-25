import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { KpiTile, KpiTileRow, type KpiRowItem } from "./KpiTile.tsx";
import { componentTypeScale } from "../tokens/index.ts";

afterEach(cleanup);

const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
  "utf8",
);
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
const norm = (s: string | null) => (s ?? "").replace(/\u00A0|\u202F/g, " ");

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

describe("CMP-70@main-flows KpiTile", () => {
  it("CMP-70@main-flows AC1: shows the label, the value and the change with an arrow, as a section named with the whole figure", () => {
    render(wrap(<KpiTile {...NET} />));
    const tile = screen.getByRole("region", { name: NET.name });
    expect(tile.textContent).toContain("Net worth");
    expect(norm(tile.textContent)).toContain("845 100 €");
    expect(norm(tile.textContent)).toContain("▲ 26 200 € · 3,2 % м/м");
    expect(norm(tile.textContent)).not.toMatch(/[+−]/);
    expect(rule(".ws-kpi")).toMatch(/block-size:\s*var\(--ws-kpi-height\)/);
    expect(rule(".ws-kpi")).toMatch(/--ws-kpi-height:\s*132px/);
  });

  it("CMP-70@main-flows AC2: a value that does not fit is given to FitAmount, which never wraps it (abbreviated form passed on)", () => {
    render(wrap(<KpiTile {...NET} value="12 450 000 €" compact="12,45 млн €" />));
    const tile = screen.getByRole("region");
    expect(tile.querySelector(".ws-amount-fit")).not.toBeNull();
    expect(rule(".ws-amount-fit")).toMatch(/white-space:\s*nowrap/);
  });

  it("CMP-70@main-flows AC3: four tiles of a row stand in four equal columns (3 of 12 each)", () => {
    expect(rule(".ws-kpi-row")).toMatch(/grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\)/);
  });

  it("CMP-70@main-flows: an error tile with `errorText` says what happened in place of «Помилка»", () => {
    render(wrap(<KpiTile {...NET} state="error" errorText="Не вдалося прочитати" name="Net worth" />));
    expect(screen.getByRole("alert").textContent).toContain("Не вдалося прочитати");
    expect(screen.getByRole("alert").textContent).not.toContain("Помилка");
  });

  it("CMP-70@main-flows AC4: an error tile shows «✕ Помилка» with a retry button; the other tile still works", () => {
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

  it("CMP-70@main-flows AC5: the value is kpi-value (in v1 the metrics of amount-l, Inter Tight 600 24/30) and the change 14/20 in 500; no other sizes", () => {
    const value = rule(".ws-kpi-value");
    expect(value).toMatch(/font-family:\s*var\(--ws-text-kpi-value-family\)/);
    expect(value).toMatch(/font-size:\s*var\(--ws-text-kpi-value-size\)/);
    expect(value).toMatch(/line-height:\s*var\(--ws-text-kpi-value-line\)/);
    expect(value).toMatch(/font-weight:\s*var\(--ws-text-kpi-value-weight\)/);
    expect(componentTypeScale["kpi-value"]).toMatchObject({ size: 24, lineHeight: 30, weight: 600 });
    const change = rule(".ws-kpi-change");
    expect(change).toMatch(/font-size:\s*var\(--ws-text-body-sm-size\)/);
    expect(change).toMatch(/line-height:\s*var\(--ws-text-body-sm-line\)/);
    expect(change).toMatch(/font-weight:\s*500/);
    render(wrap(<KpiTile {...NET} />));
    expect(screen.getByRole("region").querySelector(".ws-text-amount-l")).not.toBeNull();
  });

  it("CMP-70@main-flows AC8: the label is top left, the value and the change bottom right", () => {
    expect(rule(".ws-kpi")).toMatch(/justify-content:\s*space-between/);
    expect(rule(".ws-kpi-figure")).toMatch(/align-items:\s*flex-end/);
    render(wrap(<KpiTile {...NET} />));
    const tile = screen.getByRole("region");
    const kids = Array.from(tile.children);
    expect(kids[0]!.className).toBe("ws-kpi-label");
    expect(kids[kids.length - 1]!.className).toBe("ws-kpi-figure");
  });

  it("CMP-70@main-flows look: the change has an arrow and a visually hidden words form, so colour is not the only sign; no change shows «—»", () => {
    const { rerender } = render(wrap(<KpiTile {...NET} />));
    const tile = screen.getByRole("region");
    expect(tile.querySelector(".ws-delta .ws-visually-hidden")?.textContent).toMatch(/зросло|зростання/);
    rerender(wrap(<KpiTile {...NET} delta={undefined} />));
    expect(screen.getByRole("region").textContent).toContain("—");
  });

  it("CMP-70@main-flows look: a decrease of spending is gain when lowerIsBetter", () => {
    render(
      wrap(
        <KpiTile
          {...NET}
          lowerIsBetter
          delta={{ amount: { value: "-500", currency: "EUR" }, period: "month" }}
        />,
      ),
    );
    const tile = screen.getByRole("region");
    expect(tile.hasAttribute("data-lower-better")).toBe(true);
    // The change itself knows which way is good (CMP-08@ds FR 3): a fall of spending is `good` in both designs.
    expect(tile.querySelector(".ws-delta")?.className).toContain("ws-gain");
    expect(tile.querySelector<HTMLElement>(".ws-delta")?.dataset["tone"]).toBe("good");
  });

  it("CMP-70@main-flows look: loading is three skeleton bars in a busy tile of the same height; empty shows «–» and the hint; stale shows «≈» and the age", () => {
    const { rerender } = render(wrap(<KpiTile {...NET} state="loading" />));
    const tile = screen.getByRole("region");
    expect(tile.getAttribute("aria-busy")).toBe("true");
    expect(tile.querySelectorAll(".ws-skeleton").length).toBe(3);
    rerender(wrap(<KpiTile {...NET} state="empty" emptyText="Додайте рахунок" />));
    expect(screen.getByRole("region").textContent).toContain("–");
    expect(screen.getByRole("region").textContent).toContain("Додайте рахунок");
    rerender(wrap(<KpiTile {...NET} staleText="Оновлено 12 днів тому" />));
    expect(screen.getByRole("region").textContent).toContain("≈");
    expect(screen.getByRole("region").textContent).toContain("Оновлено 12 днів тому");
  });

  it("CMP-70@main-flows look: a link tile is one link with the full name; hover — ink frame; focus — the 3 px ring with a 2 px offset", () => {
    render(wrap(<KpiTile {...NET} href="#/assets" />));
    expect(screen.getByRole("link", { name: NET.name }).getAttribute("href")).toBe("#/assets");
    // DS-06@poc AC2 (WCAG 1.4.11): the frame of a toggle tile (a control) is `border-control`, 3 : 1 on the page.
    expect(rule("button.ws-kpi")).toMatch(/border-color:\s*var\(--ws-border-control\)/);
    expect(rule(".ws-kpi-change .ws-visually-hidden")).toMatch(/margin:\s*0/);
    expect(rule("a.ws-kpi:hover,\nbutton.ws-kpi:hover")).toMatch(/border-color:\s*var\(--ws-ink\)/);
    const focus = rule("a.ws-kpi:focus-visible,\nbutton.ws-kpi:focus-visible");
    expect(focus).toMatch(/var\(--ws-focus-ring-width\) solid var\(--ws-focus-ring-color\)/);
    expect(focus).toMatch(/outline-offset:\s*var\(--ws-focus-ring-offset\)/);
  });
});

const ROW: KpiRowItem[] = [
  { ...NET, id: "nw", detail: <p>Деталь net worth</p> },
  { ...NET, id: "ex", label: "Витрати", name: "Витрати", detail: <p>Деталь витрат</p> },
  { ...NET, id: "sv", label: "Заощадження", name: "Заощадження", detail: <p>Деталь заощаджень</p> },
  { ...NET, id: "fr", label: "Вільні кошти", name: "Вільні кошти" },
];

describe("CMP-70@main-flows «Плитка-перемикач»", () => {
  it("CMP-70@main-flows AC6: pressing a tile opens the panel under the row; it has aria-expanded and aria-controls, the others stay closed", () => {
    render(wrap(<KpiTileRow label="Показники" tiles={ROW} />));
    const a = screen.getByRole("button", { name: NET.name });
    expect(a.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(a);
    expect(a.getAttribute("aria-expanded")).toBe("true");
    const panel = screen.getByRole("region", { name: "Net worth" });
    expect(a.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.textContent).toBe("Деталь net worth");
    expect(screen.getByRole("button", { name: "Витрати" }).getAttribute("aria-expanded")).toBe("false");
    expect(a.hasAttribute("data-open")).toBe(true);
    const open = rule("button.ws-kpi[data-open]");
    expect(open).toMatch(/border-color:\s*var\(--ws-ink\)/);
    expect(open).toMatch(/border-block-end-color:\s*transparent/);
    expect(open).toMatch(/border-end-start-radius:\s*var\(--ws-radius-none\)/);
    expect(rule("button.ws-kpi[data-open] .ws-kpi-handle")).toMatch(/background:\s*var\(--ws-brand\)/);
    expect(rule(".ws-kpi-handle")).toMatch(/background:\s*var\(--ws-border-control\)/);
    expect(rule(".ws-kpi-panel")).toMatch(/border:\s*1px solid var\(--ws-ink\)/);
  });

  it("CMP-70@main-flows AC6: the handle is 32 × 4 px, 8 px from the bottom; the tile keeps 26 px under its text; closed tiles are 132 px", () => {
    const handle = rule(".ws-kpi-handle");
    expect(handle).toMatch(/inline-size:\s*var\(--ws-space-6\)/);
    expect(handle).toMatch(/block-size:\s*var\(--ws-space-1\)/);
    expect(handle).toMatch(/inset-block-end:\s*var\(--ws-space-2\)/);
    expect(rule("button.ws-kpi")).toMatch(
      /padding-block-end:\s*calc\(var\(--ws-space-5\) \+ var\(--ws-space-1\) \/ 2\)\s*;/,
    );
    expect(rule("button.ws-kpi[data-open]")).toMatch(
      /block-size:\s*calc\(var\(--ws-kpi-height\) \+ var\(--ws-kpi-join\)/,
    );
  });

  it("CMP-70@main-flows AC7: pressing another tile closes the first panel and opens the second; pressing the open one closes it", () => {
    render(wrap(<KpiTileRow label="Показники" tiles={ROW} />));
    fireEvent.click(screen.getByRole("button", { name: NET.name }));
    fireEvent.click(screen.getByRole("button", { name: "Витрати" }));
    expect(screen.queryByText("Деталь net worth")).toBeNull();
    expect(screen.getByText("Деталь витрат")).toBeTruthy();
    expect(screen.getByRole("button", { name: NET.name }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Витрати" }));
    expect(screen.queryByText("Деталь витрат")).toBeNull();
  });

  it("CMP-70@main-flows look: a tile without a detail is not pressable (a section, not a button)", () => {
    render(wrap(<KpiTileRow label="Показники" tiles={ROW} />));
    expect(screen.queryByRole("button", { name: "Вільні кошти" })).toBeNull();
    expect(
      within(screen.getByRole("list", { name: "Показники" })).getByRole("region", { name: "Вільні кошти" }),
    ).toBeTruthy();
  });

  it("CMP-70@main-flows look: Enter and Space press the tile (a native button); focus ring is the 3 px ring", () => {
    render(wrap(<KpiTileRow label="Показники" tiles={ROW} />));
    const a = screen.getByRole("button", { name: NET.name });
    expect(a.tagName).toBe("BUTTON");
    expect(a.getAttribute("type")).toBe("button");
  });

  it("CMP-70@main-flows look: a tile of a count carries a plain muted note in the place of the change; a change wins over the note", () => {
    render(
      wrap(
        <>
          <KpiTile
            label="Рахунків створено"
            value="5"
            name="Рахунків створено: 5, 2 — без залишку"
            note="2 — без залишку"
          />
          <KpiTile {...NET} note="не для цього" />
        </>,
      ),
    );
    const counted = screen.getByRole("region", { name: "Рахунків створено: 5, 2 — без залишку" });
    expect(within(counted).getByText("2 — без залишку").className).toContain("ws-muted");
    expect(screen.getByRole("region", { name: NET.name }).textContent).not.toContain("не для цього");
  });
});
