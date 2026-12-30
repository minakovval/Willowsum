import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { colors, contrastRatio, space } from "../tokens/index.ts";
import { DecisionList, type DecisionItem } from "../decisions/DecisionList.tsx";
import { StepMarker } from "./StepMarker.tsx";
import { Stepper } from "./Stepper.tsx";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, "../styles/components.css"), "utf8");
const tokens = readFileSync(resolve(here, "../styles/tokens.css"), "utf8");
const rule = (selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";
const light = (name: string) => tokens.match(new RegExp(`--ws-${name}:\\s*(#[0-9A-Fa-f]{6})`))?.[1] as string;
const show = (ui: React.ReactElement, locale: "uk" | "en" = "uk") =>
  render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);

afterEach(cleanup);

const items: DecisionItem[] = [
  {
    id: "accounts",
    title: "Рахунки",
    description: "Куди записати",
    count: "3",
    state: "done",
    actionLabel: "Змінити",
  },
  {
    id: "categories",
    title: "Категорії",
    description: "Нові категорії",
    count: "12",
    state: "current",
    actionLabel: "Вирішити",
  },
  { id: "duplicates", title: "Дублі", count: "9", state: "pending", actionLabel: "Вирішити" },
  { id: "dates", title: "Дати", count: "2", state: "pending", actionLabel: "Вирішити" },
  { id: "currency", title: "Валюта", count: "1", state: "error", actionLabel: "Вирішити" },
];

