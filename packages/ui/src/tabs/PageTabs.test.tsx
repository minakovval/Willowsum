import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { colors, radii, space } from "../tokens/index.ts";
import { PageTabs } from "./PageTabs.tsx";

const stylesheet = (name: string) =>
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), `../styles/${name}.css`), "utf8");
const rule = (css: string, selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";

const TABS = [
  { id: "a", label: "Перша", href: "#/x/a" },
  { id: "b", label: "Друга", href: "#/x/b" },
  { id: "c", label: "Третя", href: "#/x/c" },
];

describe("PageTabs (CMP-11 «Вкладки сторінки» for sub-pages with their own address)", () => {
  beforeEach(() => {
    window.location.hash = "#/x/b";
  });

  it("is a named tablist of links; only the selected tab is in the Tab order and names the panel", () => {
    render(
      <PageTabs label="Розділи" tabs={TABS} selected="b" panelId="p">
        <p>Вміст</p>
      </PageTabs>,
    );
    expect(screen.getByRole("tablist", { name: "Розділи" })).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(tabs.map((t) => t.getAttribute("href"))).toEqual(["#/x/a", "#/x/b", "#/x/c"]);
    const panel = screen.getByRole("tabpanel", { name: "Друга" });
    expect(panel.textContent).toBe("Вміст");
    expect(tabs[1]!.getAttribute("aria-controls")).toBe(panel.id);
  });

  it("← → move to the neighbouring tab (wrapping) and open it; Home and End go to the first and the last (CMP-11@poc AC1)", () => {
    render(
      <PageTabs label="Розділи" tabs={TABS} selected="b" panelId="p">
        <p>Вміст</p>
      </PageTabs>,
    );
    const second = screen.getByRole("tab", { name: "Друга" });
    fireEvent.keyDown(second, { key: "ArrowRight" });
    expect(window.location.hash).toBe("#/x/c");
    expect(document.activeElement?.textContent).toBe("Третя");
    fireEvent.keyDown(second, { key: "ArrowLeft" });
    expect(window.location.hash).toBe("#/x/a");
    fireEvent.keyDown(second, { key: "End" });
    expect(window.location.hash).toBe("#/x/c");
    fireEvent.keyDown(second, { key: "Home" });
    expect(window.location.hash).toBe("#/x/a");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Третя" }), { key: "ArrowRight" });
    expect(window.location.hash).toBe("#/x/a");
    fireEvent.keyDown(second, { key: "Enter" });
    expect(window.location.hash).toBe("#/x/a");
  });
});

describe("PageTabs in the shell (UX-09@poc)", () => {
  const sets: Record<string, { id: string; label: string }[]> = {
    "Гроші → Транзакції": [
      { id: "tx", label: "Транзакції" },
      { id: "review", label: "До розбору · 3" },
      { id: "pairs", label: "Пари · 2" },
    ],
    "Планування → Борги": [
      { id: "debts", label: "Борги" },
      { id: "plan", label: "План погашення" },
      { id: "strategy", label: "Стратегія" },
      { id: "progress", label: "Прогрес" },
    ],
  };

  it("PageTabs: the «Транзакції» and «Борги» tab sets get one tablist of pill links with the same classes (only part of the navigation item on tabs: the «Бюджет» tabs do not exist yet, so it stays uncovered)", () => {
    const shapes = Object.entries(sets).map(([name, list]) => {
      const { container, unmount } = render(
        <PageTabs
          label={name}
          tabs={list.map((t) => ({ ...t, href: `#/${t.id}` }))}
          selected={list[0]!.id}
          panelId="p"
        >
          <p>Вміст</p>
        </PageTabs>,
      );
      const shape = {
        list: container.querySelector("[role=tablist]")!.className,
        tabs: Array.from(container.querySelectorAll("[role=tab]")).map((t) => t.tagName + "." + t.className),
        labels: Array.from(container.querySelectorAll("[role=tab]")).map((t) => t.textContent),
      };
      unmount();
      return shape;
    });
    expect(shapes.map((s) => s.labels)).toEqual(Object.values(sets).map((l) => l.map((t) => t.label)));
    for (const shape of shapes) {
      expect(shape.list).toBe(shapes[0]!.list);
      expect(new Set(shape.tabs.map((t) => t.replace(/^A\./, ""))).size).toBe(1);
      expect(shape.tabs[0]).toBe(shapes[0]!.tabs[0]);
    }
  });

  it("UX-09@poc EC 1: a page with one sub-page has no tabs; its content is still shown", () => {
    render(
      <PageTabs label="Рахунки" tabs={[{ id: "a", label: "Рахунки", href: "#/a" }]} selected="a" panelId="p">
        <p>Вміст</p>
      </PageTabs>,
    );
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByText("Вміст")).toBeTruthy();
  });
});

