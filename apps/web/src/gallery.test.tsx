import { useState, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  colors,
  COLOR_TOKEN_NAMES,
  contrastRatio,
  formatRatio,
  HideAmountsProvider,
  Icon,
  IconButton,
  POC_ICON_GROUPS,
  PRODUCT_ICONS,
  space,
  STATUS_DICTIONARY,
  ThemeProvider,
} from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { BRAND_NAME, CATALOGUES, I18nProvider, useI18n, type MessageKey } from "@willowsum/i18n";
import { App } from "./App.tsx";
import {
  AmountsSection,
  ColorsSection,
  ContrastSection,
  GalleryControls,
  GalleryHeader,
  Section,
} from "./pages/GalleryTokensPage.tsx";
import { AmountFitDemo } from "./pages/AmountFitDemo.tsx";
import { ButtonDemo } from "./pages/ButtonDemo.tsx";
import { CheckboxDemo } from "./pages/CheckboxDemo.tsx";
import { HeaderChipDemo } from "./pages/HeaderChipDemo.tsx";
import { DateFieldDemo } from "./pages/DateFieldDemo.tsx";
import { AmountDisplayDemo, DeltaV2Demo, GoalProgressDemo, RingProgressDemo } from "./pages/DataV2Demo.tsx";
import { AmountCurrencyDemo, DateFieldV2Demo } from "./pages/FieldV2Demo.tsx";
import { FieldDemo } from "./pages/FieldDemo.tsx";
import { FilterBarDemo } from "./pages/FilterBarDemo.tsx";
import { ChoiceDemo } from "./pages/ChoiceDemo.tsx";
import { DisclosureDemo } from "./pages/DisclosureDemo.tsx";
import { LinkDemo } from "./pages/LinkDemo.tsx";
import { SortHeaderDemo } from "./pages/SortHeaderDemo.tsx";
import { ListRowDemo } from "./pages/ListRowDemo.tsx";
import { PaginationDemo } from "./pages/PaginationDemo.tsx";
import { PeriodPickerDemo } from "./pages/PeriodPickerDemo.tsx";
import { SelectDemo } from "./pages/SelectDemo.tsx";
import { SelectionBarDemo } from "./pages/SelectionBarDemo.tsx";
import { SkeletonDemo } from "./pages/SkeletonDemo.tsx";
import { ToastDemo } from "./pages/ToastDemo.tsx";
import { BannerDemo } from "./pages/BannerDemo.tsx";
import { TooltipDemo } from "./pages/TooltipDemo.tsx";
import { ListToolbarDemo, ListToolbarFullDemo } from "./pages/ListToolbarDemo.tsx";
import { TransactionRowDemo } from "./pages/TransactionRowDemo.tsx";
import { StatusDemo } from "./pages/StatusDemo.tsx";
import { DialogDemo } from "./pages/DialogDemo.tsx";
import { MoreActionsDemo } from "./pages/MoreActionsDemo.tsx";
import { ChartsDemo } from "./pages/ChartsDemo.tsx";
import { BudgetChartDemo } from "./pages/BudgetChartDemo.tsx";
import { ViewSwitchDemo } from "./pages/ViewSwitchDemo.tsx";
import { ProgressDemo } from "./pages/ProgressDemo.tsx";
import { StatesDemo } from "./pages/StatesDemo.tsx";
import { TableDemo } from "./pages/TableDemo.tsx";
import { TabsDemo } from "./pages/TabsDemo.tsx";

/** No-break spaces (DS-08 item 11) compare as ordinary spaces. */
const norm = (s: string | null) => (s ?? "").replace(/&nbsp;|\u00A0|\u202F/g, " ");

/**
 * The page controls (theme, language, «Приховати суми»). The gallery renders every section at once
 * (about 4 350 elements), so a document-wide `screen.getByLabelText` takes about 2 s in jsdom and
 * `screen.getByRole(…, { name })` about 0.9 s; under a loaded full run that passed the 5 s limit.
 * Queries by label or by accessible name are scoped to the part of the page they test.
 */
const openDialog = (role: "dialog" | "alertdialog", name: string) => {
  const el = document.querySelector<HTMLElement>("dialog.ws-dialog")!;
  expect(el.getAttribute("role") ?? "dialog").toBe(role);
  expect(document.getElementById(el.getAttribute("aria-labelledby")!)!.textContent).toBe(name);
  return within(el);
};
const controls = () => within(document.querySelector<HTMLElement>("section.gallery-controls")!);

/** The PoC gallery is design v1; v2 is the default, so a test of it asks for v1 (removed after each test). */
const askForV1 = () => document.documentElement.setAttribute("data-design", "v1");
afterEach(() => document.documentElement.removeAttribute("data-design"));

/** One demo alone in the I18n provider; the full-page test checks that the demo sits in its gallery section. */
const renderSection = (demo: ReactNode) =>
  render(
    <I18nProvider initialLocale="uk">
      <HideAmountsProvider>{demo}</HideAmountsProvider>
    </I18nProvider>,
  );

/** The gallery parts the page is made of, with the providers the page gets from the app (no routing is read by them). */
const renderGallery = (parts: ReactNode) =>
  render(
    <I18nProvider initialLocale="uk">
      <ThemeProvider>
        <HideAmountsProvider>{parts}</HideAmountsProvider>
      </ThemeProvider>
    </I18nProvider>,
  );

/** One gallery section as the page builds it: its heading from the same message key, then the demo. */
function GallerySection({
  id,
  titleKey,
  children,
}: {
  id: string;
  titleKey: MessageKey;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Section id={id} component="DS-22" title={t(titleKey)}>
      {children}
    </Section>
  );
}
const renderDemo = (id: string, titleKey: MessageKey, demo: ReactNode) =>
  renderGallery(
    <GallerySection id={id} titleKey={titleKey}>
      {demo}
    </GallerySection>,
  );

/** The icon set of the «Іконки» section with its captions (the section is inline in the page, so the set is rebuilt here). */
function IconSet() {
  const { t } = useI18n();
  return (
    <ul>
      {Object.values(POC_ICON_GROUPS)
        .flat()
        .map((name) => (
          <li key={name}>
            <Icon name={name} size={24} />
            <code>{name}</code>
          </li>
        ))}
      {Object.entries(PRODUCT_ICONS).map(([kind, name]) => (
        <li key={kind}>
          <Icon name={name} size={24} />
          <span>{t(`gallery.icons.product.${kind}` as Parameters<typeof t>[0])}</span>
        </li>
      ))}
    </ul>
  );
}

/** The seven icon-only buttons of «Кнопки лише з іконкою» (inline in the page), with the filter that toggles. */
function IconOnlyButtons() {
  const { t, setLocale } = useI18n();
  const [filtered, setFiltered] = useState(false);
  return (
    <section>
      <IconButton icon="options" label={t("gallery.iconButtons.options")} />
      <IconButton icon="columns" label={t("gallery.iconButtons.columns")} />
      <IconButton icon="sort" label={t("gallery.iconButtons.sort")} />
      <IconButton
        icon="filter"
        label={t("gallery.iconButtons.filter")}
        pressed={filtered}
        onClick={() => setFiltered((v) => !v)}
      />
      <IconButton icon="edit" label={t("gallery.iconButtons.edit")} />
      <IconButton icon="settings" label={t("gallery.iconButtons.settings")} />
      <IconButton icon="close" label={t("gallery.iconButtons.close")} />
      <button type="button" onClick={() => setLocale("en")}>
        English
      </button>
    </section>
  );
}

/**
 * The Dialog section alone, not the whole gallery: its tests only open dialogs from the section's buttons, and
 * rendering every section (about 4 350 elements) cost about 1 s per test and put the form test at 5.3 s of 5 s.
 */
const renderDialogSection = () => renderSection(<DialogDemo />);

