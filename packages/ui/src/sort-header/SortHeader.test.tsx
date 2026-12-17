import { useState, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import {
  SortHeader,
  SortLiveRegion,
  nextDirection,
  useSortAnnouncement,
  type SortDirection,
} from "./SortHeader.tsx";
import { Table } from "../table/Table.tsx";

/** CMP-77@ui-base SortHeader: markup, aria-sort, the one active column, the table's live region. Keys: apps/web. */
afterEach(cleanup);

type Key = "name" | "amount";
const LABEL: Record<Key, string> = { name: "Назва", amount: "Сума" };

/** A table of the page's kind: two sortable columns, one plain, a live region owned by the table (not the header). */
function Sample({ spy }: { spy?: (key: Key, d: SortDirection) => void }) {
  const [sort, setSort] = useState<{ key: Key; direction: SortDirection } | undefined>();
  const { message, announce } = useSortAnnouncement();
  const press = (key: Key, d: SortDirection) => {
    spy?.(key, d);
    setSort({ key, direction: d });
    announce(LABEL[key], d);
  };
  return (
    <I18nProvider initialLocale="uk">
      <SortLiveRegion message={message} />
      <table>
        <thead>
          <tr>
            {(["name", "amount"] as const).map((k) => (
              <SortHeader
                key={k}
                label={LABEL[k]}
                direction={sort?.key === k ? sort.direction : undefined}
                onSort={(d) => press(k, d)}
              />
            ))}
            <th scope="col">Примітка</th>
          </tr>
        </thead>
      </table>
    </I18nProvider>
  );
}
const head = (name: string) => screen.getByRole("columnheader", { name });
const press = (name: string) => fireEvent.click(within(head(name)).getByRole("button"));
const wrap = (ui: ReactNode) => <I18nProvider initialLocale="uk">{ui}</I18nProvider>;

describe("CMP-77@ui-base SortHeader", () => {
  it("CMP-77@ui-base AC1: pressing an inactive «Назва» asks for ascending; its <th> gets aria-sort=ascending and the chevron-up", () => {
    const spy = vi.fn();
    render(<Sample spy={spy} />);
    expect(head("Назва").getAttribute("aria-sort")).toBe("none");
    expect(head("Назва").querySelector('[data-icon="chevrons-up-down"]')).not.toBeNull();
    press("Назва");
    expect(spy).toHaveBeenCalledExactlyOnceWith("name", "asc");
    expect(head("Назва").getAttribute("aria-sort")).toBe("ascending");
    expect(head("Назва").querySelector('[data-icon="chevron-up"]')).not.toBeNull();
  });

  it("CMP-77@ui-base AC2: the second press flips to descending with chevron-down, the third goes back to ascending", () => {
    render(<Sample />);
    press("Назва");
    press("Назва");
    expect(head("Назва").getAttribute("aria-sort")).toBe("descending");
    expect(head("Назва").querySelector('[data-icon="chevron-down"]')).not.toBeNull();
    press("Назва");
    expect(head("Назва").getAttribute("aria-sort")).toBe("ascending");
    expect(nextDirection(undefined)).toBe("asc");
    expect(nextDirection("asc")).toBe("desc");
    expect(nextDirection("desc")).toBe("asc");
  });

  it("CMP-77@ui-base AC3 and FR 5: pressing «Сума» makes «Назва» none and «Сума» ascending; only one column is not none", () => {
    render(<Sample />);
    press("Назва");
    press("Сума");
    expect(head("Назва").getAttribute("aria-sort")).toBe("none");
    expect(head("Сума").getAttribute("aria-sort")).toBe("ascending");
    const active = screen
      .getAllByRole("columnheader")
      .filter((h) => !["none", null].includes(h.getAttribute("aria-sort")));
    expect(active).toHaveLength(1);
  });

  it("CMP-77@ui-base AC4 and FR 2: a column that does not sort has no aria-sort and no button", () => {
    render(<Sample />);
    expect(head("Примітка").hasAttribute("aria-sort")).toBe(false);
    expect(within(head("Примітка")).queryByRole("button")).toBeNull();
  });

  it("CMP-77@ui-base FR 2: the <th scope=col> carries aria-sort, the button does not; the button is type=button named by the column text; the indicator is aria-hidden", () => {
    render(<Sample />);
    const th = head("Назва");
    expect(th.tagName).toBe("TH");
    expect(th.getAttribute("scope")).toBe("col");
    const button = within(th).getByRole("button", { name: "Назва" });
    expect(button.getAttribute("type")).toBe("button");
    expect(button.hasAttribute("aria-sort")).toBe(false);
    expect(button.querySelector("[aria-hidden='true'] svg")).not.toBeNull();
  });

  it("CMP-77@ui-base AC5: after a press the focus stays on the button of the heading", () => {
    render(<Sample />);
    const button = within(head("Назва")).getByRole("button");
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(within(head("Назва")).getByRole("button"));
  });

  it("CMP-77@ui-base AC6: the polite live region is outside the headers, empty first, then names the column and the direction", () => {
    const { container } = render(<Sample />);
    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");
    expect(container.querySelector("th [aria-live]")).toBeNull();
    press("Назва");
    expect(region.textContent).toBe("Відсортовано за: Назва, за зростанням");
    press("Назва");
    expect(region.textContent).toBe("Відсортовано за: Назва, за спаданням");
  });

  it("CMP-77@ui-base EC1: a single sortable column shows the inactive indicator first and flips the same way", () => {
    const Single = () => {
      const [d, setD] = useState<SortDirection | undefined>();
      return (
        <table>
          <thead>
            <tr>
              <SortHeader label="Назва" direction={d} onSort={setD} />
            </tr>
          </thead>
        </table>
      );
    };
    render(wrap(<Single />));
    expect(head("Назва").querySelector('[data-icon="chevrons-up-down"]')).not.toBeNull();
    press("Назва");
    press("Назва");
    expect(head("Назва").getAttribute("aria-sort")).toBe("descending");
  });
});

describe("CMP-77@ui-base Table owns the live region", () => {
  const columns = [
    { key: "name", label: "Назва", sortable: true },
    { key: "amount", label: "Сума", sortable: true },
  ];
  const rows = [{ id: "a", cells: { name: "Кава", amount: "1" } }];
  function Host({ announceSort }: { announceSort?: boolean }) {
    const [sort, setSort] = useState<{ key: string; direction: SortDirection } | undefined>();
    return wrap(
      <Table
        caption="Витрати"
        columns={columns}
        rows={rows}
        sort={sort}
        {...(announceSort === undefined ? {} : { announceSort })}
        onSort={(key) =>
          setSort((s) => ({ key, direction: s?.key === key && s.direction === "asc" ? "desc" : "asc" }))
        }
      />,
    );
  }

  it("CMP-77@ui-base AC6: the Table has one polite region, empty at first; a heading press fills it with what the page really did", () => {
    const { container } = render(<Host />);
    expect(container.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
    expect(container.querySelector("table [aria-live]")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
    fireEvent.click(within(head("Сума")).getByRole("button"));
    expect(screen.getByRole("status").textContent).toBe("Відсортовано за: Сума, за зростанням");
    fireEvent.click(within(head("Сума")).getByRole("button"));
    expect(screen.getByRole("status").textContent).toBe("Відсортовано за: Сума, за спаданням");
  });

  it("CMP-77@ui-base AC6: a page that has its own region turns the table's off", () => {
    render(<Host announceSort={false} />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
