import { fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { Table } from "./Table.tsx";
import { ViewSwitch, useStoredView, type ViewOption } from "../viewswitch/ViewSwitch.tsx";

const LIST_VIEWS: ViewOption[] = [
  { id: "cards", label: "Картки", icon: "card" },
  { id: "table", label: "Таблиця", icon: "table" },
];

/** A list with the view switch: cards by default, the table when chosen; the choice is stored per list. */
function AssetList({ id }: { id: string }) {
  const [view, setView] = useStoredView(id, LIST_VIEWS, "cards");
  return (
    <section aria-label={id}>
      <ViewSwitch variant="group" views={LIST_VIEWS} value={view} onChange={setView} />
      {view === "table" ? (
        <Table
          caption={`Таблиця ${id}`}
          columns={[{ key: "name", label: "Назва" }]}
          rows={[{ id: "1", cells: { name: "Квартира" } }]}
        />
      ) : (
        <ul aria-label={`Картки ${id}`}>
          <li>Квартира</li>
        </ul>
      )}
    </section>
  );
}

const page = () => (
  <I18nProvider initialLocale="uk">
    <AssetList id="assets" />
    <AssetList id="liabilities" />
  </I18nProvider>
);

describe("Table: the remembered view (CMP-26@accounts)", () => {
  beforeEach(() => window.localStorage.clear());

  it("CMP-26@accounts AC8: the list of assets, where «Таблиця» was chosen, is shown as a table after a reload — for that list only", () => {
    const first = render(page());
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(within(screen.getByLabelText("assets")).getByRole("radio", { name: "Таблиця" }));
    expect(screen.getByRole("table", { name: "Таблиця assets" })).toBeTruthy();
    // The choice is kept in this browser under the list's own key (CMP-58 rule: per list, no user part in this release).
    expect(window.localStorage.getItem("ws.view.assets")).toBe("table");
    first.unmount(); // the page is reloaded
    render(page());
    expect(screen.getByRole("table", { name: "Таблиця assets" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Картки assets" })).toBeNull();
    expect(
      within(screen.getByLabelText("assets"))
        .getByRole("radio", { checked: true })
        .getAttribute("aria-label"),
    ).toBe("Таблиця");
    // The other list keeps its default.
    expect(screen.getByRole("list", { name: "Картки liabilities" })).toBeTruthy();
    expect(screen.getAllByRole("table")).toHaveLength(1);
  });

  it("CMP-26@accounts AC8: a choice stored for a view that no longer exists gives way to the default", () => {
    window.localStorage.setItem("ws.view.assets", "kanban");
    render(page());
    expect(screen.getByRole("list", { name: "Картки assets" })).toBeTruthy();
  });
});
