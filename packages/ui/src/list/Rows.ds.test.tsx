import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { colors } from "../tokens/color.ts";
import { contrastRatio } from "../tokens/contrast.ts";
import { ListRow } from "./ListRow.tsx";
import {
  ReviewAnnouncement,
  TransactionRow,
  TransactionTableHead,
  type TransactionCategory,
} from "./TransactionRow.tsx";

/**
 * CMP-27@ds and CMP-28@ds: the v2 rows of board DS13. jsdom has no layout, so the sizes are read from the
 * stylesheet here and measured in a browser by apps/web/e2e/rows.spec.ts.
 */
const css = readFileSync(join(import.meta.dirname, "../styles/components.css"), "utf8");

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = new RegExp(`(?:\\n\\n|\\*/\\n)${escaped} \\{`).exec(css);
  if (!found) throw new Error(`No rule for ${selector}`);
  return css.slice(found.index, css.indexOf("}", found.index));
}

const V2 = '[data-design="v2"] ';
const ROW = `${V2}:is(.ws-list-row, .ws-tx-row-list)`;
const LINE = `${ROW} + :is(.ws-list-row, .ws-tx-row-list),\n${V2}li + li > :is(.ws-list-row, .ws-tx-row-list),\n${V2}li + li > .ws-list-row-template > .ws-list-row,\n${V2}.ws-list-row-template + .ws-list-row-template > .ws-list-row`;
const TILE = `${V2}.ws-list-row .ws-row-leading,\n${V2}.ws-tx-row-list .ws-tx-logo`;
const TEXT = `${ROW} .ws-row-title,\n${ROW} .ws-row-meta,\n${ROW} :is(.ws-row-money-sub, .ws-row-delta)`;
const AMOUNT = `${ROW} .ws-row-money-main,\n${ROW} .ws-row-money-main .ws-text-amount-s`;

const norm = (s: string | null) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");

const wrap = (ui: ReactNode) => (
  <I18nProvider>
    <HideAmountsProvider initialHidden={false}>{ui}</HideAmountsProvider>
  </I18nProvider>
);

