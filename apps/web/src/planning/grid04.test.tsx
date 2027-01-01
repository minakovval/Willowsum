import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState } from "../auth/testing.tsx";
import { findLoadError } from "../testing/findError.ts";

/** Without a budget: `GET /v1/budget` answers `null` (BUD-02 d), the empty state of #541). */
const noBudget = () => fakeApi({ "GET /v1/budget": { status: 200, body: { budget: null } } }).client;

/** Without goals: `GET /v1/goals` answers an empty list (BUD-05 c), the empty state of #541). */
const noGoals = () => fakeApi({ "GET /v1/goals": { status: 200, body: { goals: [] } } }).client;

/**
 * GRID-04@poc: the page grids of «Планування». The measured layout at 1280 px (AC1) is in e2e/layout.spec.ts; here
 * the regions, the empty slots and the CSS rules that make the columns. S-141 is in recurring/bud07c-recurring.test.tsx.
 */
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "planning.css"), "utf8").replace(
  /\s+/g,
  " ",
);

const regions = (page: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-plan-page='${page}'] > [data-plan-region]`)].map((e) => [
    e.dataset.planRegion,
    e.className.match(/plan-span-(\d+)/)?.[1],
  ]);

/** A region of the page, once it shows (the page waits for the space's «сьогодні», ARC-03@poc FR 7). */
const region$ = (name: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-plan-region='${name}']`);
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("GRID-04@poc page grids of «Планування»", () => {
  const stacked = () =>
    [...document.querySelectorAll("[data-plan-region='side'] > [data-plan-region]")].map((e) =>
      e.getAttribute("data-plan-region"),
    );

  it("GRID-04@poc FR 1, AC1: «Бюджет» — the header, the categories on 8 columns and the three cards in one column of 4", async () => {
    renderAt(
      "#/planning/budget",
      fakeApi({ "GET /v1/budget": () => new Promise<never>(() => undefined) }).client,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Бюджет");
    // The grid comes once the space's «сьогодні» is known (ARC-03@poc FR 7).
    await waitFor(() => expect(regions("budget")).not.toEqual([]));
    // The cards stand first in the DOM (on a narrow window they are above the table), the table is drawn on the left.
    expect(regions("budget")).toEqual([
      ["side", "4"],
      ["categories", "8"],
    ]);
    expect(stacked()).toEqual(["spendable", "income", "recurring"]);
    expect(document.querySelector("[data-plan-region='side']")!.className).toContain("plan-stack");
  });

  it("GRID-04@poc FR 1: from Expanded the table is on columns 1–8 and the column of cards on 9–12, in one row, with no band gap", () => {
    expect(css).toContain('.plan-grid[data-plan-page="budget"] { grid-auto-flow: row dense; }');
    expect(css).toContain(
      '.plan-grid[data-plan-page="budget"] > [data-plan-region="side"] { grid-column: 9 / -1; }',
    );
    expect(css).toContain(
      '.plan-grid[data-plan-page="budget"] > [data-plan-region="categories"].plan-span-8 { grid-column: 1 / span 8; margin-block-start: 0; }',
    );
    // A card of the column keeps its own height: no slot minimum stretches it.
    expect(css).toContain('.plan-grid[data-plan-page="budget"] .plan-stack > .plan-slot { min-height: 0; }');
  });

  it("GRID-04@poc EC1: without a budget there are no empty cards, only the empty state", async () => {
    renderAt("#/planning/budget", noBudget());
    expect(await screen.findByRole("heading", { level: 2, name: "Бюджету ще немає" })).toBeTruthy();
    expect(regions("budget")).toEqual([["categories", "12"]]);
    expect(document.querySelectorAll(".plan-slot")).toHaveLength(0);
    expect(css).toContain("align-items: stretch;");
    expect(css).toContain("grid-template-columns: repeat(var(--ws-columns), minmax(0, 1fr));");
    expect(css).toContain("gap: var(--ws-gutter);");
  });

  it("GRID-04@poc EC1: a budget that fails to load shows one message with «Спробувати ще раз» and no empty cards", async () => {
    renderAt(
      "#/planning/budget",
      fakeApi({ "GET /v1/budget": { status: 500, body: { code: "INTERNAL" } } }).client,
    );
    const alert = await findLoadError();
    expect(within(alert).getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
    expect(document.querySelectorAll("[data-state='error']")).toHaveLength(1);
    expect(regions("budget")).toEqual([["categories", "12"]]);
    expect(document.querySelectorAll(".plan-slot")).toHaveLength(0);
  });

  it("GRID-04@poc FR 3, AC1: «Цілі» — the list on 4 columns, the detail with the projection and the links on 8", async () => {
    // The page loads: the grid of the loaded page stands already (BUD-05@poc FR 1, rule 5: the skeleton repeats it).
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    renderAt(
      "#/planning/goals",
      fakeApi({
        "GET /v1/goals": async () => (await gate, { status: 200, body: { goals: [] } }),
      }).client,
    );
    await region$("list");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Цілі");
    expect(regions("goals")).toEqual([
      ["list", "4"],
      ["detail", "8"],
    ]);
    const detail = document.querySelector("[data-plan-region='detail']")!;
    expect([...detail.children].map((c) => c.getAttribute("data-plan-region"))).toEqual([
      "goal",
      "projection",
    ]);
    release();
    await screen.findByRole("heading", { level: 2, name: "Додайте першу ціль" });
  });

  it("GRID-04@poc FR 1, FR 3, FR 5: spans of 4, 8 and 12 columns apply from Expanded (1024 px); below it a region takes the whole width", () => {
    expect(css).toContain(
      "@media (min-width: 1024px) { .plan-grid > .plan-span-4 { grid-column: span 4; } .plan-grid > .plan-span-8 { grid-column: span 8; }",
    );
    expect(css).toContain(".plan-grid > .plan-region { grid-column: 1 / -1;");
  });

  it("GRID-04@poc FR 1: the grid has one h1 and no page of its own values — only tokens", () => {
    renderAt("#/planning/budget", fakeApi({}).client);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\d+px(?!\))/);
  });

  it("GRID-04@poc EC1: without a budget the page shows the empty state with an explanation, in the categories region", async () => {
    renderAt("#/planning/budget", noBudget());
    const region = await region$("categories");
    expect(await within(region).findByRole("heading", { level: 2, name: "Бюджету ще немає" })).toBeTruthy();
    expect(region.textContent).toContain("Бюджет показує, скільки можна витратити до кінця місяця");
  });

  it("GRID-04@poc EC2: without goals the page shows one empty state «Додайте першу ціль» on the whole width, with no grid of regions and no empty cards", async () => {
    renderAt("#/planning/goals", noGoals());
    const title = await screen.findByRole("heading", { level: 2, name: "Додайте першу ціль" });
    const empty = title.closest("section")!;
    expect(empty.textContent).toContain("Відкладайте на подорож, покупку чи подушку безпеки");
    expect(empty.closest("[data-plan-region]")).toBeNull();
    expect(document.querySelector("[data-plan-page]")).toBeNull();
    expect(document.querySelectorAll(".plan-slot")).toHaveLength(0);
  });

  it("UX-09@ds AC20: «Великі покупки» is not built — its address says «ще будується» and shows no plan page", () => {
    renderAt("#/planning/afford", fakeApi({}).client);
    expect(document.querySelector("[data-plan-page]")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Великі покупки");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Ще будується");
  });

  const navLabels = () =>
    [...document.querySelectorAll(".ws-nav-page .ws-nav-label")].map((e) => e.firstChild?.textContent);

  it("GRID-04@poc FR 6, AC2, AC5: «Бюджет» is the root of «Планування»; «Борги» is in the menu", () => {
    renderAt("#/planning", fakeApi({}).client);
    expect(window.location.hash).toBe("#/planning/budget");
    const sections = [...document.querySelectorAll(".ws-nav-top-item")].map((e) => e.textContent);
    expect(sections).toEqual(["Головна", "Гроші", "Активи", "Планування", "Ще"]);
    expect(navLabels()).toEqual([
      "Бюджет",
      "Цілі",
      "Регулярні платежі",
      "Великі покупки",
      "Борги",
      "Прогноз",
      "Звіти",
    ]);
  });

  it("GRID-04@poc AC5, EC3: without any debt «Борги» opens and shows its empty state", async () => {
    renderAt("#/planning/debts", fakeApi({ "GET /v1/debts": { status: 200, body: { debts: [] } } }).client);
    expect(await screen.findByRole("heading", { name: "Боргів не додано" })).toBeTruthy();
    expect(navLabels()).toContain("Борги");
  });

  it("GRID-04@poc AC5: every page of «Планування» opens and «Борги» is in the menu", () => {
    for (const hash of [
      "#/planning/budget",
      "#/planning/goals",
      "#/planning/recurring",
      "#/planning/debts",
    ]) {
      renderAt(hash, fakeApi({}).client);
      expect(screen.getByRole("heading", { level: 1 }), hash).toBeTruthy();
      expect(navLabels(), hash).toContain("Борги");
      cleanup();
    }
  });
});