describe("PageTabs: the «Вкладки сторінки» variant (CMP-11@poc)", () => {
  const TX = [
    { id: "tx", label: "Транзакції", href: "#/money/transactions" },
    { id: "review", label: "До розбору · 12", href: "#/money/transactions/review" },
    { id: "pairs", label: "Пари", href: "#/money/transactions/pairs" },
  ];

  it("CMP-11@poc AC2: «Гроші → Транзакції» with 12 transactions in the queue and no pair proposals shows the pills «Транзакції», «До розбору · 12», «Пари», all inside the page", () => {
    const { container } = render(
      <PageTabs label="Транзакції" tabs={TX} selected="tx" panelId="p">
        <p>Вміст</p>
      </PageTabs>,
    );
    const tabs = [...container.querySelectorAll<HTMLAnchorElement>("[role=tab]")];
    expect(tabs.map((t) => t.textContent)).toEqual(["Транзакції", "До розбору · 12", "Пари"]);
    expect(tabs.every((t) => t.classList.contains("ws-page-tab"))).toBe(true);
    // The tabs lead to sub-pages of this page only, never to another section of the product.
    expect(tabs.every((t) => t.getAttribute("href")!.startsWith("#/money/transactions"))).toBe(true);
    expect(rule(stylesheet("components"), ".ws-page-tab")).toContain("border-radius: var(--ws-radius-pill);");
  });

  it("CMP-11@poc AC3: «До розбору» chosen — a 36 px pill with radius 999 px on F1F1EF, text 0B2545 in 600; the others transparent, 566174 in 500; no divider line", () => {
    const css = stylesheet("components");
    const tokens = stylesheet("tokens");
    const light = (name: string) => tokens.match(new RegExp(`--ws-${name}:\\s*([^;]+);`))?.[1];
    render(
      <PageTabs label="Транзакції" tabs={TX} selected="review" panelId="p">
        <p>Вміст</p>
      </PageTabs>,
    );
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("До розбору · 12");
    const base = rule(css, ".ws-page-tab");
    // 36 px = space-6 (32) + space-1 (4); radius pill 999 px.
    expect(base).toContain("min-height: calc(var(--ws-space-6) + var(--ws-space-1));");
    expect(light("space-6")).toBe(`${space["space-6"]}px`);
    expect(light("space-1")).toBe(`${space["space-1"]}px`);
    expect(light("radius-pill")).toBe(`${radii["radius-pill"]}px`); // 32, 4, 999: tokens/tokens.test.ts
    // The others: transparent background (none is set; the border is transparent), 566174, weight 500.
    expect(base).not.toMatch(/background:\s*var/);
    expect(base).toContain("border: 1px solid transparent;");
    expect(base).toContain("color: var(--ws-ink-muted);");
    expect(base).toContain("font-weight: 500;");
    expect(light("ink-muted")).toBe(colors["ink-muted"].light); // value: tokens/tokens.test.ts
    // The chosen one: surface-300 F1F1EF, brand 0B2545, weight 600.
    const chosen = rule(css, '.ws-page-tab[aria-selected="true"]');
    expect(chosen).toContain("background: var(--ws-surface-300);");
    expect(chosen).toContain("color: var(--ws-brand);");
    expect(chosen).toContain("font-weight: 600;");
    expect(light("surface-300")).toBe(colors["surface-300"].light); // value: tokens/tokens.test.ts
    expect(light("brand")).toBe(colors.brand.light); // value: tokens/tokens.test.ts
    // No divider line under the row.
    expect(rule(css, ".ws-page-tabs")).not.toMatch(/border|box-shadow|background/);
  });
});

describe("PageTabs disabled tab (CMP-11@ds FR 6, AC 8)", () => {
  const WITH_DISABLED = [TABS[0]!, { ...TABS[1]!, disabled: true, disabledReason: "Немає пар" }, TABS[2]!];

  beforeEach(() => {
    window.location.hash = "#/x/a";
  });

  it("CMP-11@ds AC8: a disabled tab has aria-disabled, no address and the reason as its tooltip, and a click does not move to it", () => {
    render(
      <PageTabs label="Розділи" tabs={WITH_DISABLED} selected="a" panelId="p">
        <p>Вміст</p>
      </PageTabs>,
    );
    const tab = screen.getByRole("tab", { name: "Друга" });
    expect(tab.getAttribute("aria-disabled")).toBe("true");
    expect(tab.hasAttribute("href")).toBe(false);
    expect(tab.getAttribute("title")).toBe("Немає пар");
    fireEvent.click(tab);
    expect(window.location.hash).toBe("#/x/a");
    expect(screen.getByRole("tab", { name: "Перша" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("CMP-11@ds FR 6, FR 9: the arrows skip a disabled tab; Home and End stay on the enabled ones", () => {
    render(
      <PageTabs label="Розділи" tabs={WITH_DISABLED} selected="a" panelId="p">
        <p>Вміст</p>
      </PageTabs>,
    );
    fireEvent.keyDown(screen.getByRole("tab", { name: "Перша" }), { key: "ArrowRight" });
    expect(window.location.hash).toBe("#/x/c");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Третя" }), { key: "ArrowLeft" });
    expect(window.location.hash).toBe("#/x/a");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Перша" }), { key: "End" });
    expect(window.location.hash).toBe("#/x/c");
  });
});
