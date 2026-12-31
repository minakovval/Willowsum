import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { Table } from "./Table.tsx";

/**
 * CMP-26@PoC «Адаптивність»: the columns are measured, and a table that does not fit becomes cards. jsdom has no
 * layout, so the geometry is set here: the container's width, the width of a cell and what its content needs.
 */
const sizes = { container: 700, cell: 80, amount: 80, text: 80, lines: 1, word: 60, padding: 0 };
const widthOf = (el: Element) => (el.classList.contains("ws-dtable-wrap") ? sizes.container : sizes.cell);

beforeEach(() => {
  // What the stylesheet gives a truncated text; jsdom loads none.
  document.head.insertAdjacentHTML(
    "beforeend",
    "<style>.ws-truncate { overflow: hidden; overflow-x: hidden }</style>",
  );
  Object.assign(sizes, { container: 700, cell: 80, amount: 80, text: 80, lines: 1, word: 60, padding: 0 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return widthOf(this);
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.matches("td.ws-dtable-end")) return sizes.amount;
      return this.matches(".ws-truncate") ? sizes.text : widthOf(this);
    },
  });
  Range.prototype.getClientRects = () =>
    Array.from({ length: sizes.lines }, (_, i) => ({
      top: i * 20,
      width: sizes.word / sizes.lines,
    })) as unknown as DOMRectList;
});
afterEach(() => {
  cleanup();
  document.head.innerHTML = "";
  Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
  delete (Range.prototype as Partial<Range>).getClientRects;
});

const table = (flat = false, fit = true) =>
  render(
    <I18nProvider initialLocale="uk">
      <Table
        caption="Пари"
        flat={flat}
        cards={fit}
        sides={[
          { id: "bank", label: "З банку" },
          { id: "mine", label: "Ваша таблиця" },
        ]}
        columns={[
          { key: "bankSum", label: "Сума", side: "bank", type: "amount" },
          { key: "mineSum", label: "Сума", side: "mine", type: "amount" },
        ]}
        rows={[{ id: "1", cells: { bankSum: "1", mineSum: "2" } }]}
      />
    </I18nProvider>,
  ).container;
const cards = (c: HTMLElement) => c.querySelector(".ws-dtable-frame")?.getAttribute("data-cards") === "true";

describe("CMP-26@poc AC10: cards when the columns do not fit", () => {
  it("CMP-26@poc AC10: a table whose columns fit stays a table", () => {
    expect(cards(table())).toBe(false);
  });

  it("BUD-06@poc FR 11: a table with `cards={false}` scrolls in its box and never turns into cards", () => {
    sizes.amount = 120;
    expect(cards(table(false, false))).toBe(false);
  });

  it("CMP-26@poc AC10: a cut amount turns the rows into cards, and each value is named with its side", () => {
    sizes.amount = 120;
    const c = table();
    expect(cards(c)).toBe(true);
    expect(
      [...c.querySelectorAll("td[data-label]")].map((td) =>
        [td.getAttribute("data-side"), td.getAttribute("data-label")].join(" · "),
      ),
    ).toEqual(["З банку · Сума", "Ваша таблиця · Сума"]);
  });

  it.each([
    ["a badge shortened by a few letters", 90],
    ["a long description cut to its first words", 600],
  ])("CMP-26@poc AC10: %s keeps the rows", (_name, width) => {
    sizes.text = width;
    const c = render(
      <I18nProvider initialLocale="uk">
        <Table
          caption="Пари"
          columns={[{ key: "text", label: "Опис" }]}
          rows={[{ id: "1", cells: { text: "Опис" } }]}
        />
      </I18nProvider>,
    ).container;
    expect(cards(c)).toBe(false);
  });

  it("CMP-26@poc AC10: an amount that sizes itself is not a cut one", () => {
    sizes.amount = 120;
    const c = render(
      <I18nProvider initialLocale="uk">
        <Table
          caption="Пари"
          columns={[{ key: "sum", label: "Сума", type: "amount" }]}
          rows={[{ id: "1", cells: { sum: <span className="ws-amount-fit">1</span> } }]}
        />
      </I18nProvider>,
    ).container;
    expect(cards(c)).toBe(false);
  });

  it("CMP-26@poc AC10: an amount that only enters its cell's padding is not a cut one", () => {
    sizes.padding = 14;
    document.head.insertAdjacentHTML("beforeend", `<style>td { padding-right: ${sizes.padding}px }</style>`);
    sizes.amount = 90;
    expect(cards(table())).toBe(false);
    cleanup();
    sizes.amount = 100;
    expect(cards(table())).toBe(true);
  });

  it("CMP-26@poc AC10: a word broken in the middle turns the rows into cards", () => {
    sizes.lines = 2;
    expect(cards(table())).toBe(true);
  });

  it("CMP-26@poc AC10: a word longer than the whole container does not", () => {
    Object.assign(sizes, { lines: 2, word: 900 });
    expect(cards(table())).toBe(false);
  });

  it("CMP-26@poc AC10: the flat table stays rows", () => {
    sizes.amount = 120;
    expect(cards(table(true))).toBe(false);
  });
});
