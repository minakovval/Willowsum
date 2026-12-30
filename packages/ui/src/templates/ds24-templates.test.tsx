import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../button/Button.tsx";
import { EmptyState } from "../states/EmptyState.tsx";
import { CardHeader } from "./CardHeader.tsx";
import { LabelValueGrid } from "./LabelValue.tsx";
import { PageHeaderTemplate } from "./PageHeaderTemplate.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const css = readFileSync(join(process.cwd(), "src/styles/components.css"), "utf8");
const sources = ["PageHeaderTemplate", "LabelValue", "CardHeader"].map((n) =>
  readFileSync(join(process.cwd(), `src/templates/${n}.tsx`), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, ""),
);
const block = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\>]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

const LONG =
  "Накопичувальний рахунок для великих витрат усієї родини на рік наперед і ще Супердовгеслововбезпробілівщоневлазитьвжоднийрядок";
const items = [
  { id: "rules", label: "Правила категорій", icon: "note" as const, onSelect: vi.fn() },
  { id: "history", label: "Історія імпорту", icon: "download" as const, onSelect: vi.fn() },
  { id: "export", label: "Експортувати", icon: "download" as const, onSelect: vi.fn() },
];
const tabs = {
  label: "Підсторінки",
  panelId: "p",
  selected: "plan",
  items: [
    { id: "plan", label: "План", href: "#/a" },
    { id: "trend", label: "Тренд", href: "#/b" },
  ],
};

