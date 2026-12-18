import { useState } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@willowsum/i18n";
import { Table, type SortDirection } from "@willowsum/ui";

/** CMP-77@ui-base AC5: the keys, not only the click. Enter and Space sort, the focus stays on the heading's button. */
afterEach(cleanup);

function Host() {
  const [sort, setSort] = useState<{ key: string; direction: SortDirection } | undefined>();
  return (
    <I18nProvider initialLocale="uk">
      <Table
        caption="Витрати"
        columns={[
          { key: "name", label: "Назва", sortable: true },
          { key: "amount", label: "Сума", sortable: true },
        ]}
        rows={[{ id: "a", cells: { name: "Кава", amount: "1" } }]}
        sort={sort}
        onSort={(key) =>
          setSort((s) => ({ key, direction: s?.key === key && s.direction === "asc" ? "desc" : "asc" }))
        }
      />
    </I18nProvider>
  );
}

describe("CMP-77@ui-base keyboard", () => {
  it("CMP-77@ui-base AC5: Tab reaches the heading button, Enter sorts ascending, Space flips it, the focus stays and the region speaks", async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.tab();
    const button = within(screen.getByRole("columnheader", { name: "Назва" })).getByRole("button");
    expect(document.activeElement).toBe(button);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("columnheader", { name: "Назва" }).getAttribute("aria-sort")).toBe("ascending");
    expect(document.activeElement).toBe(button);
    await user.keyboard(" ");
    expect(screen.getByRole("columnheader", { name: "Назва" }).getAttribute("aria-sort")).toBe("descending");
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole("status").textContent).toBe("Відсортовано за: Назва, за спаданням");
  });

  it("CMP-77@ui-base AC3: Tab then Enter on the next heading moves the sort: the first becomes none", async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.tab();
    await user.keyboard("{Enter}");
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("columnheader", { name: "Назва" }).getAttribute("aria-sort")).toBe("none");
    expect(screen.getByRole("columnheader", { name: "Сума" }).getAttribute("aria-sort")).toBe("ascending");
  });
});