describe("DS-14@main-flows: the status marker", () => {
  it("DS-14@main-flows FR 1: done is `gain` with the «check» icon in `surface-200`; current is `brand` with the number in `on-brand`; not started is `surface-300` with the number in `ink-muted`; error is «!» in `on-warning` on `tint-warning`", () => {
    const { container } = show(
      <>
        <StepMarker state="done" size="page" />
        <StepMarker state="current" number="2" size="page" />
        <StepMarker state="pending" number="3" size="page" />
        <StepMarker state="error" size="page" />
      </>,
    );
    const marks = [...container.querySelectorAll<HTMLElement>(".ws-step-marker")];
    expect(marks[0]!.querySelector("svg")).not.toBeNull();
    expect(marks[1]!.textContent).toBe("2");
    expect(marks[2]!.textContent).toBe("3");
    expect(marks[3]!.textContent).toBe("!");
    expect(rule('.ws-step-marker[data-state="done"]')).toMatch(
      /background: var\(--ws-gain\);[\s\S]*color: var\(--ws-surface-200\);/,
    );
    expect(rule('.ws-step-marker[data-state="current"]')).toMatch(
      /background: var\(--ws-brand\);[\s\S]*color: var\(--ws-on-brand\);/,
    );
    const pending = rule('.ws-step-marker[data-state="pending"]');
    expect(rule(".ws-step-marker")).toContain("background: var(--ws-surface-300);");
    expect(pending).toContain("color: var(--ws-ink-muted);");
    expect(pending).not.toMatch(/border|outline|box-shadow/);
    expect(rule('.ws-step-marker[data-state="error"]')).toMatch(
      /background: var\(--ws-tint-warning\);[\s\S]*color: var\(--ws-on-warning\);/,
    );
    for (const [fg, bg] of [
      ["surface-200", "gain"],
      ["on-brand", "brand"],
      ["ink-muted", "surface-300"],
      ["on-warning", "tint-warning"],
    ] as const) {
      expect(contrastRatio(light(fg), light(bg))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("DS-14@main-flows FR 1: the circle is 24 px in `page` and 20 px in `dialog` (the list row)", () => {
    expect(rule('.ws-step-marker[data-size="page"]')).toMatch(
      /width: var\(--ws-space-5\);[\s\S]*height: var\(--ws-space-5\);/,
    );
    expect(rule('.ws-step-marker[data-size="dialog"]')).toMatch(
      /width: calc\(var\(--ws-space-4\) \+ var\(--ws-space-1\)\);[\s\S]*height: calc\(var\(--ws-space-4\) \+ var\(--ws-space-1\)\);/,
    );
    expect(tokens).toContain(`--ws-space-5: ${space["space-5"]}px;`); // 24: tokens/tokens.test.ts
    expect(tokens).toContain(`--ws-space-4: ${space["space-4"]}px;`); // 16: tokens/tokens.test.ts
  });

  it("DS-14@main-flows AC2: a passed step of the stepper and a done item of the list show the same marker, 24 px and 20 px", () => {
    const { container } = show(
      <>
        <Stepper
          size="page"
          steps={[
            { label: "Файли", state: "done" },
            { label: "Категорії", state: "current" },
          ]}
          onSelect={() => {}}
        />
        <DecisionList items={items} />
      </>,
    );
    const stepMark = container.querySelector<HTMLElement>(
      '.ws-stepper-step[data-state="done"] .ws-step-marker',
    )!;
    const rowMark = container.querySelector<HTMLElement>(
      '.ws-decision-row[data-state="done"] .ws-step-marker',
    )!;
    expect(stepMark.getAttribute("data-state")).toBe("done");
    expect(rowMark.getAttribute("data-state")).toBe("done");
    expect(stepMark.getAttribute("data-size")).toBe("page");
    expect(rowMark.getAttribute("data-size")).toBe("dialog");
    expect(stepMark.querySelector("svg")).not.toBeNull();
    expect(rowMark.querySelector("svg")).not.toBeNull();
  });
});

describe("DS-14@main-flows: the decision list", () => {
  it("DS-14@main-flows AC1: 5 items with one done show «Лишилось вирішити · 4 з 5», the done item on top with «Змінити», and the current row on `tint-info`", () => {
    const shuffled = [items[1]!, items[0]!, ...items.slice(2)];
    const { container } = show(<DecisionList items={shuffled} />);
    expect(screen.getByRole("heading", { name: /^Лишилось вирішити · 4\s+з\s+5$/ })).toBeTruthy();
    const rows = [...container.querySelectorAll<HTMLElement>(".ws-decision-row")];
    expect(rows.length).toBe(5);
    expect(rows[0]!.getAttribute("data-state")).toBe("done");
    expect(rows[0]!.textContent).toContain("Рахунки");
    expect(screen.getByRole("button", { name: "Змінити: Рахунки" })).toBeTruthy();
    expect(rows[1]!.getAttribute("data-state")).toBe("current");
    expect(rows[1]!.getAttribute("aria-current")).toBe("true");
    expect(rule('.ws-decision-row[data-state="current"]')).toContain("background: var(--ws-tint-info);");
    expect(light("tint-info")).toBe(colors["tint-info"].light); // value: tokens/tokens.test.ts
  });

  it("DS-14@main-flows FR 2: a row is the marker, the title with its explanation, the count with tabular digits and one quiet action", () => {
    const onAction = vi.fn();
    const { container } = show(<DecisionList items={items} onAction={onAction} />);
    const row = container.querySelectorAll<HTMLElement>(".ws-decision-row")[1]!;
    expect(row.querySelectorAll("button").length).toBe(1);
    expect(row.querySelector(".ws-decision-count")!.textContent).toBe("12");
    expect(rule(".ws-decision-count")).toContain("font-variant-numeric: tabular-nums;");
    expect(row.textContent).toContain("Нові категорії");
    fireEvent.click(screen.getByRole("button", { name: "Вирішити: Категорії" }));
    expect(onAction).toHaveBeenCalledWith("categories");
  });

  it("DS-14@main-flows FR 2: a done row has no checkbox; the state is in the accessible name, not in colour alone (NFR-08 FR 4)", () => {
    const { container } = show(<DecisionList items={items} />);
    expect(screen.queryAllByRole("checkbox").length).toBe(0);
    const row = container.querySelectorAll<HTMLElement>(".ws-decision-row")[0]!;
    expect(row.querySelector(".ws-visually-hidden")!.textContent).toContain("вирішено");
    const error = container.querySelector<HTMLElement>('.ws-decision-row[data-state="error"]')!;
    expect(error.querySelector(".ws-visually-hidden")!.textContent).toContain("є нове");
    expect(error.querySelector(".ws-step-marker")!.textContent).toBe("!");
  });

  it("DS-14@main-flows FR 2: loading shows a skeleton in the shape of the rows; empty says there is nothing to decide; a long title wraps", () => {
    const { container, rerender } = show(<DecisionList items={[]} loading />);
    expect(container.querySelector(".ws-skeleton")).not.toBeNull();
    expect(container.querySelector(".ws-decision-row")).toBeNull();
    rerender(
      <I18nProvider initialLocale="uk">
        <DecisionList items={[]} />
      </I18nProvider>,
    );
    expect(screen.getByText("Вирішувати нічого")).toBeTruthy();
    expect(rule(".ws-decision-title")).toContain("overflow-wrap: anywhere;");
  });

  it("DS-14@main-flows FR 2: a row the system still works on is left out of the heading's counter and says «триває»", () => {
    const waiting: DecisionItem = { ...items[2]!, id: "sorting", count: "", waiting: true };
    const { container, rerender } = show(<DecisionList items={[...items, waiting]} />);
    expect(screen.getByRole("heading", { name: /^Лишилось вирішити · 4\s+з\s+5$/ })).toBeTruthy();
    const row = [...container.querySelectorAll(".ws-decision-row")].at(-1)!;
    expect(row.querySelector(".ws-visually-hidden")!.textContent).toContain("триває");
    // It has no number, so the numbered rows agree with the heading's counter.
    expect(row.querySelector(".ws-step-marker")!.textContent).toBe("");
    rerender(
      <I18nProvider initialLocale="uk">
        <DecisionList items={[items[0]!, waiting]} />
      </I18nProvider>,
    );
    expect(screen.getByRole("heading", { name: "Лишилось вирішити" })).toBeTruthy();
  });

  it("DS-14@main-flows FR 2: the list has en strings", () => {
    show(<DecisionList items={items} />, "en");
    expect(screen.getByRole("heading", { name: /^Left to decide · 4\s+of\s+5$/ })).toBeTruthy();
  });
});

describe("CMP-14@main-flows: the stepper with a new-subject step and a step that cannot be reopened", () => {
  it("CMP-14@main-flows AC2: a step with new subjects has the «!» marker and «є нове» in its accessible name", () => {
    show(
      <Stepper
        size="page"
        label="Кроки імпорту"
        steps={[
          { label: "Файли", state: "done" },
          { label: "Категорії", state: "error", reason: "new" },
          { label: "Рахунки", state: "available" },
        ]}
        onSelect={() => {}}
      />,
    );
    expect(screen.getByRole("list", { name: "Кроки імпорту" })).toBeTruthy();
    const step = screen.getByRole("button", { name: "Крок 2: Категорії — є нове" });
    expect(step.querySelector(".ws-step-marker")!.textContent).toBe("!");
  });

  it("CMP-14@main-flows «Повернення на ранній крок» і «Поведінка»: a step after which the action is done is shown passed but is not pressable and does not take Tab", () => {
    const onSelect = vi.fn();
    show(
      <Stepper
        size="page"
        steps={[
          { label: "Підключення", state: "done", locked: true },
          { label: "Рахунки", state: "current" },
        ]}
        onSelect={onSelect}
      />,
    );
    const step = screen.getByRole("button", { name: "Крок 1: Підключення — заповнено" });
    expect(step.getAttribute("aria-disabled")).toBe("true");
    expect(step.getAttribute("tabindex")).toBe("-1");
    expect(step.querySelector("svg")).not.toBeNull();
    fireEvent.click(step);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