describe("/gallery/tokens (DS-22)", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    installMatchMedia({ width: 390 });
    window.location.hash = "#/gallery/tokens";
  });
  afterEach(() => {
    vi.restoreAllMocks();
    // A test that fails between vi.useFakeTimers() and vi.useRealTimers() must not leave fake timers on.
    vi.useRealTimers();
  });

  it("is outside the app navigation, has one h1 and is closed to indexing", () => {
    askForV1();
    // The app itself at `#/gallery/tokens`: only the router shows that the page opens outside the app shell.
    render(<App />);
    // The only `nav` landmarks are the Pagination demos (CMP-13) and the samples of the header (CMP-69, each named
    // apart, ShellHeader.test.tsx); there is no app navigation.
    // DOM selectors, not `*ByRole`: a role query computes the accessible tree of the whole page (4 350 elements) and
    // took about 0.4 s of this test's 2 s; the page has no hidden navigation or heading, so the lists are the same.
    // A DOM selector would still match an element whose role was overridden, so the explicit role is asserted too
    // (no explicit role, or the one the query looked for): what `*ByRole` checked, without the accessible tree.
    for (const nav of document.querySelectorAll('nav, [role="navigation"]')) {
      expect(nav.getAttribute("role") ?? "navigation").toBe("navigation");
      if (!nav.closest(".gallery-shell")) expect(nav.getAttribute("aria-label")).toBe("Сторінки списку");
    }
    expect(document.querySelector(".ws-shell, #ws-nav")).toBeNull();
    const h1s = [...document.querySelectorAll('h1, [role="heading"][aria-level="1"]')];
    expect(h1s.map((h) => h.getAttribute("role") ?? "heading")).toEqual(["heading"]);
    expect(h1s.map((h) => h.textContent)).toEqual(["Дизайн-токени"]);
    expect(document.head.querySelector('meta[name="robots"]')!.getAttribute("content")).toContain("noindex");
    // The Progress, Dialog, states and Table sections are on the page with their demos (their other tests render the demos alone).
    const section = (id: string) => document.getElementById(id)!.closest("section")!;
    expect(document.getElementById("g-progress")!.textContent).toBe("Прогрес");
    expect(section("g-progress").querySelector('[data-case="queue"]')).not.toBeNull();
    expect(document.getElementById("g-status")!.textContent).toBe("Словник статусів «Планування»");
    expect(section("g-status").querySelector('[data-case="usage"]')).not.toBeNull();
    expect(document.getElementById("g-states")!.textContent).toBe("Стани екранів");
    expect(section("g-states").querySelector('[data-case="state-empty-area"]')).not.toBeNull();
    expect(document.getElementById("g-table")!.textContent).toBe("Таблиця");
    expect(section("g-table").querySelector('[data-case="table-wide"]')).not.toBeNull();
    expect(document.getElementById("g-table-variants")!.textContent).toBe(
      "Таблиця: порівняння, рішення, прийняття, питання",
    );
    for (const c of ["compare", "decision", "accept", "question", "amount"])
      expect(section("g-table-variants").querySelector(`[data-case="table-${c}"]`)).not.toBeNull();
    // IMP-04@main-flows FR 4 (G19 part 2): the comparison of a re-imported table.
    expect(document.getElementById("g-reimport")!.textContent).toBe(
      "Повторний імпорт таблиці: порівняння та рішення",
    );
    expect(section("g-reimport").querySelector('[data-case="reimport"] table')).not.toBeNull();
    expect(document.getElementById("g-dialog")!.textContent).toBe("Діалог");
    for (const c of ["delete", "form", "word", "error"])
      expect(section("g-dialog").querySelector(`button[data-case="${c}"]`)).not.toBeNull();
    // The Icons, icon-only buttons, Transaction row and Toolbar sections are on the page (their tests render the part alone);
    // CMP-33@poc: the page itself lists the PoC set and names the same seven buttons as the rebuilt parts.
    const codes = [...section("g-icons").querySelectorAll("code")].map((c) => c.textContent);
    expect(codes).toContain("mortgage");
    for (const name of ["property", "wine", "insurance-health", "investment-public"])
      expect(
        codes.some((c) => c?.includes(name)),
        name,
      ).toBe(false);
    expect(within(section("g-icons")).getByText("Інше")).toBeTruthy();
    for (const icon of section("g-icons").querySelectorAll(".ws-icon"))
      expect(icon.getAttribute("aria-hidden")).toBe("true");
    const iconButtons = [...section("g-icon-buttons").querySelectorAll('button, [role="button"]')];
    expect(iconButtons.every((b) => (b.getAttribute("role") ?? "button") === "button")).toBe(true);
    expect(iconButtons.map((b) => norm(b.getAttribute("aria-label")))).toEqual([
      "Параметри",
      "Колонки",
      "Сортувати",
      "Фільтр",
      "Редагувати",
      "Налаштування рахунку",
      "Закрити",
      CATALOGUES.uk["gallery.iconButtons.compact"],
      "Показати (фокус лишається в полі)",
    ]);
    expect(section("g-icon-buttons").querySelector('[data-case="icon-button-compact"]')!.className).toContain(
      "ws-icon-button-compact",
    );
    for (const b of iconButtons) expect(b.textContent).toBe("");
    expect(document.getElementById("g-transaction-row")!.textContent).toBe("Рядок транзакції");
    expect(section("g-transaction-row").querySelector('[data-case="tx-table-sortable"]')).not.toBeNull();
    expect(document.getElementById("g-toolbar")!.textContent).toBe("Панель списку");
    expect(section("g-toolbar").querySelector('[data-case="toolbar"]')).not.toBeNull();
    expect(document.getElementById("g-datalist")!.textContent).toContain("Універсальний список");
    expect(section("g-datalist").querySelector('[data-case="datalist-dropped"]')).not.toBeNull();
    // The sections whose tests render the demo alone in its section (#533) hold that demo on the page.
    for (const [id, demo] of [
      ["g-fit", ".gallery-fit"],
      ["g-tooltip", '[data-case="cut"]'],
      ["g-skeleton", '[data-case="tile"]'],
      ["g-card", '[data-case="card-long"]'],
      ["g-toast", ".gallery-toast"],
      ["g-select", '[data-case="default"]'],
      ["g-button", '[data-case="button-sizes"]'],
      ["g-link", '[data-case="link-forms"]'],
      ["g-choice-card", '[data-case="choice-select"]'],
      ["g-header-chip", '[data-case="toggle-chips"]'],
      ["g-pagination", '[data-case="pagination-live"]'],
      ["g-field", '[data-case^="field-"]'],
      ["g-date", ".gallery-select__grid"],
      ["g-list-row", '[data-case="list-row-opened"]'],
      ["g-selection-bar", '[data-case="selection-bar"]'],
      ["g-filter-bar", '[data-case="filter-bar"]'],
      ["g-view-switch", '[data-case="menu-a"]'],
      ["g-budget-chart", '[data-case="budget-full"]'],
    ] as const)
      expect(section(id).querySelector(demo), id).not.toBeNull();
    // 20 s as in imp09-rules and dat03-bulk: this case renders the whole page once (about 4 350 elements, charts
    // about half of it; 1.5-2.5 s on an idle machine, the first render of the file pays the cold start) and 5 s
    // left it under 2x headroom on a loaded CI runner (#610: PRs #1240, #1233). Its assertions are unchanged.
  }, 20_000);

  it("CMP-58@accounts gallery: the View switch section shows the same button in two cards, the list group, no switch for one view, the inactive switch, loading and error", () => {
    window.localStorage.clear();
    const { container } = renderSection(<ViewSwitchDemo />);
    const at = (id: string) => container.querySelector<HTMLElement>(`[data-case="${id}"]`)!;
    expect(within(at("menu-a")).getByRole("button", { name: "Вигляд: Смуга" })).toBeTruthy();
    expect(within(at("menu-b")).getByRole("button", { name: "Вигляд: Накопичено" })).toBeTruthy();
    expect(within(at("group")).getByRole("radiogroup", { name: "Показати як" })).toBeTruthy();
    expect(at("single").querySelector(".ws-view-switch")).toBeNull();
    expect(within(at("disabled")).getByRole("button").getAttribute("aria-disabled")).toBe("true");
    expect(at("loading").querySelector(".ws-skeleton")).not.toBeNull();
    expect(within(at("loading")).getByRole("button", { name: /^Вигляд:/ })).toBeTruthy();
    expect(within(at("error")).getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
    expect(within(at("error")).getByRole("button", { name: /^Вигляд:/ })).toBeTruthy();
    fireEvent.click(within(at("menu-a")).getByRole("button", { name: "Вигляд: Смуга" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Кільце" }));
    // Each view has content of its own (owner, 2026-12-24: the cards were empty).
    expect(at("menu-a").querySelector('[data-view="donut"] .ws-list-row')).not.toBeNull();
    expect(at("menu-b").querySelector('[data-view="cumulative"] .ws-chart')).not.toBeNull();
    fireEvent.click(within(at("group")).getByRole("radio", { name: "Таблиця" }));
    expect(within(at("group")).getByRole("table", { name: "Рахунки" })).toBeTruthy();
  });

  it("CMP-11@accounts gallery: the card tabs show the selected tab, the count pill, the disabled tab with its reason and the loading panel with the tabs available", () => {
    const { container } = renderSection(<TabsDemo />);
    const at = (id: string) => container.querySelector<HTMLElement>(`[data-case="${id}"]`)!;
    const card = within(at("tabs-card"));
    expect(card.getByRole("tab", { name: "Документи, 4" }).getAttribute("aria-selected")).toBe("true");
    expect(card.getByRole("tab", { name: "Історія" }).getAttribute("aria-disabled")).toBe("true");
    expect(card.getByRole("tab", { name: "Історія" }).getAttribute("title")).toContain("з'явиться");
    fireEvent.click(card.getByRole("tab", { name: "Історія" }));
    expect(card.getByRole("tabpanel").textContent).toBe("Вміст вкладки: Документи");
    expect(at("tabs-loading").querySelector(".ws-skeleton")).not.toBeNull();
    expect(within(at("tabs-loading")).getAllByRole("tab")).toHaveLength(4);
  });

  it("CMP-24@accounts gallery: three failed retries make «Довідка і підтримка» the main action and it opens the form with the code", () => {
    const { container } = renderSection(<StatesDemo />);
    const at = container.querySelector<HTMLElement>('[data-case="state-error-support"]')!;
    const retry = () => within(at).getByRole("button", { name: "Спробувати ще раз" });
    for (let i = 0; i < 3; i += 1) fireEvent.click(retry());
    const support = within(at).getByRole("button", { name: "Довідка і підтримка" });
    expect(support.className).toContain("ws-button-primary");
    fireEvent.click(support);
    expect(at.textContent).toContain("код запиту підставлено: ACC-7F3A");
  });

  it("CMP-26@accounts gallery: the list of assets is remembered as a table after a reload", () => {
    window.localStorage.clear();
    const first = renderSection(<TableDemo />);
    const at = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-case="table-view"]')!;
    expect(within(at(first.container)).queryByRole("table")).toBeNull();
    fireEvent.click(within(at(first.container)).getByRole("radio", { name: "Таблиця" }));
    expect(within(at(first.container)).getByRole("table")).toBeTruthy();
    first.unmount();
    const second = renderSection(<TableDemo />);
    expect(within(at(second.container)).getByRole("table")).toBeTruthy();
    window.localStorage.clear();
  });

  it("CMP-32@accounts gallery: the open panel foot reads «Показати N транзакцій» and follows the draft", () => {
    renderSection(<FilterBarDemo />);
    fireEvent.click(screen.getByRole("button", { name: "Фільтри · 2" }));
    expect(screen.getByRole("button", { name: /^Показати 64\s+транзакції$/ })).toBeTruthy();
  });

  it("shows every colour token in both themes with computed contrast ratios", () => {
    askForV1();
    const { container } = renderGallery(
      <>
        <ColorsSection />
        <ContrastSection />
      </>,
    );
    const panels = container.querySelectorAll("#g-colors ~ .gallery-themes > [data-theme]");
    expect([...panels].map((p) => p.getAttribute("data-theme"))).toEqual(["light", "dark"]);
    for (const name of COLOR_TOKEN_NAMES) {
      expect(panels[0]!.textContent).toContain(colors[name].light);
      expect(panels[1]!.textContent).toContain(colors[name].dark);
    }
    const inkOnPaper = formatRatio(contrastRatio(colors.ink.light, colors["surface-100"].light));
    expect(container.querySelector("#g-contrast")!.parentElement!.textContent).toContain(`${inkOnPaper} : 1`);
    // No contrast pair fails: both contrast tables (the Progress section shows «✕ Помилка» as a state on purpose).
    const tables = container.querySelectorAll("#g-contrast ~ .gallery-themes > [data-theme]");
    expect(tables).toHaveLength(2);
    for (const table of tables) expect(norm(table.textContent)).not.toContain("✕ Помилка");
  });

  it("switches the page theme and hides amounts while keeping percentages", () => {
    askForV1();
    const { container } = renderGallery(
      <>
        <GalleryControls />
        <AmountsSection />
      </>,
    );
    act(() => controls().getByLabelText("Темна").click());
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    const amounts = container.querySelector("#g-amounts")!.parentElement!;
    expect(norm(amounts.textContent)).toContain("284 650,00 ₴");
    act(() => controls().getByRole("switch", { name: "Приховати суми" }).click());
    expect(norm(amounts.innerHTML)).not.toContain("284 650");
    expect(norm(amounts.textContent)).toContain("•••");
    expect(norm(amounts.textContent)).toContain("+2,4 %");
    expect(within(amounts as HTMLElement).getAllByRole("button", { name: "Сума прихована" }).length).toBe(4);
  });

  it("abbreviates large amounts with units and layout of the interface language (DS-04 item 11)", () => {
    // jsdom has no layout: every box is 40 px wide and text is 10 px per character, so the large
    // amounts do not fit and switch to the abbreviated form.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { width: (this.textContent ?? "").length * 10 } as DOMRect;
    });
    const { container } = renderGallery(
      <>
        <GalleryControls />
        <AmountFitDemo />
      </>,
    );
    const fit = () => norm(container.querySelector(".gallery-fit")!.innerHTML);
    expect(fit()).toContain("12,35 трлн €");
    expect(fit()).toContain("1,23 млн ₴");
    act(() => controls().getByLabelText("English").click());
    expect(fit()).toContain("€12.35tn");
    expect(fit()).toContain("₴1.23M");
  });

  it("DS-04@poc AC13, FR 15: «Великі суми і скорочення» shows 0,01 € to 12 345 678 901,00 € in cards of 360, 240, 160 and 110 px, abbreviated with the full value in a tooltip", () => {
    // jsdom has no layout: every box is 40 px wide and text is 10 px per character, so the large
    // amounts do not fit and switch to the abbreviated form; 0,01 € is never abbreviated.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { width: (this.textContent ?? "").length * 10 } as DOMRect;
    });
    const { container } = renderDemo("g-fit", "gallery.fit.title", <AmountFitDemo />);
    const section = container.querySelector("#g-fit")!;
    expect(section.textContent).toBe("Великі суми і скорочення");
    const cases = [...container.querySelectorAll(".gallery-fit__case")];
    expect(cases.map((c) => (c.querySelector(".gallery-fit__box") as HTMLElement).style.inlineSize)).toEqual([
      "360px",
      "240px",
      "160px",
      "110px",
    ]);
    for (const box of cases) {
      const text = norm(box.textContent);
      expect(text).toContain("0,01 €");
      expect(norm(box.innerHTML)).toContain("12,35 млрд €");
      // The full value stays in the tooltip (CMP-25@poc) and for screen readers.
      const tips = [...box.querySelectorAll(".ws-amount-fit[aria-describedby]")].map((el) =>
        norm(document.getElementById(el.getAttribute("aria-describedby")!)!.textContent),
      );
      expect(tips).toContain("12 345 678 901,00 €");
      // Each amount is one unbreakable run.
      expect(box.querySelectorAll(".ws-amount-fit").length).toBe(5);
    }
  });

  it("CMP-33@poc, DS-12@poc FR 10: «Іконки» shows the PoC set — no asset-type, insurance or investment icons; products end with «Інше»", () => {
    // The set the Icons section lists (POC_ICON_GROUPS, PRODUCT_ICONS) rendered with its captions, not the whole gallery.
    const { container } = render(
      <I18nProvider initialLocale="uk">
        <IconSet />
      </I18nProvider>,
    );
    const icons = container;
    const codes = [...icons.querySelectorAll("code")].map((c) => c.textContent);
    expect(codes).toContain("mortgage");
    expect(codes).toContain("options");
    // DS-12 glyphs of the goal templates (owner decision 2026-11-19).
    for (const name of ["plane", "bag", "laptop", "shield"]) expect(codes, name).toContain(name);
    for (const name of ["property", "wine", "insurance-health", "investment-public"]) {
      expect(
        codes.some((c) => c?.includes(name)),
        name,
      ).toBe(false);
    }
    expect(within(icons as HTMLElement).getByText("Інше")).toBeTruthy();
    // Every icon on the page is decorative next to its caption.
    for (const icon of icons.querySelectorAll(".ws-icon"))
      expect(icon.getAttribute("aria-hidden")).toBe("true");
  });

  it("CMP-33@poc AC3, DS-12@poc AC2: «Кнопки лише з іконкою» — every icon-only button has a name and the same tooltip", () => {
    const { container } = render(
      <I18nProvider initialLocale="uk">
        <IconOnlyButtons />
      </I18nProvider>,
    );
    const section = container.firstElementChild as HTMLElement;
    const buttons = within(section)
      .getAllByRole("button")
      .filter((b) => b.textContent === "");
    expect(buttons.map((b) => norm(b.getAttribute("aria-label")))).toEqual([
      "Параметри",
      "Колонки",
      "Сортувати",
      "Фільтр",
      "Редагувати",
      "Налаштування рахунку",
      "Закрити",
    ]);
    for (const button of buttons) {
      expect(button.textContent).toBe("");
      act(() => button.focus());
      const tip = document.getElementById(button.getAttribute("aria-describedby")!)!;
      expect(tip.hidden).toBe(false);
      expect(tip.textContent).toBe(button.getAttribute("aria-label"));
    }
    const filter = within(section).getByRole("button", { name: "Фільтр" });
    expect(filter.getAttribute("aria-pressed")).toBe("false");
    act(() => filter.click());
    expect(filter.getAttribute("aria-pressed")).toBe("true");
    act(() => within(section).getByRole("button", { name: "English" }).click());
    expect(within(section).getByRole("button", { name: "Options" })).toBeTruthy();
  });

  it("CMP-25@poc gallery: the Tooltip section shows a cut-off name, a name that fits, an abbreviated amount and an icon-only button", () => {
    // jsdom has no layout: every box is 40 px wide, the names are 400 px of text, the amounts 10 px per character.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.textContent === "Подушка безпеки" ? 40 : 400;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { width: (this.textContent ?? "").length * 10 } as DOMRect;
    });
    const { container } = renderDemo("g-tooltip", "gallery.tooltip.title", <TooltipDemo />);
    expect(container.querySelector("#g-tooltip")!.textContent).toBe("Підказка");
    const at = (c: string) => container.querySelector(`[data-case="${c}"]`)!;
    const cut = at("cut").querySelector<HTMLElement>(".ws-truncate")!;
    const fits = at("fits").querySelector<HTMLElement>(".ws-truncate")!;
    expect(cut.tabIndex).toBe(0);
    expect(norm(document.getElementById(cut.getAttribute("aria-describedby")!)!.textContent)).toBe(
      "Відпустка в Карпатах з дітьми влітку 2027 року",
    );
    expect(fits.hasAttribute("tabindex")).toBe(false);
    expect(fits.hasAttribute("aria-describedby")).toBe(false);
    expect(at("amount").querySelector(".ws-amount-fit[aria-describedby]")).not.toBeNull();
    const button = within(at("icon") as HTMLElement).getByRole("button", { name: "Додати транзакцію" });
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.getAttribute("role")).toBe(
      "tooltip",
    );
  });

  it("CMP-04@poc gallery: the Checkbox section shows every state, a cut-off label and a parent that is «частково» over five items", () => {
    const { container } = renderDemo("g-checkbox", "gallery.checkbox.title", <CheckboxDemo />);
    expect(container.querySelector("#g-checkbox")!.textContent).toBe("Прапорець");
    const at = (c: string) => within(container.querySelector<HTMLElement>(`[data-case="${c}"]`)!);
    expect(at("unchecked").getByRole("checkbox").getAttribute("aria-checked")).toBe("false");
    expect(at("checked").getByRole("checkbox").getAttribute("aria-checked")).toBe("true");
    expect(at("indeterminate").getByRole("checkbox").getAttribute("aria-checked")).toBe("mixed");
    expect(container.querySelector('[data-case="hover"] .gallery-checkbox__hover')).not.toBeNull();
    expect(container.querySelector('[data-case="focus"] .gallery-checkbox__focus')).not.toBeNull();
    const disabled = at("disabled").getByRole("checkbox") as HTMLInputElement;
    expect(disabled.disabled).toBe(true);
    expect(at("disabled").getByText("Недоступно: підключення банку ще не завершено.")).toBeTruthy();
    expect(at("error").getByText("Помилка. Потрібна ваша згода, щоб продовжити.")).toBeTruthy();
    expect(at("long").getByRole("checkbox")).toBeTruthy();
    const boxes = at("group").getAllByRole("checkbox");
    expect(boxes).toHaveLength(6);
    expect(boxes[0]!.getAttribute("aria-checked")).toBe("mixed");
    act(() => boxes[3]!.click());
    act(() => boxes[4]!.click());
    act(() => boxes[5]!.click());
    expect(at("group").getAllByRole("checkbox")[0]!.getAttribute("aria-checked")).toBe("true");
  });

  it("DAT-05@poc gallery: the states section shows empty (area, block, without rights), loading, error beside a working card, partial data and «Немає доступу»", () => {
    const { container } = renderSection(<StatesDemo />);
    const at = (c: string) => within(container.querySelector<HTMLElement>(`[data-case="state-${c}"]`)!);
    expect(at("empty-area").getByRole("heading", { level: 2 }).textContent).toBe("Транзакцій ще немає");
    expect(at("empty-area").getAllByRole("button")).toHaveLength(2);
    expect(at("empty-block").getByRole("button", { name: "Створити бюджет" })).toBeTruthy();
    expect(at("empty-no-rights").queryByRole("button")).toBeNull();
    expect(at("loading").getByText("Ще завантажується…")).toBeTruthy();
    expect(at("error-area").getByText("Код: TX-503")).toBeTruthy();
    expect(at("error-block").getByText("Код: BUD-500")).toBeTruthy();
    expect(at("error-block").getByText("12 480,00 ₴")).toBeTruthy();
    expect(at("partial").getByText("Частина даних не оновлена")).toBeTruthy();
    expect(at("no-access-page").getByRole("heading", { name: "Немає доступу" })).toBeTruthy();
    expect(at("no-access-widget").queryByRole("link")).toBeNull();
    // The demos have no h1 of their own (the «Немає доступу» module demo is an h2); the page's one h1 is checked above.
    expect(screen.queryAllByRole("heading", { level: 1 })).toHaveLength(0);
  });

  it("CMP-22@poc gallery: the Skeleton section shows every variant, the slow line, and swaps the skeleton for its content", () => {
    const { container } = renderDemo("g-skeleton", "gallery.skeleton.title", <SkeletonDemo />);
    expect(container.querySelector("#g-skeleton")!.textContent).toBe("Скелетон");
    const at = (c: string) => container.querySelector(`[data-case="${c}"]`)!;
    expect(at("tile").querySelectorAll(".ws-skeleton-row > .ws-skeleton--tile")).toHaveLength(4);
    expect(at("circle").querySelectorAll(".ws-skeleton-row > .ws-skeleton--circle")).toHaveLength(4);
    expect(at("text").textContent).toContain("Ще завантажується…");
    expect(at("block").querySelector<HTMLElement>(".ws-skeleton--block")!.style.blockSize).toBe(
      `${space["space-8"] * 2}px`,
    );
    expect(at("field").querySelector(".ws-skeleton--field")).not.toBeNull();

    const swap = at("swap") as HTMLElement;
    expect(swap.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(swap.querySelectorAll(".ws-skeleton-row")).toHaveLength(3);
    act(() => within(swap).getByRole("button", { name: "Показати вміст" }).click());
    expect(swap.querySelector("[aria-busy]")).toBeNull();
    expect(swap.querySelectorAll("li")).toHaveLength(3);
    expect(within(swap).getByRole("heading", { name: "Транзакції" })).toBeTruthy();
    act(() => within(swap).getByRole("button", { name: "Показати скелетон" }).click());
    expect(swap.querySelectorAll(".ws-skeleton-row")).toHaveLength(3);
  });

  it("CMP-19@poc AC1 gallery: the Banner section shows the failed payment as an error banner with «✕», «Помилка» and «Оновити спосіб оплати», announced at once", () => {
    const { container } = renderDemo("g-banner", "gallery.banner.title", <BannerDemo />);
    expect(container.querySelector("#g-banner")!.textContent).toBe("Банер");
    const error = container.querySelector<HTMLElement>(
      '[data-case="banner-tones"] .ws-banner[data-tone="error"]',
    )!;
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.querySelector(".ws-banner-title")!.textContent).toMatch(/^Помилка/);
    expect(within(error).getByRole("button", { name: "Оновити спосіб оплати" })).toBeTruthy();
    // Every state of the view is on the page: four tones, the running action, no action, closable, inline.
    expect(container.querySelectorAll('[data-case="banner-tones"] .ws-banner')).toHaveLength(4);
    expect(container.querySelector('[data-case="banner-running"] button')).not.toBeNull();
    expect(container.querySelector('[data-case="banner-no-action"] button')).toBeNull();
    expect(
      container.querySelector('[data-case="banner-inline"] .ws-banner[data-variant="inline"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-case="banner-inline"] .ws-banner-close')).toBeNull();
    const closable = container.querySelector<HTMLElement>('[data-case="banner-closable"]')!;
    act(() => within(closable).getByRole("button", { name: "Закрити повідомлення" }).click());
    expect(closable.querySelector(".ws-banner")).toBeNull();
  });

  it("CMP-19@poc AC2 gallery, DS-03@poc AC9 gallery: three connections that need action are one banner with the count «3 підключення потребують дії»", () => {
    const { container } = renderDemo("g-banner", "gallery.banner.title", <BannerDemo />);
    const merged = container.querySelectorAll('[data-case="banner-merged"] .ws-banner');
    expect(merged).toHaveLength(1);
    expect(merged[0]!.textContent!.replace(/\u00a0/g, " ")).toContain("3 підключення потребують дії");
    expect(merged[0]!.getAttribute("data-count")).toBe("3");
  });

  it("BUD-12@poc FR 6 gallery: the Toast section shows an error under one success or information message, with «Відмінити», information and an error", () => {
    const { container } = renderDemo("g-toast", "gallery.toast.title", <ToastDemo />);
    const section = container.querySelector<HTMLElement>("#g-toast")!.closest("section")!;
    expect(container.querySelector("#g-toast")!.textContent).toBe("Спливне повідомлення");
    const show = (c: string) =>
      act(() => section.querySelector<HTMLButtonElement>(`[data-toast="${c}"]`)!.click());
    show("undo");
    expect(document.querySelectorAll(".ws-toast")).toHaveLength(1);
    const toast = () => document.querySelector<HTMLElement>(".ws-toast")!;
    expect(toast().getAttribute("role")).toBe("status");
    expect(within(toast()).getByRole("button", { name: "Відмінити" })).toBeTruthy();
    show("error");
    // CMP-20@poc AC11: the error sits under the success message, both are shown.
    expect(document.querySelectorAll(".ws-toast")).toHaveLength(2);
    show("info");
    expect(document.querySelectorAll(".ws-toast")).toHaveLength(2);
    expect(document.querySelector('.ws-toast[data-tone="info"]')).not.toBeNull();
    expect(document.querySelector(".ws-toast-stack > .ws-toast:last-child")!.getAttribute("data-tone")).toBe(
      "error",
    );
    const err = document.querySelector<HTMLElement>('.ws-toast[data-tone="error"]')!;
    expect(err.textContent).toContain("Дію не виконано");
    act(() => within(err).getByRole("button", { name: "Закрити" }).click());
    expect(document.querySelector('.ws-toast[data-tone="error"]')).toBeNull();
  });

  it("CMP-74@poc AC7 gallery: the estimated total reads «612 з ~900» without «лишилось»", () => {
    const { container } = renderSection(<ProgressDemo />);
    const text = container.querySelector('[data-case="estimate"] .ws-progress-text')!.textContent;
    expect(norm(text)).toBe("612 з ~900");
  });

  it("CMP-61@poc AC10, AC11 gallery: a single action is a named button, several are «Ще дії»; the row has the pencil and «…» at its end", () => {
    const { container } = renderSection(<MoreActionsDemo />);
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    expect(within(at("one")).getByRole("button", { name: "Експортувати" })).toBeTruthy();
    expect(within(at("many")).getByRole("button", { name: "Ще дії" })).toBeTruthy();
    expect(
      within(at("row"))
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Ще дії"]);
  });

  it("DS-12@poc FR 6 gallery: the row case is a real list row, so its «…» shows on hover or focus of the row", () => {
    const { container } = renderSection(<MoreActionsDemo />);
    const row = container.querySelector<HTMLElement>('[data-case="row"] .ws-list-row-template')!;
    expect(row.querySelector(".ws-row-actions--reveal")).not.toBeNull();
  });

  it("CMP-74@poc gallery: the Progress section shows running, counting, stacked, done and error, and a live case that steps, fails and finishes", () => {
    const { container } = renderSection(<ProgressDemo />);
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    expect(norm(at("queue").querySelector(".ws-progress-text")!.textContent)).toBe("31 з 103 · лишилось 72");
    expect(at("counting").textContent).toContain("Рахуємо…");
    expect(at("stacked").querySelector(".ws-progress-row--stacked")).not.toBeNull();
    expect(norm(at("stacked").textContent)).toContain("Розпізнаємо сторінку 4 з 12");

    const sync = at("sync");
    expect(norm(sync.querySelector('[data-row="done"] .ws-progress-text')!.textContent)).toBe(
      "✓ Готово · 1 214",
    );
    expect(norm(sync.querySelector('[data-row="running"] .ws-progress-text')!.textContent)).toBe(
      "500 з 1 200 · лишилось 700",
    );
    const error = sync.querySelector<HTMLElement>('[data-row="error"]')!;
    expect(norm(error.querySelector(".ws-progress-text")!.textContent)).toBe("✕ Помилка · 4 з 12");
    expect(within(error).getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
    expect(within(sync).getAllByRole("progressbar")).toHaveLength(3);

    const live = at("live");
    const liveBar = within(live).getByRole("progressbar", { name: "Завантаження файлів" });
    expect(liveBar.getAttribute("aria-valuenow")).toBe("0");
    act(() => within(live).getByRole("button", { name: "Наступний крок" }).click());
    expect(liveBar.getAttribute("aria-valuenow")).toBe("1");
    act(() => within(live).getByRole("button", { name: "Зупинити помилкою" }).click());
    expect(norm(live.querySelector(".ws-progress-text")!.textContent)).toBe("✕ Помилка · 1 з 6");
    act(() => within(live).getByRole("button", { name: "Спробувати ще раз" }).click());
    for (let i = 0; i < 5; i++)
      act(() => within(live).getByRole("button", { name: "Наступний крок" }).click());
    expect(norm(live.querySelector(".ws-progress-text")!.textContent)).toBe("✓ Готово · 6");
    expect(norm(within(live).getByRole("status").textContent)).toBe("Готово, 6 файлів");
    act(() => within(live).getByRole("button", { name: "Почати знову" }).click());
    expect(liveBar.getAttribute("aria-valuenow")).toBe("0");
  });

  it("DS-23@poc gallery: the Status section lists every entry of the dictionary, the usage scale with eight overspend levels, the deviation steps and the form steps", () => {
    const { container: section } = renderSection(<StatusDemo />);
    expect(section.querySelectorAll("[data-status-row]")).toHaveLength(STATUS_DICTIONARY.length);
    const overdue = section.querySelector<HTMLElement>('[data-status-row="d.overdue"]')!;
    expect(overdue.querySelector(".ws-status-marker")!.textContent).toBe("!");
    expect(norm(overdue.querySelector(".ws-status-word")!.textContent)).toBe("Прострочено на 5 дн.");
    const usage = section.querySelector<HTMLElement>('[data-case="usage"]')!;
    expect([...usage.querySelectorAll(".ws-usage")].map((u) => u.getAttribute("data-state"))).toEqual([
      "notStarted",
      "remaining",
      "remaining",
      "almost",
      "exhausted",
      "limitReached",
    ]);
    const over = [...section.querySelectorAll('[data-case="over"] .ws-usage')];
    expect(over.map((u) => u.getAttribute("data-level"))).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    const dev = [...section.querySelectorAll('[data-case="deviation"] .ws-deviation')];
    expect(dev.map((d) => d.getAttribute("data-state"))).toEqual([
      "better",
      "slightlyBetter",
      "unchanged",
      "slightlyWorse",
      "worse",
      "worse",
    ]);
    expect(section.querySelectorAll('[data-case="steps"] .ws-stepper-item')).toHaveLength(5);
  });

  it("CMP-03@poc gallery: the Select section shows the native list in every state, «з пошуком» and the list buttons", () => {
    const { container } = renderDemo("g-select", "gallery.select.title", <SelectDemo />);
    const section = container.querySelector("#g-select")!.closest("section")!;
    expect(container.querySelector("#g-select")!.textContent).toBe("Список вибору");
    const at = (c: string) => section.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    expect(within(at("default")).getByRole("combobox", { name: "Валюта" })).toBeTruthy();
    expect(at("long").querySelector("select")!.value).toBe("USD");
    expect(at("empty").querySelector(".ws-select-control--empty")).not.toBeNull();
    expect(within(at("error")).getByRole("alert").textContent).toContain("Помилка. Оберіть валюту рахунку.");
    expect((at("disabled").querySelector("select") as HTMLSelectElement).disabled).toBe(true);
    expect(at("disabled").textContent).toContain("Банк не змінюється після підключення рахунку.");
    expect(at("loading").querySelector(".ws-skeleton--field")).not.toBeNull();
    expect(within(at("categories")).getByRole("button", { name: /Категорія/ }).textContent).toContain(
      "Продукти",
    );
    expect(within(at("accounts")).getByRole("button", { name: /Рахунок/ }).textContent).toContain(
      "Поточний ··4417",
    );
    const buttons = within(at("list-buttons")).getAllByRole("button");
    expect(buttons.map((b) => norm(b.getAttribute("aria-label")))).toEqual([
      "Категорія: Усі",
      "Порівняти з: Середнє за 3 міс.",
      "Вигляд: Повний",
    ]);
  });

  it("CMP-75@ui-base FR 1: the Link section shows four kinds in rest, hover, focus and disabled, the <a> and <button> forms, an external link, running text and a long text", () => {
    const { container } = renderDemo("g-link", "gallery.link.title", <LinkDemo />);
    expect(container.querySelector("#g-link")!.textContent).toBe("Посилання");
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    for (const kind of ["default", "muted", "icon", "full"]) {
      const row = at(`link-${kind}`);
      expect(row.querySelectorAll("button.ws-text-link")).toHaveLength(4);
      expect(row.querySelectorAll('[data-state="hover"]')).toHaveLength(1);
      expect(row.querySelectorAll('[data-state="focus"]')).toHaveLength(1);
      expect(row.querySelectorAll("button:disabled")).toHaveLength(1);
    }
    expect(at("link-muted").querySelector(".ws-text-link-muted")).not.toBeNull();
    expect(at("link-icon").querySelector(".ws-icon")).not.toBeNull();
    expect(at("link-full").querySelector(".ws-text-link-full")).not.toBeNull();
    const forms = at("link-forms");
    expect(within(forms).getByRole("link", { name: "Відкрити кольори" }).tagName).toBe("A");
    expect(within(forms).getByRole("link", { name: "Зовнішній ресурс" }).getAttribute("rel")).toBe(
      "noopener noreferrer",
    );
    fireEvent.click(within(forms).getByRole("button", { name: "Позначити" }));
    expect(within(forms).getByRole("status").textContent).toBe("Натискань: 1");
    expect(at("link-inline").querySelector("a.ws-text-link-inline")).not.toBeNull();
    expect(within(at("link-long")).getByRole("button").textContent).toContain("бюджету_без_пробілів_у_назві");
  });

  it("CMP-76@ui-base FR 1: the Disclosure section shows row, inline and show-all in collapsed, expanded, hover and focus; a live list, an empty one and a long heading", () => {
    const { container } = renderDemo("g-disclosure", "gallery.disclosure.title", <DisclosureDemo />);
    expect(container.querySelector("#g-disclosure")!.textContent).toBe("Розгортання рядка");
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    for (const kind of ["row", "inline", "toggle"]) {
      const row = at(`disclosure-${kind}`);
      expect(row.querySelectorAll("button.ws-disclosure")).toHaveLength(4);
      expect(row.querySelectorAll('[aria-expanded="true"]')).toHaveLength(1);
      expect(row.querySelectorAll('[data-state="hover"]')).toHaveLength(1);
      expect(row.querySelectorAll('[data-state="focus"]')).toHaveLength(1);
    }
    const list = within(at("disclosure-list"));
    const first = list.getByRole("button", { name: "Продукти" });
    fireEvent.click(first);
    expect(first.getAttribute("aria-expanded")).toBe("true");
    expect(list.getByText("Супермаркет, ринок, доставка.")).toBeTruthy();
    expect(list.getByRole("button", { name: "Транспорт" }).getAttribute("aria-expanded")).toBe("false");
    const more = within(at("disclosure-showAll")).getByRole("button", { name: "Показати всі" });
    fireEvent.click(more);
    expect(within(at("disclosure-showAll")).getByRole("button", { name: "Менше" })).toBeTruthy();
    expect((within(at("disclosure-empty")).getByRole("button") as HTMLButtonElement).disabled).toBe(true);
    expect(within(at("disclosure-long")).getByRole("button").textContent).toContain(
      "витрат_без_пробілів_у_назві",
    );
  });

  it("CMP-78@ui-base FR 1: the ChoiceCard section shows two kinds in not chosen, hover, focus, chosen and disabled; a live radiogroup and a live group of actions", () => {
    const { container } = renderDemo("g-choice-card", "gallery.choice.title", <ChoiceDemo />);
    expect(container.querySelector("#g-choice-card")!.textContent).toBe("Картка вибору");
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    for (const kind of ["card", "number"]) {
      const row = at(`choice-${kind}`);
      expect(row.querySelectorAll("button.ws-choice-card")).toHaveLength(5);
      expect(row.querySelectorAll('[data-state="hover"]')).toHaveLength(1);
      expect(row.querySelectorAll('[data-state="focus"]')).toHaveLength(1);
      expect(row.querySelectorAll('[aria-checked="true"]')).toHaveLength(1);
      expect(row.querySelectorAll('[aria-disabled="true"]')).toHaveLength(1);
    }
    const live = within(at("choice-select"));
    const first = live.getByRole("radio", { name: "Накопичити на авто" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(live.getByRole("radio", { name: "Накопичити на ремонт" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(live.getByRole("radio", { name: "Накопичити на відпустку" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(live.getByRole("status").textContent).toBe("Вибрано: b");
    const action = within(at("choice-action"));
    expect(action.queryByRole("radio")).toBeNull();
    fireEvent.click(action.getByRole("button", { name: "Накопичити на авто" }));
    expect(action.getByRole("status").textContent).toBe("Натискань: 1");
    expect(within(at("choice-long")).getByRole("button").textContent).toContain("гір_без_пробілів_у_назві");
  });

  it("CMP-77@ui-base FR 1: the SortHeader section shows inactive, ascending, descending, hover and focus, a long column name and a live table with its polite region", () => {
    const { container } = renderDemo("g-sort-header", "gallery.sortHeader.title", <SortHeaderDemo />);
    expect(container.querySelector("#g-sort-header")!.textContent).toBe("Заголовок сортування");
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    expect(at("sort-header-inactive").getAttribute("aria-sort")).toBe("none");
    expect(at("sort-header-asc").getAttribute("aria-sort")).toBe("ascending");
    expect(at("sort-header-desc").getAttribute("aria-sort")).toBe("descending");
    expect(at("sort-header-hover").querySelector("button")!.getAttribute("data-state")).toBe("hover");
    expect(at("sort-header-focus").querySelector("button")!.getAttribute("data-state")).toBe("focus");
    expect(at("sort-header-long").textContent).toContain("Загальна_сума_витрат_без_пробілів");
    const live = at("sort-header-live");
    fireEvent.click(within(live).getByRole("button", { name: "Сума" }));
    expect(within(live).getByRole("columnheader", { name: "Сума" }).getAttribute("aria-sort")).toBe(
      "ascending",
    );
    expect(container.querySelector('[aria-live="polite"]')!.textContent).toBe(
      "Відсортовано за: Сума, за зростанням",
    );
  });

  it("CMP-01@poc gallery: the Button section shows each variant at rest, with an icon, disabled with its reason and loading; sizes, icon-only, a row and a live case", () => {
    vi.useFakeTimers();
    const { container } = renderDemo("g-button", "gallery.button.title", <ButtonDemo />);
    expect(container.querySelector("#g-button")!.textContent).toBe("Кнопка");
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    for (const [variant, name] of [
      ["primary", "Імпортувати виписку"],
      ["tonal", "Додати рахунок"],
      ["secondary", "Нова транзакція"],
      ["quiet", "Історія імпорту"],
      ["danger", "Видалити рахунок"],
    ] as const) {
      const buttons = within(at(`button-${variant}`)).getAllByRole("button", { name });
      expect(buttons, variant).toHaveLength(4);
      expect(buttons[1]!.querySelector(".ws-icon")).not.toBeNull();
      expect(buttons[2]!.getAttribute("aria-disabled")).toBe("true");
      // CMP-01 AC5: nothing is drawn beside a disabled button.
      expect(buttons[2]!.hasAttribute("aria-describedby")).toBe(false);
      expect(buttons[3]!.getAttribute("aria-busy")).toBe("true");
    }
    // CMP-01@ds AC7: a non-obvious reason is text beside the button.
    const reasoned = within(at("button-disabled-reason")).getByRole("button", {
      name: "Імпортувати виписку",
      description: "Заповніть назву цілі",
    });
    expect(reasoned.getAttribute("aria-disabled")).toBe("true");
    expect(at("button-disabled-reason").textContent).toContain("Заповніть назву цілі");
    // DS-24 FR 2: `ariaLabel` and `data-*`.
    const reject = within(at("button-aria-label")).getByRole("button", { name: "Відхилити платіж Netflix" });
    expect(reject.textContent).toBe("Відхилити");
    expect(reject.getAttribute("data-case")).toBe("button-reject");
    expect(at("button-sizes").querySelectorAll(".ws-button-sm")).toHaveLength(3);
    expect(within(at("button-icon-only")).getByRole("button", { name: "Фільтр" }).textContent).toBe("");
    expect(at("button-row").querySelectorAll(".ws-button-primary")).toHaveLength(1);
    // CMP-01@poc AC 7 (board П-1): the page header row — secondary, tonal, «…» — and the form row, «Скасувати» before the disabled primary.
    const head = at("button-page-header");
    expect(within(head).getByRole("button", { name: "Нова транзакція" }).className).toContain(
      "ws-button-tonal",
    );
    expect(within(head).getByRole("button", { name: "Імпортувати виписку" }).className).not.toMatch(
      /primary|tonal/,
    );
    expect(within(head).getAllByRole("button").at(-1)!.textContent).toBe("");
    const formRow = within(at("button-form-row")).getAllByRole("button");
    expect(formRow.map((b) => b.textContent)).toEqual(["Скасувати", "Зберегти зміни"]);
    expect(formRow[1]!.getAttribute("aria-disabled")).toBe("true");
    expect(at("button-form-row").textContent).not.toMatch(/немає/i);

    const live = at("button-live");
    const save = within(live).getByRole("button", { name: "Зберегти" });
    act(() => save.click());
    act(() => save.click());
    expect(live.querySelector("[data-saves]")!.textContent).toBe("Збережень: 1");
    expect(save.getAttribute("aria-busy")).toBe("true");
    act(() => vi.advanceTimersByTime(2000));
    expect(save.hasAttribute("aria-busy")).toBe(false);
    act(() => save.click());
    expect(live.querySelector("[data-saves]")!.textContent).toBe("Збережень: 2");
    vi.useRealTimers();
  });

  it("CMP-02@poc gallery: the date section shows today with its calendar, an empty required date with its error and a disabled one with its reason", () => {
    const { container } = renderDemo("g-date", "gallery.date.title", <DateFieldDemo />);
    expect(container.querySelector("#g-date")!.textContent).toBe("Поле дати");
    const section = container.querySelector("#g-date")!.closest("section")!;
    const fields = within(section as HTMLElement).getAllByRole("textbox", { name: /^Дата(?! завершення)/ });
    expect(fields).toHaveLength(3);
    expect(norm(section.textContent)).toContain("· сьогодні");
    act(() => fields[0]!.click());
    const calendar = within(section as HTMLElement).getByRole("dialog", { name: "Оберіть дату" });
    expect(within(calendar).getByRole("button", { name: "Учора" })).toBeTruthy();
    expect(fields[1]!.getAttribute("aria-invalid")).toBe("true");
    expect(norm(section.textContent)).toContain("Помилка. Обов’язкове поле");
    expect(fields[2]!.hasAttribute("disabled")).toBe(true);
    expect(norm(section.textContent)).toContain("Дату задано рахунком");
    // Optional without a date, month only and loading.
    expect(
      within(section as HTMLElement)
        .getByRole("textbox", { name: "Дата завершення" })
        .getAttribute("placeholder"),
    ).toBe("Без дати");
    expect(
      within(section as HTMLElement).getByRole("button", { name: /^Місяць разового платежу/ }).textContent,
    ).toContain("Березень 2027");
    expect(section.querySelectorAll(".ws-skeleton").length).toBeGreaterThan(0);
  });

  it("CMP-02@ds AC18, AC16 gallery: the v2 cases — dates with the calendar after the value (a long label, «Від»–«До») and the amount field with the currency zone", () => {
    const { container } = renderDemo("g-date", "gallery.date.title", <DateFieldV2Demo />);
    const dates = container.querySelector<HTMLElement>('[data-case="date-v2"]')!;
    expect(within(dates).getByRole<HTMLInputElement>("textbox", { name: "Дата" }).value).toBe(
      "17 груд. 2026 р.",
    );
    expect(within(dates).getByRole("textbox", { name: /^Дата першого платежу/ })).toBeTruthy();
    expect(within(dates).getByRole("textbox", { name: "Від" })).toBeTruthy();
    expect(dates.querySelectorAll(".ws-date-end")).toHaveLength(4);
    cleanup();
    const amounts = renderDemo("g-field", "gallery.field.title", <AmountCurrencyDemo />).container;
    const zone = within(amounts).getByRole("button", { name: "Валюта: євро" });
    act(() => zone.click());
    expect(within(amounts).getByRole("group", { name: "Останні" })).toBeTruthy();
    expect(within(amounts).getByRole("button", { name: "Валюта: гривня" })).toBeTruthy();
  });

  it("CMP-07@ds AC11, CMP-08@ds AC1, AC2, AC5, AC7 gallery: the v2 cases — the display amounts in uk and en, and the change in both steps, no change and a liability", () => {
    const { container } = render(
      <I18nProvider>
        <HideAmountsProvider>
          <AmountDisplayDemo />
          <DeltaV2Demo />
        </HideAmountsProvider>
      </I18nProvider>,
    );
    const display = container.querySelector<HTMLElement>('[data-case="amount-display"]')!;
    expect(display.querySelectorAll('.ws-amount-fit[data-size="display"] .ws-amount-currency')).toHaveLength(
      2,
    );
    const changes = [...container.querySelectorAll<HTMLElement>('[data-case="delta-v2"] .ws-delta')];
    expect(changes.map((c) => `${c.dataset["tone"]}/${c.dataset["tier"]}`)).toEqual([
      "good/soft",
      "good/strong",
      "bad/soft",
      "bad/strong",
      "none/soft",
      "good/soft",
    ]);
  });

  it("CMP-09@ds AC1, AC2, AC3, AC6 gallery: the v2 goal bars — in progress, reached, behind the plan, paused, empty and a debt; then the rows with the plate: a link, a long name and the skeleton", () => {
    const { container } = renderDemo("g-progress", "gallery.progress.title", <GoalProgressDemo />);
    const states = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-case="goal-progress"] > .gallery-goal-progress:not([data-case]) .ws-goal-progress',
      ),
    ].map((b) => b.dataset["state"]);
    expect(states).toEqual(["active", "reached", "active", "paused", "active", "active"]);
    expect(within(container).getByRole("progressbar", { name: "Погашення кредиту" })).toBeTruthy();
  });

  it("CMP-09@ds AC5, AC7 gallery: the rows show the 36 px plate, the 40-character name in a narrow widget, a link row and the loading skeleton, CMP-09@ds FR2 the selected row and the «Головна» plate (FR 2); the texts are messages, so the English page has no Ukrainian", () => {
    const { container } = renderDemo("g-progress", "gallery.progress.title", <GoalProgressDemo />);
    const rows = container.querySelector<HTMLElement>('[data-case="goal-rows"]')!;
    expect(rows.querySelectorAll(".ws-icon-plate")).toHaveLength(3);
    expect(rows.querySelector("a.ws-goal-line")).not.toBeNull();
    expect(rows.querySelector(".gallery-goal-narrow .ws-goal-name")!.textContent).toHaveLength(40);
    expect(rows.querySelector('a.ws-goal-line[aria-current="true"]')).not.toBeNull();
    expect(rows.querySelector(".ws-goal-home")!.textContent).toBe("★ Головна");
    expect(rows.querySelector('[data-state="loading"]')!.getAttribute("aria-busy")).toBe("true");
    cleanup();
    const en = render(
      <I18nProvider initialLocale="en">
        <HideAmountsProvider>
          <GoalProgressDemo />
        </HideAmountsProvider>
      </I18nProvider>,
    );
    expect(en.container.textContent).not.toMatch(/[А-Яа-яІіЇїЄє]/);
    expect(en.container.querySelector(".gallery-goal-narrow .ws-goal-name")!.textContent).toHaveLength(40);
    expect(en.container.querySelector(".ws-goal-home")!.textContent).toBe("★ Main");
  });

  it("CMP-49@ds AC1, AC2, AC3, AC4 gallery: rings at 0, 53, 62, 100 and 130 %, one not a goal, a link, a long name and the skeleton", () => {
    const { container } = renderDemo("g-ring", "gallery.ring.title", <RingProgressDemo />);
    const values = [...container.querySelectorAll(".ws-ring-value")].map((v) => norm(v.textContent));
    expect(values).toEqual(["0 %", "53 %", "62 %", "Готово", "Готово", "70 %", "62 %", "75 %"]);
    const arcs = [...container.querySelectorAll<SVGCircleElement>(".ws-ring-arc")];
    expect(arcs.map((a) => a.style.getPropertyValue("--ws-ring-arc"))[4]).toBe("var(--ws-brand)");
    expect(within(container).getByRole("link", { name: /Відпустка,\s62\s%/ })).toBeTruthy();
    expect(container.querySelectorAll(".ws-ring-skeleton")).toHaveLength(1);
    cleanup();
    const en = render(
      <I18nProvider initialLocale="en">
        <RingProgressDemo />
      </I18nProvider>,
    );
    expect(en.container.textContent).not.toMatch(/[А-Яа-яІіЇїЄє]/);
  });

  it("CMP-02@poc gallery: the Field section shows empty, required with counter, error, disabled, read-only, search and the amount cases", () => {
    const { container } = renderDemo("g-field", "gallery.field.title", <FieldDemo />);
    expect(container.querySelector("#g-field")!.textContent).toBe("Поле введення");
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="field-${c}"]`)!;
    const state = (c: string) => at(c).querySelector<HTMLElement>(".ws-field")!.dataset.state;

    const note = within(at("empty")).getByRole<HTMLInputElement>("textbox", { name: "Нотатка" });
    expect(note.placeholder).toBe("Наприклад, подарунок на день народження");
    expect(norm(at("empty").querySelector(".ws-field-hint")!.textContent)).toBe("До 200 символів");
    expect(
      within(at("required")).getByRole("textbox", { name: "Назва цілі, обов’язкове поле" }),
    ).toBeTruthy();
    expect(norm(at("required").querySelector(".ws-field-counter")!.textContent)).toBe("20 / 40");
    expect(state("error")).toBe("error");
    expect(norm(at("error").querySelector(".ws-field-error")!.textContent)).toBe(
      "Помилка. Введіть число, наприклад 12,5.",
    );
    expect(state("disabled")).toBe("disabled");
    expect(state("readonly")).toBe("readonly");
    expect(within(at("search")).getByRole("searchbox", { name: "Пошук транзакцій" })).toBeTruthy();

    const amount = within(at("amount")).getByRole<HTMLInputElement>("textbox", { name: "Сума" });
    expect(amount.inputMode).toBe("decimal");
    act(() => {
      amount.focus();
    });
    fireEvent.change(amount, { target: { value: "12,345" } });
    act(() => {
      amount.blur();
    });
    expect(norm(at("amount").querySelector(".ws-field-error")!.textContent)).toBe(
      "Помилка. Використовуйте до 2 знаків після коми для євро.",
    );
    expect(norm(within(at("approx")).getByRole<HTMLInputElement>("textbox").value)).toBe("≈ 0,33");
    expect(at("abbreviated").querySelector(".gallery-field__narrow")).not.toBeNull();
  });

  it("DS-03@poc FR 13 gallery: the Field section shows an account name at 40 of 40 and both amount errors as typed, each with its error text in place of the hint", () => {
    const { container } = renderDemo("g-field", "gallery.field.title", <FieldDemo />);
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="field-${c}"]`)!;
    const name = within(at("full")).getByRole<HTMLInputElement>("textbox", { name: "Назва рахунку" });
    expect(name.value).toBe("Спільний рахунок на ремонт і меблі в дім");
    expect(norm(at("full").querySelector(".ws-field-counter")!.textContent)).toBe("40 / 40");
    for (const [c, typed, error] of [
      ["places", "3 000,005", "Помилка. Використовуйте до 2 знаків після коми для євро."],
      ["letters", "сто євро", "Помилка. Введіть суму числом, наприклад 1 200,50."],
    ] as const) {
      const input = within(at(c)).getByRole<HTMLInputElement>("textbox", { name: "Сума" });
      expect(norm(input.value)).toBe(typed);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(at(c).querySelector<HTMLElement>(".ws-field")!.dataset.state).toBe("error");
      expect(norm(at(c).querySelector(".ws-field-error")!.textContent)).toBe(error);
      expect(at(c).querySelector(".ws-field-hint")).toBeNull();
    }
  });

  it("CMP-27@poc gallery: the ListRow section shows an account, a debt with a real minus, a selected row, an archived record, a long name and the loading skeleton", () => {
    const { container } = renderDemo("g-list-row", "gallery.listRow.title", <ListRowDemo />);
    expect(container.querySelector("#g-list-row")!.textContent).toBe("Рядок списку");
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    expect(norm(within(at("list-row-account")).getByRole("button").getAttribute("aria-label"))).toBe(
      "Поточний ··4417, monobank · EUR · оновлено 12 хв тому, Активне, 11 400,00 євро, зросло на 12,4 % за місяць",
    );
    expect(norm(at("list-row-debt").querySelector(".ws-amount")!.textContent)).toBe("−180 000,00 €");
    const box = within(at("list-row-selected")).getByRole<HTMLInputElement>("checkbox", {
      name: "Вибрати Кредитна ··9021",
    });
    expect(box.checked).toBe(true);
    act(() => box.click());
    expect(box.checked).toBe(false);
    expect(at("list-row-archived").querySelector(".ws-badge")!.getAttribute("data-tone")).toBe("neutral");
    expect(at("list-row-long").querySelector(".ws-row-title")!.textContent).toContain("Накопичувальний");
    expect(at("list-row-loading").querySelector('[aria-busy="true"]')).not.toBeNull();
    act(() => within(at("list-row-debt")).getByRole("button").click());
    expect(at("list-row-opened").textContent).toBe("Відкрито: debt");
  });

  it("CMP-28@poc gallery: the TransactionRow section shows the states, a queue whose «Підтвердити» waits for the server, and the table columns", async () => {
    vi.useFakeTimers();
    const { container } = renderDemo(
      "g-transaction-row",
      "gallery.transactionRow.title",
      <TransactionRowDemo />,
    );
    expect(container.querySelector("#g-transaction-row")!.textContent).toBe("Рядок транзакції");
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    const states = at("tx-states");
    expect(states.querySelectorAll(".ws-tx-row")).toHaveLength(6);
    expect(states.querySelector(".ws-tx-category-none")!.textContent).toBe("Без категорії");
    expect(within(states).getByRole("button", { name: "Об’єднати" })).toBeTruthy();

    const queue = at("tx-queue");
    expect(queue.querySelectorAll(".ws-tx-row-review")).toHaveLength(3);
    const confirm = within(queue).getAllByRole("button", { name: "Підтвердити" })[0]!;
    act(() => confirm.click());
    expect(confirm.getAttribute("aria-busy")).toBe("true");
    expect(queue.querySelectorAll(".ws-tx-row-review")).toHaveLength(3);
    await act(() => vi.advanceTimersByTimeAsync(800));
    expect(queue.querySelectorAll(".ws-tx-row-review")).toHaveLength(2);
    expect(
      [...queue.querySelectorAll('[role="status"]')].some(
        (s) => s.textContent === "Підтверджено. Лишилось 2",
      ),
    ).toBe(true);

    const head = at("tx-table").querySelector(".ws-tx-head")!;
    expect([...head.children].map((c) => c.textContent).filter(Boolean)).toEqual([
      "Отримувач / платник",
      "Категорія",
      "Актив",
      "Рахунок",
      "Дата і час",
      "Тип",
      "Сума",
    ]);
    expect(at("tx-loading").querySelector('[aria-busy="true"]')).not.toBeNull();
    vi.useRealTimers();
  });

  it("DAT-01@poc FR 3 gallery: the «Транзакції» table sorts in its headers and has no «Актив»; CMP-60 gallery: the toolbar with the search and «Параметри»", () => {
    const { container } = renderSection(
      <>
        <TransactionRowDemo />
        <ListToolbarDemo />
      </>,
    );
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    const head = at("tx-table-sortable").querySelector(".ws-tx-head")!;
    expect([...head.children].map((c) => c.textContent?.replace(/,.*$/, ""))).toEqual([
      "Отримувач / платник",
      "Категорія",
      "Рахунок",
      "Дата і час",
      "Тип",
      "Сума",
    ]);
    const merchant = head.querySelector<HTMLButtonElement>(
      '.ws-tx-sort[title="Сортувати за: отримувач / платник"]',
    )!;
    act(() => merchant.click());
    expect(merchant.dataset.sort).toBe("asc");
    const bar = at("toolbar").querySelector('[role="toolbar"]')!;
    expect(bar.getAttribute("aria-label")).toBe("Керування списком");
    expect(bar.querySelector('input[type="search"]')!.getAttribute("placeholder")).toBe(
      "Пошук за отримувачем, платником, описом",
    );
    expect(bar.querySelector('button[aria-label="Параметри"]')).not.toBeNull();
  });

  it("CMP-60@accounts gallery: the full toolbar in every state — table, cards, one view, inactive switch, flag on", () => {
    const { container } = renderSection(<ListToolbarFullDemo />);
    const at = (c: string) => within(container.querySelector<HTMLElement>(`[data-case="${c}"]`)!);
    expect(at("full").getByRole("button", { name: "Колонки" })).toBeTruthy();
    expect(at("cards").getByRole("button", { name: /^Сортувати: / })).toBeTruthy();
    expect(at("cards").queryByRole("button", { name: "Колонки" })).toBeNull();
    expect(at("one").queryByRole("radiogroup")).toBeNull();
    act(() => at("disabled").getByRole("button", { name: "Параметри" }).click());
    expect(at("disabled").getByRole("menuitemradio", { name: "Картки" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(at("flag").getByRole("button", { name: "Параметри" })).toBeTruthy();
    expect(at("full").queryByRole("button", { name: "Параметри" })).not.toBeNull();
  });

  it("CMP-73@poc gallery: the SelectionBar section shows «Вибрано 10 · Сума», «Вибрати всі 42 за фільтром» and the inactive «Дії з вибраними» of the background state", () => {
    const { container } = renderDemo("g-selection-bar", "gallery.selectionBar.title", <SelectionBarDemo />);
    expect(container.querySelector("#g-selection-bar")!.textContent).toBe("Панель вибору");
    const at = container.querySelector<HTMLElement>('[data-case="selection-bar"]')!;
    const [bar, busy] = within(at).getAllByRole("toolbar", { name: "Дії з вибраними записами" });
    expect(norm(bar!.textContent)).toContain("Вибрано 10· Сума +2 935,26 €");
    act(() =>
      within(bar!)
        .getByRole("button", { name: /^Вибрати всі 42\sза фільтром$/ })
        .click(),
    );
    expect(norm(bar!.textContent)).toContain("Вибрано всі 42 за фільтром");
    expect(within(busy!).getByRole("button", { name: "Дії з вибраними" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  it("CMP-32@poc gallery: the FilterBar section shows «Фільтри · 2» with the chips «Рахунки: 2» and «Тип: списання»; the panel opens with «Рахунки» and «Тип», and «×» removes one filter", () => {
    const { container } = renderDemo("g-filter-bar", "gallery.filterBar.title", <FilterBarDemo />);
    expect(container.querySelector("#g-filter-bar")!.textContent).toBe("Панель фільтрів");
    const at = container.querySelector<HTMLElement>('[data-case="filter-bar"]')!;
    const button = within(at).getByRole("button", { name: "Фільтри · 2" });
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect([...at.querySelectorAll(".ws-filter-chip")].map((c) => norm(c.textContent))).toEqual([
      "Рахунки: 2",
      "Тип: списання",
    ]);
    act(() => button.click());
    const panel = within(at).getByRole("dialog", { name: "Фільтри" });
    expect([...panel.querySelectorAll(".ws-filter-row__label")].map((l) => l.textContent)).toEqual([
      "Рахунки",
      "Тип",
    ]);
    expect(
      within(panel)
        .getByRole("button", { name: /^Рахунки:/ })
        .getAttribute("aria-label"),
    ).toBe(norm("Рахунки: Поточний ··4417, Кредитна ··9021"));
    act(() => within(at).getByRole("button", { name: "Прибрати фільтр: Тип — списання" }).click());
    expect(within(at).getByRole("button", { name: "Фільтри · 1" })).toBeTruthy();
  });

  it("CMP-32@poc gallery: the filter panel shows «Скинути все» last in the chip row; the variant «у картці» has the search and «Фільтри · 1» in the panel under the heading and its chip row apart from the toolbar", () => {
    const { container } = renderDemo("g-filter-bar", "gallery.filterBar.title", <FilterBarDemo />);
    const bar = container.querySelector<HTMLElement>('[data-case="filter-bar"]')!;
    expect(bar.querySelector(".ws-filter-chiprow")!.lastElementChild!.textContent).toBe("Скинути все");
    const card = container.querySelector<HTMLElement>('[data-case="card-filter"]')!;
    const toolbar = within(card).getByRole("toolbar", { name: "Керування списком" });
    expect(within(toolbar).getByRole("searchbox", { name: "Пошук категорії" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Фільтри · 1" }).getAttribute("aria-haspopup")).toBe(
      "menu",
    );
    const row = card.querySelector<HTMLElement>(".ws-list-panel__chips .ws-filter-chiprow")!;
    expect(toolbar.contains(row)).toBe(false);
    expect(norm(row.textContent)).toContain("Стан: перевищено");
    act(() => within(row).getByRole("button", { name: "Скинути все" }).click());
    expect(card.querySelector(".ws-filter-chiprow")).toBeNull();
  });

  it("CMP-13@poc gallery: the Pagination section shows the first, last, loading and empty cases and a live list that loads, focuses the first row and announces the range", () => {
    vi.useFakeTimers();
    sessionStorage.clear();
    const { container } = renderDemo("g-pagination", "gallery.pagination.title", <PaginationDemo />);
    expect(container.querySelector("#g-pagination")!.textContent).toBe("Пагінація");
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    expect(norm(at("pagination-first").textContent)).toContain("1–25 з 1 240");
    expect(
      within(at("pagination-first"))
        .getByRole("button", { name: "Попередня сторінка" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(norm(at("pagination-last").textContent)).toContain("1 226–1 240 з 1 240");
    expect(
      within(at("pagination-last"))
        .getByRole("button", { name: "Наступна сторінка" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(norm(at("pagination-loading").textContent)).toContain("26–50 з 1 240");
    expect(at("pagination-empty").querySelector("nav")).toBeNull();

    const live = at("pagination-live");
    act(() => within(live).getByRole("button", { name: "Наступна сторінка" }).click());
    expect(norm(live.textContent)).toContain("1–25 з 1 240"); // the range waits for the data
    expect(live.querySelector('[role="status"]:not(.ws-visually-hidden)')).toBeNull();
    act(() => void vi.advanceTimersByTime(600));
    expect(norm(live.textContent)).toContain("26–50 з 1 240");
    expect(norm(within(live).getByRole("navigation").querySelector('[role="status"]')!.textContent)).toBe(
      "Показано 26–50 з 1 240",
    );
    expect(document.activeElement).toBe(live.querySelector("li"));
    expect(live.querySelector("li")!.textContent).toBe("Запис 26");
    vi.useRealTimers();
  });

  it("switches language to English", () => {
    renderGallery(
      <>
        <GalleryHeader />
        <GalleryControls />
      </>,
    );
    act(() => controls().getByLabelText("English").click());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Design tokens");
    expect(document.documentElement.lang).toBe("en");
    expect(document.title).toBe(`${BRAND_NAME} · Design tokens`);
  });
});

describe("/gallery/tokens: CMP-21@poc Dialog section", () => {
  beforeEach(() => {
    localStorage.clear();
    installMatchMedia({ width: 1280 });
    window.location.hash = "#/gallery/tokens";
  });

  it("CMP-21@poc AC1: every case opens from its button with focus inside, never on a danger action, and closes back", () => {
    const { container: section } = renderDialogSection();
    const openers = [...section.querySelectorAll<HTMLButtonElement>("button[data-case]")];
    expect(openers.map((b) => b.dataset.case)).toEqual([
      "delete",
      "unsaved",
      "options",
      "column",
      "error",
      "long",
      "split",
      "wide",
      "form",
      "short",
      "word",
    ]);
    for (const opener of openers) {
      opener.focus();
      act(() => opener.click());
      const dialog = document.querySelector<HTMLDialogElement>("dialog.ws-dialog")!;
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect((document.activeElement as HTMLElement).dataset.variant).not.toBe("danger");
      act(() => {
        dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(document.querySelector("dialog.ws-dialog")).toBeNull();
      expect(document.activeElement).toBe(opener);
    }
  });

  it("CMP-21@poc AC13: the gallery form «Нова ціль» has three steps, «Далі» on step 1 and the main action inactive until the required fields are filled", () => {
    renderDialogSection();
    act(() => document.querySelector<HTMLButtonElement>('button[data-case="form"]')!.click());
    const scoped = openDialog("dialog", "Нова ціль");
    const dialog = document.querySelector<HTMLElement>("dialog.ws-dialog")!;
    const steps = scoped.getByRole("list", { name: "Кроки форми" });
    expect(steps.querySelectorAll("li")).toHaveLength(3);
    const bar = () => [...dialog.querySelectorAll(".ws-dialog-action")].map((b) => b.textContent);
    expect(bar()).toEqual(["Скасувати", "Далі", "Додати ціль"]);
    const submit = scoped.getByRole("button", { name: "Додати ціль" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    expect(norm(dialog.querySelector(".ws-dialog-note")!.textContent)).toBe(
      "Щоб продовжити, заповніть: Назва, Цільова сума",
    );
    fireEvent.change(scoped.getByLabelText(/^Назва/), { target: { value: "Відпустка" } });
    const amount = scoped.getByLabelText(/^Цільова сума/);
    act(() => amount.focus());
    fireEvent.change(amount, { target: { value: "3000" } });
    expect(submit.getAttribute("aria-disabled")).toBeNull();
    act(() => within(dialog).getByRole("button", { name: "Далі" }).click());
    expect(bar()).toEqual(["Скасувати", "Назад", "Далі", "Додати ціль"]);
  });

  it("CMP-21@poc AC4: the gallery «Закрити акаунт?» keeps its action inactive until «ВИДАЛИТИ» is typed", () => {
    renderDialogSection();
    act(() => document.querySelector<HTMLButtonElement>('button[data-case="word"]')!.click());
    const dialog = openDialog("alertdialog", "Закрити акаунт?");
    const action = dialog.getByRole("button", { name: "Закрити акаунт" });
    expect(action.getAttribute("aria-disabled")).toBe("true");
    fireEvent.change(dialog.getByLabelText("Введіть ВИДАЛИТИ, щоб підтвердити"), {
      target: { value: "ВИДАЛИТИ" },
    });
    expect(action.getAttribute("aria-disabled")).toBeNull();
  });

  it("CMP-21@poc AC6: the synthetic delete runs, then fails with «Помилка» inside the open dialog", () => {
    vi.useFakeTimers();
    try {
      renderDialogSection();
      act(() => document.querySelector<HTMLButtonElement>('button[data-case="error"]')!.click());
      const dialog = () => openDialog("alertdialog", "Видалити рахунок «Monobank»?");
      act(() => dialog().getByRole("button", { name: "Видалити рахунок" }).click());
      expect(dialog().getByRole("button", { name: "Видаляємо…" }).getAttribute("aria-busy")).toBe("true");
      act(() => vi.advanceTimersByTime(1200));
      const alert = dialog().getByRole("alert");
      expect(norm(alert.textContent)).toMatch(/^Помилка Не вдалося видалити рахунок/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("CMP-26@poc gallery: the Table section shows the wide table that sorts, the 768 and 480 px containers, flat, and the loading, empty and error states", () => {
    const { container } = renderSection(<TableDemo />);
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    const wide = at("table-wide");
    expect(norm(wide.querySelector("[data-testid='table-summary']")!.textContent)).toBe(
      "128 записів · 1 284 560,00 €",
    );
    const head = within(wide).getByRole("columnheader", { name: /Вартість/ });
    expect(head.getAttribute("aria-sort")).toBe("descending");
    act(() =>
      within(wide)
        .getByRole("button", { name: /Дата і час/ })
        .click(),
    );
    expect(
      within(wide)
        .getByRole("columnheader", { name: /Дата і час/ })
        .getAttribute("aria-sort"),
    ).toBe("descending");
    expect(within(wide).getByRole("checkbox", { name: "Вибрати Кредитна ··9021" })).toHaveProperty(
      "checked",
      true,
    );
    expect(at("table-768").querySelector("table")).not.toBeNull();
    expect(at("table-480").querySelector(".ws-dtable-wrap")).not.toBeNull();
    expect(at("table-flat").querySelector(".ws-dtable-wrap--flat")).not.toBeNull();
    expect(at("table-loading").querySelector("[aria-busy='true']")).not.toBeNull();
    expect(at("table-empty").textContent).toContain("Записів немає");
    const error = within(at("table-error")).getByRole("alert");
    expect(error.textContent).toContain("Код: WS-4F2A");
  });

  it("CMP-47@poc gallery: the Charts section shows the board's bars with lines, negative values, 8 series, long names, loading, empty and error, and a click on a column reports its period", () => {
    const { container } = renderSection(<ChartsDemo />);
    const at = (id: string) => container.querySelector<HTMLElement>(`[data-case="${id}"]`)!;
    const trend = at("bar-trend");
    expect(trend.querySelectorAll(".ws-chart-bar")).toHaveLength(13);
    expect(trend.querySelectorAll(".ws-chart-legend-item")).toHaveLength(4);
    expect(trend.querySelectorAll("pattern")).toHaveLength(1);
    expect(at("bar-negative").querySelector(".ws-chart-zero")).not.toBeNull();
    expect(at("bar-other").querySelectorAll(".ws-chart-legend-item")).toHaveLength(5);
    expect(at("bar-long").textContent).toContain("…");
    expect(at("bar-loading").querySelector(".ws-skeleton")).not.toBeNull();
    expect(at("bar-empty").textContent).toContain("Ще немає історії");
    const retry = within(at("bar-error")).getByRole("button", { name: "Спробувати ще раз" });
    fireEvent.click(retry);
    expect(at("bar-error").textContent).toContain("спроб: 1");
    fireEvent.click(within(trend).getAllByRole("button", { name: /березень 2026/ })[0]!);
    expect(container.querySelector("[data-testid='clicked']")!.textContent).toContain("березень 2026");
  });

  it("DS-01@poc AC23, AC24 gallery: the goal bars (55 %, reached, paused) and the category columns in chip colours with a grey last «Інші · 4»", () => {
    const goals = renderSection(<ProgressDemo />).container.querySelector<HTMLElement>(
      '[data-case="goal-bars"]',
    )!;
    const fills = [...goals.querySelectorAll<HTMLElement>(".goal-bar-fill")].map(
      (f) => f.style.backgroundColor,
    );
    expect(fills.slice(0, 3)).toEqual(["var(--ws-goal-55)", "var(--ws-goal-100)", "var(--ws-goal-paused)"]);
    expect(within(goals).getByText("На паузі")).toBeTruthy();
    cleanup();
    const cat = renderSection(<ChartsDemo />).container.querySelector<HTMLElement>(
      '[data-case="bar-categories"]',
    )!;
    const paints = [...cat.querySelectorAll(".ws-chart-bar path")].map((p) => p.getAttribute("fill"));
    expect(paints.at(-1)).toBe("var(--ws-chart-other)");
    expect(new Set(paints).size).toBe(4);
    expect(cat.textContent).toContain("Інші · 4");
  });

  it("DS-16@poc, DS-07@poc gallery: the Charts section shows a stacked column with no node for its empty segment, an abbreviated value label that takes the focus, and a long series name cut off in a 1–3 line legend", () => {
    const { container } = renderSection(<ChartsDemo />);
    const at = (id: string) => container.querySelector<HTMLElement>(`[data-case="${id}"]`)!;
    const zero = at("bar-zero");
    expect(zero.querySelectorAll(".ws-chart-bar")).toHaveLength(5);
    expect(zero.querySelector('[data-segment="goals-1"]')).toBeNull();
    expect(at("bar-long").querySelector(".ws-chart-value--short")!.getAttribute("tabindex")).toBe("0");
    const long = at("line-long");
    expect(long.querySelectorAll(".ws-chart-legend-item .ws-truncate")).toHaveLength(2);
    expect(long.textContent).toContain("ПодорожіДужеДовгаНазваБезПробілів");
  });

  it("DS-17@poc gallery: the Charts section shows a forecast with a long series name — solid actual, dashed forecast, «Сьогодні» and «Прогноз» in the legend — and the budget pace forecast dotted in brand beside the dashed plan curve", () => {
    const { container } = renderSection(<ChartsDemo />);
    const at = (id: string) => container.querySelector<HTMLElement>(`[data-case="${id}"]`)!;
    const forecast = at("line-forecast");
    expect(forecast.textContent).toContain("ПодорожіДужеДовгаНазваБезПробілів");
    expect(forecast.querySelectorAll('path[data-part="actual"]')).toHaveLength(2);
    for (const path of forecast.querySelectorAll('path[data-part="forecast"]'))
      expect(path.getAttribute("stroke-dasharray")).toBe("7 5");
    expect(within(forecast).getByRole("img", { name: /^Сьогодні, 30\sчервня\s2026$/ })).toBeTruthy();
    expect(forecast.querySelector(".ws-chart-legend-item--forecast")!.textContent).toBe("Прогноз");
    const pace = at("line-forecast-pace");
    const dotted = pace.querySelector('[data-series="spent"] path[data-part="forecast"]')!;
    expect(dotted.getAttribute("stroke-dasharray")).toBe("1 5");
    expect(dotted.getAttribute("stroke")).toBe("var(--ws-brand)");
    expect(pace.querySelector('[data-series="plan"] path')!.getAttribute("stroke-dasharray")).toBe("4 4");
    expect(within(pace).getByRole("img", { name: /^Сьогодні, 18\sлистопада\s2026$/ })).toBeTruthy();
    const goalChart = at("goal-projection");
    expect(
      goalChart
        .querySelector('[data-series="forecast"] path[data-part="forecast"]')!
        .getAttribute("stroke-dasharray"),
    ).toBe("1 5");
    expect(goalChart.querySelector(".ws-chart-today")).not.toBeNull();
  });

  it("CHT-02@accounts gallery: the «Витрати проти бюджету» section shows the full variant, the crossing, overspend, no forecast, little data, one point, all zeros, a week, long texts, loading, empty and error", () => {
    const { container } = renderSection(<BudgetChartDemo />);
    const at = (id: string) => container.querySelector<HTMLElement>(`[data-case="${id}"]`)!;
    const full = at("budget-full");
    expect(full.querySelector("[data-chart-head]")!.textContent).toContain("Витрати проти бюджету");
    expect(full.querySelectorAll("[data-legend-item]")).toHaveLength(3);
    expect(full.querySelector("[data-budget]")!.textContent).toContain("Бюджет");
    expect(full.querySelector("[data-today]")).not.toBeNull();
    expect(at("budget-faster").querySelector("[data-crossing]")).not.toBeNull();
    expect(at("budget-over").querySelector("[data-crossing]")).toBeNull();
    expect(at("budget-no-forecast").textContent).toContain("немає даних");
    expect(at("budget-few").textContent).toContain("Прогноз з'явиться після перших витрат");
    expect(at("budget-single").querySelector("svg[data-chart-plot]")).not.toBeNull();
    expect(at("budget-zero").querySelector("svg[data-chart-plot]")!.getAttribute("data-y-max")).toBe("1");
    expect(at("budget-week").querySelectorAll('[data-axis="x"] text')).toHaveLength(7);
    expect(at("budget-long").textContent).toContain("Найдовшеоднословне");
    expect(at("budget-loading").querySelector(".ws-skeleton")).not.toBeNull();
    expect(at("budget-empty").querySelector("svg[data-chart-plot]")).toBeNull();
    fireEvent.click(within(at("budget-error")).getByRole("button", { name: "Спробувати ще раз" }));
    expect(at("budget-error").textContent).toContain("спроб: 1");
  });

  it("CMP-42@poc gallery: the Charts section shows 3 line styles with event marks, 6 series with a legend of radio buttons, the area, the goal's target line, one point, and the states", () => {
    const { container } = renderSection(<ChartsDemo />);
    const at = (id: string) => container.querySelector<HTMLElement>(`[data-case="${id}"]`)!;
    expect(at("line-three").querySelectorAll(".ws-chart-legend-item")).toHaveLength(3);
    expect(
      within(at("line-three")).getAllByRole("img", { name: /Взято кредит|Дострокове погашення/ }),
    ).toHaveLength(2);
    expect(within(at("line-six")).getAllByRole("radio")).toHaveLength(6);
    expect(at("line-area").querySelector("path[fill-opacity]")).not.toBeNull();
    expect(at("line-target").querySelector(".ws-chart-target")!.textContent).toContain("Ціль");
    expect(at("line-one").querySelector("path[stroke-linecap]")).toBeNull();
    expect(at("line-flat").textContent).toContain("Значення не змінювалися");
    expect(at("line-loading").querySelector(".ws-skeleton")).not.toBeNull();
    expect(at("line-empty").textContent).toContain("Ще немає історії");
    expect(within(at("line-error")).getByRole("alert")).toBeTruthy();
  });

  it("CMP-72@poc gallery: the period picker section shows a live picker, «‹» inactive with its reason, «›» inactive and the segmented switch", () => {
    const { container } = renderDemo("g-period-picker", "gallery.periodPicker.title", <PeriodPickerDemo />);
    const at = (c: string) => container.querySelector<HTMLElement>(`[data-case="${c}"]`)!;
    const first = within(at("first")).getByRole("button", {
      name: /^Попередній період\. Даних раніше немає$/,
    });
    expect(first.getAttribute("aria-disabled")).toBe("true");
    expect(
      within(at("latest")).getByRole("button", { name: "Наступний період" }).getAttribute("aria-disabled"),
    ).toBe("true");
    act(() => within(at("live")).getByRole("button", { name: "Попередній період" }).click());
    expect(within(at("live")).getByRole("button", { name: "вер. 2026" })).toBeTruthy();
    expect(within(at("segmented")).getByRole("radio", { name: "З порівнянням" })).toBeTruthy();
  });

  it("CMP-72@poc AC1 gallery: a quarter or a year chosen in the picker names the field", () => {
    const { container } = renderDemo("g-period-picker", "gallery.periodPicker.title", <PeriodPickerDemo />);
    const live = within(container.querySelector<HTMLElement>('[data-case="live"]')!);
    const field = () => container.querySelector<HTMLElement>('[data-case="live"] .ws-period-button')!;
    for (const [type, name] of [
      ["Квартал", "IV квартал 2026"],
      ["Рік", "2026"],
    ] as const) {
      fireEvent.click(field());
      fireEvent.click(live.getByRole("radio", { name: type }));
      fireEvent.click(live.getByRole("option", { name }));
      expect(norm(field().textContent)).toBe(name);
    }
  });
});

describe("/gallery/tokens: CMP-10@poc and CMP-64@poc header and chip section", () => {
  beforeEach(() => {
    localStorage.clear();
    installMatchMedia({ width: 1280 });
    window.location.hash = "#/gallery/tokens";
  });

  it("CMP-64@poc AC3 gallery: the map-type chip is on with aria-pressed=true and flips with a press; the header shows icon-only controls with their names", () => {
    const { container } = renderDemo("g-header-chip", "gallery.header.title.section", <HeaderChipDemo />);
    const chips = within(container.querySelector<HTMLElement>('[data-case="toggle-chips"]')!);
    const on = chips.getByRole("button", { name: "Банкомати" });
    const off = chips.getByRole("button", { name: "Відділення" });
    expect(on.getAttribute("aria-pressed")).toBe("true");
    expect(off.getAttribute("aria-pressed")).toBe("false");
    act(() => off.click());
    expect(off.getAttribute("aria-pressed")).toBe("true");
    const header = within(container.querySelector<HTMLElement>('[data-case="page-header"]')!);
    for (const name of ["Експорт", "Налаштування сторінки"]) {
      expect(header.getByRole("button", { name }).textContent).toBe("");
    }
  });
});
