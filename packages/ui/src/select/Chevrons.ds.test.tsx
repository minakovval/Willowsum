import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FilterRow } from "../filter/FilterBar.tsx";
import { ListButton } from "./ListButton.tsx";
import { SearchSelect } from "./SearchSelect.tsx";
import { Select } from "./Select.tsx";

/**
 * CMP-03@ds FR 1, AC 11: one chevron across the interface — the list (Select, SearchSelect), the list button
 * «Категорія: Усі ˅» and the «▾» of a filter row draw the same 16 px glyph in `ink-muted`, the open list the same
 * glyph up. The date field is not among them: in design v2 it has no chevron (CMP-02@ds FR 7, `DateField.ds.*`).
 */

afterEach(cleanup);
const wrap = (ui: ReactNode) => <I18nProvider>{ui}</I18nProvider>;
const noop = () => undefined;
const OPTIONS = [
  { value: "", label: "Усі" },
  { value: "food", label: "Продукти" },
];

/** The chevron of a control: its 16 px muted icon, drawn as markup to compare one glyph with another. */
function chevron(el: Element): { size: string | null; muted: boolean; glyph: string } {
  const icons = [...el.querySelectorAll(".ws-icon")];
  const icon = icons.at(-1)!;
  return {
    size: icon.getAttribute("data-size"),
    muted: icon.classList.contains("ws-icon-muted"),
    glyph: icon.innerHTML,
  };
}

describe("CMP-03@ds FR 1, AC 11: the chevron is one glyph", () => {
  it("CMP-03@ds AC11, FR 1: the list «Категорія» and the list button «Категорія: Усі ˅» draw the same 16 px ink-muted chevron; the open list draws the same glyph up", () => {
    const { container } = render(
      wrap(
        <>
          <Select label="Категорія" options={OPTIONS} value="" onChange={noop} />
          <ListButton label="Категорія" options={OPTIONS} value="" onChange={noop} />
          <FilterRow label="Рахунки" summary="Усі" unset>
            <span />
          </FilterRow>
        </>,
      ),
    );
    const list = chevron(container.querySelector(".ws-select-chevron")!);
    const button = screen.getByRole("button", { name: /Категорія/ });
    const row = screen.getByRole("button", { name: /Рахунки/ });
    expect(list).toEqual({ size: "16", muted: true, glyph: list.glyph });
    expect(chevron(button)).toEqual(list);
    expect(chevron(row)).toEqual(list);

    fireEvent.click(button);
    const up = chevron(button);
    expect(up.size).toBe("16");
    expect(up.muted).toBe(true);
    expect(up.glyph).not.toBe(list.glyph);
    fireEvent.click(row);
    expect(chevron(row)).toEqual(up);
  });

  it("CMP-03@ds FR 1: the open «з пошуком» list shows the same glyph up as the list button", () => {
    const groups = [{ id: "all", title: "", options: OPTIONS.slice(1) }];
    const { container } = render(
      wrap(
        <>
          <SearchSelect label="Рахунок" groups={groups} value="food" onChange={noop} />
          <ListButton label="Категорія" options={OPTIONS} value="" onChange={noop} />
        </>,
      ),
    );
    const closed = chevron(container.querySelector(".ws-select-chevron")!);
    expect(chevron(screen.getByRole("button", { name: /Категорія/ }))).toEqual(closed);
    fireEvent.click(screen.getByRole("button", { name: /Рахунок/ }));
    fireEvent.click(screen.getByRole("button", { name: /Категорія/ }));
    expect(chevron(container.querySelector(".ws-select-chevron")!)).toEqual(
      chevron(screen.getByRole("button", { name: /Категорія/ })),
    );
  });

  it("CMP-03@ds FR 1: the chevron of a list stands 12 px from the right edge", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
      "utf8",
    );
    const block = /\n\.ws-select-chevron \{([^}]*)\}/.exec(css)![1]!;
    expect(block).toContain("inset-inline-end: var(--ws-space-3);");
  });
});