/** `color-mix(in srgb, a p%, b)` as the browser computes it. */
const mix = (a: string, b: string, share: number) =>
  `#${[1, 3, 5]
    .map((i) =>
      Math.round(parseInt(a.slice(i, i + 2), 16) * share + parseInt(b.slice(i, i + 2), 16) * (1 - share))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;

const food: TransactionCategory = { name: "Продукти", icon: "budget", tone: 2 };
const spend = { value: "-42.90", currency: "EUR" };

afterEach(cleanup);

describe("CMP-27@ds ListRow", () => {
  it("CMP-27@ds AC1: a long name is one line with an ellipsis and the amount keeps to 45 % of the row", () => {
    const { container } = render(
      wrap(
        <ListRow
          title="Накопичувальний рахунок для великих планових витрат родини на кілька років уперед"
          amount={{ value: "5200.00", currency: "EUR" }}
          onOpen={() => undefined}
        />,
      ),
    );
    expect(container.querySelector(".ws-row-title")!.textContent).toContain("Накопичувальний");
    expect(rule(".ws-row-title")).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule(".ws-row-title")).toMatch(/white-space:\s*nowrap/);
    expect(rule(".ws-row-money")).toMatch(/max-inline-size:\s*45%/);
  });

  it("CMP-27@ds AC2: a debt of 180 000,00 EUR reads «−180 000,00 €» in ink", () => {
    const { container } = render(
      wrap(
        <ListRow
          title="Іпотека"
          amount={{ value: "-180000.00", currency: "EUR" }}
          onOpen={() => undefined}
        />,
      ),
    );
    expect(norm(container.querySelector(".ws-amount")!.textContent)).toBe("−180 000,00 €");
    expect(rule(".ws-row-money")).toMatch(/color:\s*var\(--ws-ink\)/);
    expect(rule(AMOUNT)).not.toMatch(/color/);
  });

  it("CMP-27@ds AC3: the focused row opens the record with Enter (a native button)", () => {
    const onOpen = vi.fn();
    render(wrap(<ListRow title="Іпотека" onOpen={onOpen} />));
    const row = screen.getByRole("button", { name: "Іпотека" });
    row.focus();
    expect(document.activeElement).toBe(row);
    expect(row.tagName).toBe("BUTTON");
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("CMP-27@ds AC4: the reader hears the name, the detail, the status and the amount in one sentence", () => {
    render(
      wrap(
        <ListRow
          title="Поточний ··4417"
          meta="monobank"
          badge={{ label: "Активне", tone: "positive" }}
          amount={{ value: "100.00", currency: "EUR" }}
          onOpen={() => undefined}
        />,
      ),
    );
    expect(norm(screen.getByRole("button").getAttribute("aria-label"))).toBe(
      "Поточний ··4417, monobank, Активне, 100,00 євро",
    );
  });

  it("CMP-27@ds FR 2: the second line under the amount shows without a change and is spoken", () => {
    const { container } = render(
      wrap(
        <ListRow
          title="Поточний ··4417"
          amount={{ value: "100.00", currency: "EUR" }}
          amountNote="оновлено сьогодні"
          onOpen={() => undefined}
        />,
      ),
    );
    expect(container.querySelector(".ws-row-money-sub")!.textContent).toBe("оновлено сьогодні");
    expect(norm(screen.getByRole("button").getAttribute("aria-label"))).toBe(
      "Поточний ··4417, 100,00 євро, оновлено сьогодні",
    );
  });

  it("CMP-27@ds FR 4: a row has at most one second line — the change wins over the note", () => {
    const { container } = render(
      wrap(
        <ListRow
          title="Іпотека"
          amount={{ value: "-100.00", currency: "EUR" }}
          delta={{ percent: "-0.8" }}
          amountNote="оновлено сьогодні"
          onOpen={() => undefined}
        />,
      ),
    );
    expect(container.querySelector(".ws-row-money-sub")).toBeNull();
    expect(screen.getByRole("button").getAttribute("aria-label")).not.toContain("оновлено");
  });

  it("CMP-27@ds FR 2: the leading tile carries its group tone and is decorative", () => {
    const { container } = render(
      wrap(<ListRow title="Іпотека" leading={<i />} leadingTone={3} onOpen={() => undefined} />),
    );
    const tile = container.querySelector(".ws-row-leading")!;
    expect(tile.getAttribute("data-tone")).toBe("3");
    expect(tile.getAttribute("aria-hidden")).toBe("true");
    for (let tone = 1; tone <= 8; tone++)
      expect(css).toContain(
        `${V2}.ws-row-leading[data-tone="${tone}"] {\n  --ws-row-tone: var(--ws-chart-cat-${tone});`,
      );
  });

  it("CMP-27@ds FR 2: the group symbol stands out on its tint in the light theme of the board (3 : 1)", () => {
    // The symbol is decorative (the name carries the information), so WCAG 1.4.11 sets no floor for the dark theme.
    for (let tone = 1; tone <= 8; tone++) {
      const main = colors[`chart-cat-${tone}` as keyof typeof colors].light;
      const tint = mix(main, colors["surface-200"].light, 0.1);
      expect(contrastRatio(main, tint), `tone ${tone}`).toBeGreaterThanOrEqual(3);
    }
    for (const theme of ["light", "dark"] as const)
      expect(contrastRatio(colors.brand[theme], colors["brand-tint"][theme])).toBeGreaterThanOrEqual(3);
  });

  it("CMP-27@ds FR 2: the tile with a group tone has that tone behind its main colour", () => {
    expect(rule(`${V2}.ws-list-row .ws-row-leading[data-tone]`)).toMatch(
      /background:\s*color-mix\(in srgb, var\(--ws-row-tone\) 10%, var\(--ws-surface-200\)\);\s*color:\s*var\(--ws-row-tone\)/,
    );
  });

  it("CMP-27@ds FR 3, CMP-28@ds FR 2: the skeleton of both rows is a 44 px `radius-lg` tile in the 72 px row", () => {
    const loading = `${V2}:is(.ws-list-row-loading, .ws-tx-row-list.ws-tx-row-loading)`;
    expect(rule(`${loading} .ws-skeleton-row`)).toMatch(/min-block-size:\s*0/);
    const tile = rule(
      '[data-design="v2"]\n  :is(.ws-list-row-loading, .ws-tx-row-list.ws-tx-row-loading)\n  :is(.ws-skeleton--circle, .ws-skeleton--tile)',
    );
    expect(tile).toMatch(/inline-size:\s*calc\(var\(--ws-space-7\) - var\(--ws-space-1\)\)/);
    expect(tile).toMatch(/border-radius:\s*var\(--ws-radius-lg\)/);
  });

  it("CMP-27@ds AC5: a row is at least `space-7` + `space-5` high", () => {
    expect(rule(ROW)).toMatch(/min-block-size:\s*calc\(var\(--ws-space-7\) \+ var\(--ws-space-5\)\)/);
  });

  it("CMP-27@ds FR 2: a list of rows has no gap, so the line is the only separator between rows", () => {
    expect(rule(`${V2}.ws-datalist__cards:has(> li > .ws-list-row-template)`)).toMatch(/gap:\s*0/);
  });

  it("CMP-27@ds AC6: the tile is `space-7` − `space-1` with `radius-lg`, 20 px sides, a line only between rows", () => {
    const row = rule(ROW);
    // 20 px = `space-4` + `space-1`; 14 px = `space-3` + half `space-1`.
    expect(row).toMatch(
      /padding:\s*calc\(var\(--ws-space-3\) \+ var\(--ws-space-1\) \/ 2\) calc\(var\(--ws-space-4\) \+ var\(--ws-space-1\)\)/,
    );
    expect(row).toMatch(/gap:\s*calc\(var\(--ws-space-3\) \+ var\(--ws-space-1\) \/ 2\)/);
    expect(row).toMatch(/border-block-end:\s*0/);
    expect(rule(LINE)).toMatch(/border-block-start:\s*[^;]+ solid var\(--ws-line\)/);
    const tile = rule(TILE);
    expect(tile).toMatch(/inline-size:\s*calc\(var\(--ws-space-7\) - var\(--ws-space-1\)\)/);
    expect(tile).toMatch(/block-size:\s*calc\(var\(--ws-space-7\) - var\(--ws-space-1\)\)/);
    expect(tile).toMatch(/border-radius:\s*var\(--ws-radius-lg\)/);
    expect(rule(TEXT)).toMatch(/font-size:\s*var\(--ws-text-body-sm-size\)/);
    expect(rule(AMOUNT)).toMatch(/font-weight:\s*500/);
  });
});

describe("CMP-28@ds TransactionRow", () => {
  it("CMP-28@ds AC1: a row that needs review has the 6 px ink stripe, «! Перевірити» and two actions", () => {
    const { container } = render(
      wrap(
        <TransactionRow
          merchant="Сільпо"
          date="2026-10-12"
          category={food}
          amount={spend}
          review
          onConfirm={() => undefined}
          onChangeCategory={() => undefined}
          onOpen={() => undefined}
        />,
      ),
    );
    expect(container.querySelector(".ws-badge")!.textContent).toBe("!Перевірити");
    expect(screen.getByRole("button", { name: "Підтвердити" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Змінити категорію" })).toBeTruthy();
    expect(container.querySelector(".ws-tx-row-review")).not.toBeNull();
    expect(rule(".ws-tx-row-review")).toMatch(
      /box-shadow:\s*inset calc\(var\(--ws-space-1\) \* 1\.5\) 0 0 var\(--ws-ink\)/,
    );
  });

  it("CMP-28@ds AC2: without a category the row shows the dashed «Без категорії» chip with no icon", () => {
    const { container } = render(
      wrap(
        <TransactionRow merchant="ФОП Іваненко" date="2026-10-28" amount={spend} onOpen={() => undefined} />,
      ),
    );
    const chip = container.querySelector(".ws-tx-category-none")!;
    expect(chip.textContent).toBe("Без категорії");
    expect(chip.querySelector("svg")).toBeNull();
    expect(rule(".ws-tx-category-none")).toMatch(/border:[^;]+ dashed var\(--ws-border-control\)/);
  });

  it("CMP-28@ds AC3: spending reads «−42,90 €» and income «+2 400,00 €», both in ink; a transfer keeps the bare number", () => {
    const { container } = render(
      wrap(
        <>
          <TransactionRow merchant="Сільпо" date="2026-10-12" amount={spend} onOpen={() => undefined} />
          <TransactionRow
            merchant="Зарплата"
            date="2026-10-01"
            amount={{ value: "2400.00", currency: "EUR" }}
            onOpen={() => undefined}
          />
          <TransactionRow
            merchant="Зарплата"
            date="2026-10-01"
            type="transfer"
            amount={{ value: "100.00", currency: "EUR" }}
            onOpen={() => undefined}
          />
        </>,
      ),
    );
    expect(screen.getByRole("button", { name: /^Зарплата.*плюс\s2\s400,00\sєвро/ })).toBeTruthy();
    expect(
      [...container.querySelectorAll(".ws-row-money-main .ws-amount")]
        .map((a) => norm(a.textContent))
        .filter(Boolean),
    ).toEqual(["−42,90 €", "+2 400,00 €", "100,00 €"]);
    expect(rule(".ws-row-money")).toMatch(/color:\s*var\(--ws-ink\)/);
    expect(rule(AMOUNT)).not.toMatch(/color/);
  });

  it("CMP-28@ds AC4: the confirmed row leaves the queue and the reader hears how many are left", async () => {
    let finish: () => void = () => undefined;
    function Queue() {
      const [ids, setIds] = useState(["a", "b"]);
      const [left, setLeft] = useState<number | null>(null);
      return (
        <>
          {ids.map((id) => (
            <TransactionRow
              key={id}
              merchant={`Мерчант ${id}`}
              date="2026-10-12"
              category={food}
              amount={spend}
              review
              onConfirm={() =>
                new Promise<void>((resolve) => {
                  finish = () => {
                    setIds((all) => all.filter((x) => x !== id));
                    setLeft(ids.length - 1);
                    resolve();
                  };
                })
              }
              onOpen={() => undefined}
            />
          ))}
          <ReviewAnnouncement remaining={left} />
        </>
      );
    }
    render(wrap(<Queue />));
    const confirm = screen.getAllByRole("button", { name: "Підтвердити" })[0]!;
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm.getAttribute("aria-busy")).toBe("true"));
    expect(screen.getByRole("button", { name: /Мерчант a/ })).toBeTruthy();
    await act(async () => finish());
    expect(screen.queryByRole("button", { name: /Мерчант a/ })).toBeNull();
    expect(screen.getAllByRole("status").some((s) => s.textContent === "Підтверджено. Лишилось 1")).toBe(
      true,
    );
  });

  it("CMP-28@ds AC6: the table's columns run in order and the time stands under the date", () => {
    const { container } = render(
      wrap(
        <>
          <TransactionTableHead selectable />
          <TransactionRow
            layout="table"
            merchant="Сільпо"
            date="2026-11-02"
            time="08:02"
            category={food}
            asset="Škoda Octavia"
            account="Поточний ··4417"
            amount={spend}
            type="expense"
            onSelectedChange={() => undefined}
            onOpen={() => undefined}
          />
        </>,
      ),
    );
    const head = container.querySelector(".ws-tx-head")!;
    expect([...head.children].map((c) => c.textContent).filter(Boolean)).toEqual([
      "Отримувач / платник",
      "Категорія",
      "Актив",
      "Рахунок",
      "Дата і час",
      "Тип",
      "Сума",
    ]);
    expect(container.querySelector(".ws-tx-row-table:not(.ws-tx-head)")!.textContent).toContain("08:02");
  });

  it("CMP-28@ds AC7: rows are `space-7` + `space-5`, the tile 44 px `radius-lg`, 20 px sides, a line between rows", () => {
    const { container } = render(
      wrap(<TransactionRow merchant="Rozetka" date="2026-11-01" amount={spend} onOpen={() => undefined} />),
    );
    expect(container.querySelector(".ws-tx-row-list .ws-tx-logo")!.textContent).toBe("R");
    expect(rule(ROW)).toMatch(/min-block-size:\s*calc\(var\(--ws-space-7\) \+ var\(--ws-space-5\)\)/);
    expect(rule(ROW)).toMatch(/calc\(var\(--ws-space-4\) \+ var\(--ws-space-1\)\)/);
    expect(rule(TILE)).toMatch(/border-radius:\s*var\(--ws-radius-lg\)/);
    expect(rule(LINE)).toMatch(/border-block-start:\s*[^;]+ solid var\(--ws-line\)/);
  });
});
