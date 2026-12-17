import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider } from "@willowsum/ui";
import { ColumnPickerDemo } from "./GalleryTokensPage.tsx";
import { TemplatesDemo } from "./TemplatesDemo.tsx";

/** CMP-63@accounts: the gallery entry shows the real picker. Synthetic data. */
describe("CMP-63@accounts: gallery", () => {
  it("CMP-63@accounts gallery: the entry /gallery/tokens#g-column-picker hides a column of its table with the real picker", () => {
    render(
      <I18nProvider>
        <ColumnPickerDemo />
      </I18nProvider>,
    );
    const grid = screen.getByRole("table", { name: "Таблиця з вибором колонок" });
    expect(within(grid).getByText("Категорія")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Колонки" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Категорія" }));
    expect(within(grid).queryByText("Категорія")).toBeNull();
  });
});

describe("DS-24@ui-base: gallery templates", () => {
  it("DS-24@ui-base FR 1: the entry /gallery/tokens#g-templates shows header, pairs, card header and empty states in every state", () => {
    render(
      <I18nProvider>
        <HideAmountsProvider>
          <TemplatesDemo />
        </HideAmountsProvider>
      </I18nProvider>,
    );
    expect(screen.getAllByRole("button", { name: "Ще дії" }).length).toBeGreaterThanOrEqual(3);
    expect(screen.getByRole("tablist", { name: "Підсторінки бюджету" })).toBeTruthy();
    expect(screen.getAllByRole("group", { name: "Параметри простору" }).length).toBe(1);
    expect(screen.getByText("Не вказано")).toBeTruthy();
    expect(screen.getByText("Змінити може лише власник простору")).toBeTruthy();
    expect(screen.getAllByRole("heading", { name: "Додайте першу ціль" }).length).toBe(2);
    expect(screen.getAllByRole("button", { name: "Нова ціль" }).length).toBe(1);
  });
});
