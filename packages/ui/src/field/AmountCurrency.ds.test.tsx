import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AmountField } from "./Field.tsx";

/** CMP-02@ds FR 3, AC 16: the amount field whose currency can be changed in the field (the zone «€ ˅»). */

afterEach(cleanup);

function Changeable({
  onAll = () => undefined,
  locale = "uk" as const,
}: {
  onAll?: () => void;
  locale?: "uk" | "en";
}) {
  const [currency, setCurrency] = useState("EUR");
  const [value, setValue] = useState<string | null>("120.50");
  return (
    <I18nProvider initialLocale={locale}>
      <AmountField
        label="Сума"
        currency={currency}
        value={value}
        onChange={(v) => setValue(v)}
        currencyChoice={{ recent: ["EUR", "USD", "UAH"], onChange: setCurrency, onAll }}
      />
    </I18nProvider>
  );
}

const amount = () => screen.getByRole("textbox", { name: /Сума|Amount/ }) as HTMLInputElement;

describe("CMP-02@ds FR 3, AC 16: the currency zone", () => {
  it("CMP-02@ds AC16, FR 3: the zone «€» with a chevron opens «Останні» with a check by euro and «Усі валюти…»; choosing «₴ · UAH · гривня» keeps «120,50» and shows «₴»", () => {
    const { container } = render(<Changeable />);
    const zone = screen.getByRole("button", { name: "Валюта: євро" });
    expect(zone.getAttribute("aria-haspopup")).toBe("listbox");
    expect(zone.getAttribute("aria-expanded")).toBe("false");
    expect(zone.textContent).toContain("€");
    expect(zone.querySelector(".ws-icon")).not.toBeNull();
    // On the side of the symbol: after the number in Ukrainian; the number has no symbol of its own.
    expect(amount().compareDocumentPosition(zone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector(".ws-field-suffix")).toBeNull();
    expect(amount().value).toBe("120,50");

    fireEvent.click(zone);
    expect(zone.getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByRole("listbox", { name: "Валюта" });
    const recent = within(list).getByRole("group", { name: "Останні" });
    const rows = within(recent).getAllByRole("option");
    expect(rows.map((r) => r.textContent)).toEqual([
      "€ · EUR · євро",
      "$ · USD · долар США",
      "₴ · UAH · гривня",
    ]);
    expect(rows[0]!.getAttribute("aria-selected")).toBe("true");
    expect(rows[0]!.querySelector(".ws-select-option__check")).not.toBeNull();
    const options = within(list).getAllByRole("option");
    expect(options.at(-1)!.textContent).toBe("Усі валюти…");
    expect(options.at(-1)!.closest(".ws-currency-all")).not.toBeNull();

    fireEvent.click(rows[2]!);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(amount().value).toBe("120,50");
    const next = screen.getByRole("button", { name: "Валюта: гривня" });
    expect(next.textContent).toContain("₴");
    expect(document.activeElement).toBe(next);
  });

  it("CMP-02@ds FR 3: the keyboard — ↓ opens the list on the current currency, ↓ and Enter choose, Esc closes and gives the focus back; «Усі валюти…» hands over to the form", () => {
    const onAll = vi.fn();
    render(<Changeable onAll={onAll} />);
    const zone = screen.getByRole("button", { name: "Валюта: євро" });
    fireEvent.keyDown(zone, { key: "ArrowDown" });
    const list = screen.getByRole("listbox");
    expect(list.getAttribute("aria-activedescendant")).toBe(within(list).getAllByRole("option")[0]!.id);
    fireEvent.keyDown(list, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(zone);
    fireEvent.keyDown(zone, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Enter" });
    expect(screen.getByRole("button", { name: "Валюта: долар США" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Валюта: долар США" }));
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "End" });
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Enter" });
    expect(onAll).toHaveBeenCalledTimes(1);
  });

  it("CMP-02@ds FR 3: in English the zone stands before the number, where English puts the symbol", () => {
    render(<Changeable locale="en" />);
    const zone = screen.getByRole("button", { name: "Currency: euro" });
    expect(zone.compareDocumentPosition(amount()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(zone.closest(".ws-field-box")!.getAttribute("data-zone")).toBe("start");
  });

  it("CMP-02@ds FR 3: a fixed currency keeps the symbol alone, no zone (AC 15 unchanged)", () => {
    render(
      <I18nProvider>
        <AmountField label="Сума" currency="EUR" value="1" onChange={() => undefined} />
      </I18nProvider>,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
