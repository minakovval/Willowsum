import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { AmountField } from "../field/Field.tsx";
import { ListButton } from "./ListButton.tsx";
import { SearchSelect } from "./SearchSelect.tsx";

/**
 * CMP-03@PoC in a dialog: the open list is a fixed layer placed from the rectangle of the field. jsdom has no layout,
 * so the rectangles and the panel's natural height are given by the test; the real layout is checked in Chromium
 * (`apps/web/e2e/cmp03-list-in-dialog.spec.ts`). Synthetic data only.
 */
const GROUPS = [{ id: "g", title: "Дім", options: [{ value: "rent", label: "Оренда" }] }];
const NATURAL = 320;
let field = { left: 100, top: 200, width: 400, height: 40 };

const rect = (r: typeof field) =>
  ({
    ...r,
    x: r.left,
    y: r.top,
    right: r.left + r.width,
    bottom: r.top + r.height,
    toJSON: () => r,
  }) as DOMRect;

beforeEach(() => {
  field = { left: 100, top: 200, width: 400, height: 40 };
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(720);
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(1280);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => rect(field));
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(NATURAL);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return parseFloat(this.style.width) || 240;
  });
});
afterEach(() => vi.restoreAllMocks());

function Select() {
  const [value, setValue] = useState("");
  return <SearchSelect label="Категорія" groups={GROUPS} value={value} onChange={setValue} />;
}

function openList() {
  act(() => screen.getByRole("button", { name: /^Категорія/ }).click());
  return document.querySelector<HTMLElement>(".ws-dropdown-panel")!;
}
const inDialog = () => {
  render(
    <dialog open>
      <Select />
    </dialog>,
  );
  return openList();
};
/** A computed place of the layer (from the rectangles above), not a design size. */
const px = (n: number) => `${n}px`;
const room = (panel: HTMLElement) => panel.style.getPropertyValue("--ws-panel-room");

describe("CMP-03@poc: the open list inside a box that cuts it", () => {
  it("is the same layer in a box marked `data-panel-layer` (a scrolled table, a dialog of the app's own)", () => {
    render(
      <div data-panel-layer="">
        <Select />
      </div>,
    );
    const panel = openList();
    expect(panel.hasAttribute("data-layer")).toBe(true);
    expect(panel.style.top).toBe(px(240));
  });
});

describe("CMP-03@poc: the open list inside a dialog", () => {
  it("is a layer under the field, exactly as wide as the field", () => {
    const panel = inDialog();
    expect(panel.hasAttribute("data-layer")).toBe(true);
    expect([panel.style.left, panel.style.top, panel.style.bottom, panel.style.width]).toEqual([
      px(100),
      px(240),
      "auto",
      px(400),
    ]);
    expect(room(panel)).toBe(px(480));
  });

  it("goes above the field when there is not enough room below and more above", () => {
    field.top = 500;
    const panel = inDialog();
    expect([panel.style.top, panel.style.bottom]).toEqual(["auto", px(220)]);
    expect(room(panel)).toBe(px(500));
  });

  it("stays below with a limited height when the room above is smaller still", () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(400);
    field.top = 150;
    const panel = inDialog();
    expect(panel.style.top).toBe(px(190));
    expect(room(panel)).toBe(px(210));
  });

  it("is placed again on a scroll of the dialog body and on a resize of the window, not on a scroll of the list", () => {
    const panel = inDialog();
    field.top = 180;
    fireEvent.scroll(screen.getByRole("listbox"));
    expect(panel.style.top).toBe(px(240));
    fireEvent.scroll(document.querySelector("dialog")!);
    expect(panel.style.top).toBe(px(220));
    field.top = 500;
    fireEvent(window, new Event("resize"));
    expect([panel.style.top, panel.style.bottom]).toEqual(["auto", px(220)]);
  });

  it("takes the focus into the search field without scrolling", () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    inDialog();
    expect(document.activeElement).toBe(screen.getByRole("combobox"));
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  });

  it("on a page the panel is left as the stylesheet draws it", () => {
    render(<Select />);
    const panel = openList();
    expect(panel.hasAttribute("data-layer")).toBe(false);
    expect(panel.getAttribute("style")).toBeNull();
  });

  it("the list button's list is at least as wide as the button", () => {
    render(
      <dialog open>
        <ListButton
          label="Категорія"
          value="a"
          onChange={() => {}}
          options={[{ value: "a", label: "Усі" }]}
        />
      </dialog>,
    );
    act(() => screen.getByRole("button").click());
    const panel = screen.getByRole("listbox");
    expect([panel.style.left, panel.style.top, panel.style.minWidth, panel.style.width]).toEqual([
      px(100),
      px(240),
      px(400),
      "",
    ]);
  });

  it("the currency list keeps its own width and ends where the field ends", () => {
    render(
      <dialog open>
        <AmountField
          label="Сума"
          currency="UAH"
          value={null}
          onChange={() => {}}
          currencyChoice={{ recent: ["UAH"], onChange: () => {}, onAll: () => {} }}
        />
      </dialog>,
    );
    act(() => screen.getByRole("button", { name: /^Валюта/ }).click());
    const panel = screen.getByRole("listbox");
    expect(panel.hasAttribute("data-layer")).toBe(true);
    expect([panel.style.left, panel.style.top, panel.style.width]).toEqual([px(260), px(240), ""]);
  });
});
