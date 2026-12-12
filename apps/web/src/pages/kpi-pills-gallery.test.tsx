import { fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider } from "@willowsum/ui";
import { KpiTileDemo, PillTabsDemo } from "./KpiPillsDemo.tsx";

const wrap = (ui: React.ReactNode) => (
  <I18nProvider>
    <HideAmountsProvider>{ui}</HideAmountsProvider>
  </I18nProvider>
);

describe("CMP-70@main-flows, CMP-65@main-flows: gallery", () => {
  it("CMP-70@main-flows gallery: the entry /gallery/tokens#g-kpi-tile shows four tiles, opens one detail at a time and every state", () => {
    render(wrap(<KpiTileDemo />));
    const row = screen.getByRole("list", { name: "Показники (плитки-перемикачі)" });
    expect(row.querySelectorAll(".ws-kpi").length).toBe(4);
    const buttons = screen.getAllByRole("button", { expanded: false });
    expect(buttons.length).toBe(3);
    fireEvent.click(buttons[0]!);
    expect(screen.getByText(/Деталь показника «Чиста вартість»/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { expanded: false })[0]!);
    expect(screen.queryByText(/Деталь показника «Чиста вартість»/)).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Помилка");
    expect(screen.getByText("Додайте рахунок")).toBeTruthy();
    expect(screen.getByText("Оновлено 12 днів тому")).toBeTruthy();
  });

  it("CMP-65@main-flows gallery: the entry /gallery/tokens#g-pill-tabs filters with the real pills", () => {
    render(wrap(<PillTabsDemo />));
    expect(screen.getByRole("tab", { name: "Мистецтво, 0" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Нерухомість, 3" }));
    expect(screen.getAllByRole("tabpanel")[0]!.textContent).toBe("Показано: Нерухомість");
  });

  it("CMP-65@main-flows gallery: the loading state shows the selected pill and a skeleton", () => {
    render(wrap(<PillTabsDemo />));
    expect(screen.getByText("Завантаження списку")).toBeTruthy();
    const tabs = screen.getAllByRole("tab", { name: "Транспорт, 5", selected: true });
    expect(tabs.length).toBe(1);
    const panels = screen.getAllByRole("tabpanel");
    expect(panels[1]!.querySelector(".ws-skeleton")).not.toBeNull();
  });
});