describe("DS-24@ui-base FR 1: page header template", () => {
  it("DS-24@ui-base FR 1: title, actions and «…» are one row, «…» is the last control, tabs follow the header", () => {
    const { container } = render(
      <PageHeaderTemplate
        as="h2"
        title="Бюджет"
        actions={<Button label="Додати" variant="primary" />}
        more={items}
        tabs={tabs}
      >
        <p>Вміст</p>
      </PageHeaderTemplate>,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Бюджет" })).toBeTruthy();
    const actions = container.querySelector(".ws-page-header__actions")!;
    const controls = within(actions as HTMLElement).getAllByRole("button");
    expect(controls.map((c) => c.getAttribute("aria-label") ?? c.textContent)).toEqual(["Додати", "Ще дії"]);
    const root = container.querySelector(".ws-page-template")!;
    expect(root.children[0]!.classList.contains("ws-page-header")).toBe(true);
    expect(within(root as HTMLElement).getByRole("tablist", { name: "Підсторінки" })).toBeTruthy();
    expect(root.children[1]!.getAttribute("role")).toBe("tablist");
    expect(screen.getByRole("tabpanel", { name: "План" }).textContent).toBe("Вміст");
    expect(block(".ws-page-template > .ws-page-header")).toContain("column-gap: var(--ws-space-5)");
  });

  it("DS-24@ui-base FR 1: the «…» menu opens on Enter, the first item takes focus, arrows move, Escape closes and returns focus", () => {
    render(<PageHeaderTemplate as="h2" title="Бюджет" more={items} />);
    const opener = screen.getByRole("button", { name: "Ще дії" });
    expect(opener.getAttribute("aria-haspopup")).toBe("menu");
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(opener);
    const menu = screen.getByRole("menu");
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    const entries = within(menu).getAllByRole("menuitem");
    expect(document.activeElement).toBe(entries[0]);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(entries[1]);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("DS-24@ui-base FR 1: tabs are a tablist with one tab in the Tab order, arrows move and Home/End jump", () => {
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ assign } as unknown as Location);
    render(<PageHeaderTemplate as="h2" title="Бюджет" tabs={tabs} />);
    const [plan, trend] = screen.getAllByRole("tab");
    expect(plan!.getAttribute("aria-selected")).toBe("true");
    expect(plan!.tabIndex).toBe(0);
    expect(trend!.tabIndex).toBe(-1);
    fireEvent.keyDown(plan!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(trend);
    expect(assign).toHaveBeenCalledWith("#/b");
    fireEvent.keyDown(trend!, { key: "Home" });
    expect(assign).toHaveBeenLastCalledWith("#/a");
  });

  it("DS-24@ui-base FR 1: one sub-page has no tabs; no actions and no «…» leave no empty controls (empty)", () => {
    const { container } = render(
      <PageHeaderTemplate as="h2" title="Бюджет" tabs={{ ...tabs, items: tabs.items.slice(0, 1) }}>
        <p>Вміст</p>
      </PageHeaderTemplate>,
    );
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.textContent).toContain("Вміст");
  });

  it("DS-24@ui-base FR 1: a long title keeps the header one row of text and is cut with a tooltip when it does not fit (long text)", () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    render(<PageHeaderTemplate as="h2" title={LONG} more={items} />);
    expect(screen.getByRole("heading", { level: 2, name: LONG })).toBeTruthy();
    fireEvent.focus(screen.getByRole("heading", { level: 2 }).querySelector<HTMLElement>(".ws-truncate")!);
    expect(screen.getByRole("tooltip").textContent).toBe(LONG);
  });

  it("DS-24@ui-base FR 1: a disabled action keeps its place and names the reason; loading shows a skeleton instead of the title", () => {
    const { rerender } = render(
      <PageHeaderTemplate
        as="h2"
        title="Бюджет"
        actions={
          <Button label="Зберегти" variant="primary" disabled disabledReason="Спершу виберіть період" />
        }
      />,
    );
    expect(screen.getByRole("button", { name: /Зберегти/ }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Спершу виберіть період")).toBeTruthy();
    rerender(<PageHeaderTemplate as="h2" title="Бюджет" loading />);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  });
});

describe("DS-24@ui-base FR 1: label-value pairs", () => {
  const edit = vi.fn();
  it("DS-24@ui-base FR 1: pairs are a description list in one grid; an empty value shows «Не вказано»", () => {
    render(
      <LabelValueGrid
        label="Параметри"
        items={[
          { id: "a", label: "Назва", value: "Родина", edit: { label: "Змінити назву", onClick: edit } },
          { id: "b", label: "Нотатка" },
        ]}
      />,
    );
    const list = screen.getByRole("group", { name: "Параметри" });
    expect(list.querySelector("dl")).not.toBeNull();
    expect(screen.getAllByRole("term").map((n) => n.textContent)).toEqual(["Назва", "Нотатка"]);
    expect(screen.getAllByRole("definition")[1]!.textContent).toBe("Не вказано");
    expect(block(".ws-label-value")).toMatch(/grid-template-columns: minmax\(0, 1fr\) minmax\(0, 2fr\)/);
    expect(block(".ws-label-value__row")).toContain("display: contents");
    fireEvent.click(screen.getByRole("button", { name: "Змінити назву" }));
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it("DS-24@ui-base FR 1: a long value wraps and a word without spaces breaks (long text)", () => {
    render(<LabelValueGrid label="Параметри" items={[{ id: "a", label: "Опис", value: LONG }]} />);
    expect(screen.getByText(LONG)).toBeTruthy();
    expect(block(".ws-label-value__text")).toContain("overflow-wrap: anywhere");
    expect(block(".ws-label-value__value")).toContain("min-inline-size: 0");
  });

  it("DS-24@ui-base FR 1: a pencil that cannot act keeps its place, does not fire and gives the reason (disabled)", () => {
    const onClick = vi.fn();
    render(
      <LabelValueGrid
        label="Параметри"
        items={[
          {
            id: "a",
            label: "Власник",
            value: "Ви",
            edit: { label: "Змінити власника", onClick, disabledReason: "Лише власник" },
          },
        ]}
      />,
    );
    const pencil = screen.getByRole("button", { name: "Змінити власника" });
    expect(pencil.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(pencil);
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByText("Лише власник")).toBeTruthy();
  });

  it("DS-24@ui-base FR 1: loading shows a skeleton and no list", () => {
    render(<LabelValueGrid label="Параметри" loading items={[{ id: "a", label: "" }]} />);
    expect(screen.queryByRole("term")).toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  });
});

describe("DS-24@ui-base FR 1: card header", () => {
  it("DS-24@ui-base FR 1: the title is a heading in sentence case, the actions and «…» follow it, «…» last", () => {
    const { container } = render(
      <CardHeader
        title="Регулярні платежі"
        level={3}
        actions={<Button label="Додати" size="sm" />}
        more={items}
      />,
    );
    expect(screen.getByRole("heading", { level: 3, name: "Регулярні платежі" })).toBeTruthy();
    const buttons = within(container.querySelector(".ws-card-header__actions") as HTMLElement).getAllByRole(
      "button",
    );
    expect(buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["Додати", "Ще дії"]);
    expect(block(".ws-card-header__title")).not.toContain("uppercase");
  });

  it("DS-24@ui-base FR 1: without actions there is no empty action box; a long title is cut with a tooltip (empty, long text)", () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    const { container } = render(<CardHeader title={LONG} id="h" />);
    expect(container.querySelector(".ws-card-header__actions")).toBeNull();
    expect(container.querySelector("#h")!.textContent).toBe(LONG);
    fireEvent.focus(container.querySelector<HTMLElement>(".ws-truncate")!);
    expect(screen.getByRole("tooltip").textContent).toBe(LONG);
  });
});

describe("DS-24@ui-base FR 1: empty state and tokens", () => {
  it("DS-24@ui-base FR 1: the empty state template has icon, heading, text and the action only when allowed", () => {
    render(
      <EmptyState
        title="Додайте першу ціль"
        text="Пояснення"
        icon="goals"
        primary={{ label: "Нова ціль", allowed: false }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Додайте першу ціль" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Нова ціль" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Нова ціль" })).toBeNull();
  });

  it("DS-24@ui-base FR 1: the template styles use tokens only and the templates hold no text of their own", () => {
    const styles = [
      ".ws-page-template > .ws-page-header",
      ".ws-label-value",
      ".ws-label-value__label",
      ".ws-label-value__value",
      ".ws-label-value__text",
      ".ws-label-value__reason",
      ".ws-card-header",
      ".ws-card-header__title",
      ".ws-card-header__actions",
    ]
      .map(block)
      .join("\n");
    expect(styles.length).toBeGreaterThan(200);
    expect(styles).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b\d+(\.\d+)?(px|rem|em)\b/);
    for (const s of sources) expect(s).not.toMatch(/[А-Яа-яІіЇїЄє]/);
  });
});
