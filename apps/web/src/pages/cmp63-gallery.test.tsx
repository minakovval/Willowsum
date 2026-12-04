import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { ColumnPickerDemo } from "./GalleryTokensPage.tsx";

/** CMP-63@PoC v2: the gallery entry shows the real picker. Synthetic data. */
describe("CMP-63@PoC v2: gallery", () => {
  it("CMP-63@PoC v2 gallery: the entry /gallery/tokens#g-column-picker hides a column of its table with the real picker", () => {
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
