// Component tests of CMP-02@ds FR 11–15: what a field says about typed and pasted text. Synthetic data only.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { Select } from "../select/Select.tsx";
import { DateField } from "./DateField.tsx";
import { AmountField, Field } from "./Field.tsx";

afterEach(cleanup);

const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00a0\u202f]/g, " ");
const wrap = (node: ReactNode) => <I18nProvider initialLocale="uk">{node}</I18nProvider>;
const fieldOf = (input: HTMLElement) => input.closest<HTMLElement>(".ws-field")!;
const errorOf = (input: HTMLElement) =>
  norm(fieldOf(input).querySelector(".ws-field-error")?.textContent) || null;

function Amount({ spy, error }: { spy?: (v: string | null) => void; error?: string }) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <AmountField
      label="Сума"
      currency="EUR"
      value={value}
      error={value === null ? error : undefined}
      onChange={(v) => {
        setValue(v);
        spy?.(v);
      }}
    />
  );
}

function setup(error?: string) {
  const spy = vi.fn();
  render(wrap(<Amount spy={spy} {...(error ? { error } : {})} />));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Сума" });
  fireEvent.focus(input);
  return { input, spy };
}

/** The browser's paste: the event first, and the text goes into the input unless the field took it itself. */
function paste(input: HTMLInputElement, text: string) {
  if (fireEvent.paste(input, { clipboardData: { getData: () => text } }))
    fireEvent.change(input, { target: { value: text.replace(/[\r\n]+/g, "") } });
}

describe("CMP-02@ds: amounts typed and pasted", () => {
  it("CMP-02@ds AC19: «12,50 €» pasted into a euro field is taken as 12,50 with no error", () => {
    const { input, spy } = setup("Обов'язкове поле");
    paste(input, "12,50 €");
    fireEvent.blur(input);
    expect(spy).toHaveBeenLastCalledWith("12.50");
    expect(norm(input.value)).toBe("12,50");
    expect(errorOf(input)).toBeNull();
  });

  it("CMP-02@ds AC20: unreadable text stays and is said as that; «Обов'язкове поле» is only for an empty field", () => {
    const { input } = setup("Обов'язкове поле");
    expect(errorOf(input)).toBe("Помилка. Обов'язкове поле");
    fireEvent.change(input, { target: { value: "дванадцять" } });
    fireEvent.blur(input);
    expect(input.value).toBe("дванадцять");
    expect(errorOf(input)).toBe("Помилка. Введіть суму числом, наприклад 1 200,50.");
  });

  it("CMP-02@ds AC21: from a longer pasted text only the amount is taken, and the field says what it took", () => {
    const { input, spy } = setup();
    paste(input, "Сума 1 250,00 грн, договір № 48".replace("грн", "€"));
    expect(spy).toHaveBeenLastCalledWith("1250.00");
    expect(norm(input.value)).toBe("1 250,00");
    expect(norm(screen.getByText(/Взято зі вставленого/).textContent)).toBe("Взято зі вставленого: 1 250,00");
    expect(input.getAttribute("aria-describedby")).toContain("note");
    fireEvent.change(input, { target: { value: "1 251,00" } });
    expect(screen.queryByText(/Взято зі вставленого/)).toBeNull();
  });

  it("CMP-02@ds AC22: pasted «100 USD» changes nothing and is said to be another currency", () => {
    const { input, spy } = setup();
    paste(input, "100 USD");
    fireEvent.blur(input);
    expect(input.value).toBe("100 USD");
    expect(spy).toHaveBeenLastCalledWith(null);
    expect(errorOf(input)).toBe("Помилка. Це сума в іншій валюті. Введіть суму в EUR, наприклад 1 200,50.");
  });

  it("CMP-02@ds AC22: «12,50 €» stops being an amount when the currency becomes another one", () => {
    const spy = vi.fn();
    const at = (currency: string) =>
      wrap(<AmountField label="Сума" currency={currency} value={null} onChange={spy} />);
    const { rerender } = render(at("EUR"));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Сума" });
    fireEvent.focus(input);
    paste(input, "12,50 €");
    expect(spy.mock.lastCall?.[0]).toBe("12.50");
    rerender(at("UAH"));
    expect(spy).toHaveBeenLastCalledWith(null, "currency");
  });

  it("CMP-02@ds AC22: a refused paste reports no value at once, before the field is left", () => {
    const spy = vi.fn();
    render(wrap(<AmountField label="Сума" currency="EUR" value="5.00" onChange={spy} />));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Сума" });
    fireEvent.focus(input);
    paste(input, "100 USD");
    expect(spy).toHaveBeenLastCalledWith(null, "currency");
  });

  it("CMP-02@ds AC23: two amounts in a pasted text — nothing is guessed, the text stays", () => {
    const { input, spy } = setup();
    paste(input, "Разом 10,00 €, знижка 2,00 €");
    fireEvent.blur(input);
    expect(input.value).toBe("Разом 10,00 €, знижка 2,00 €");
    expect(spy).toHaveBeenLastCalledWith(null);
    expect(errorOf(input)).toContain("Введіть суму числом");
  });

  it("CMP-02@ds EC1, FR 11: pasted «1.250 €» is never taken as 1,25 — the text stays with the digits error", () => {
    const { input, spy } = setup();
    paste(input, "1.250 €");
    fireEvent.blur(input);
    expect(input.value).toBe("1.250 €");
    expect(spy).not.toHaveBeenCalledWith("1.25");
    expect(errorOf(input)).toContain("знаків після коми");
  });

  it("CMP-02@ds AC23, FR 12: two pasted columns stay apart — leaving the field never reads them as 2250", () => {
    for (const text of ["2\t250,00 €", "48\n250,00 €"]) {
      const { input, spy } = setup();
      paste(input, text);
      fireEvent.blur(input);
      expect(input.value).toContain(" / 250,00 €");
      expect(spy.mock.calls.every(([value]) => value === null)).toBe(true);
      expect(errorOf(input)).toContain("Введіть суму числом");
      cleanup();
    }
  });

  it("CMP-02@ds AC24: an error has one warning icon beside its word and text", () => {
    const { input } = setup();
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.blur(input);
    const error = fieldOf(input).querySelector(".ws-field-error")!;
    expect(error.querySelectorAll("svg")).toHaveLength(1);
    expect(error.textContent).toMatch(/^Помилка\. /);
    cleanup();
    render(
      wrap(<Select label="Рахунок" value="" options={[]} onChange={() => {}} error="Оберіть рахунок." />),
    );
    const list = screen.getByRole("alert");
    expect(list.querySelectorAll("svg")).toHaveLength(1);
    expect(list.textContent).toBe("Помилка. Оберіть рахунок.");
  });

  it("CMP-02@ds AC26: a text over the limit is kept whole and the field says it is too long", () => {
    function Search() {
      const [v, setV] = useState("");
      return <Field label="Пошук" value={v} onChange={setV} maxLength={10} />;
    }
    render(wrap(<Search />));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Пошук" });
    expect(input.getAttribute("maxlength")).toBeNull();
    fireEvent.change(input, { target: { value: "абвгдежзик" } });
    expect(errorOf(input)).toBeNull();
    fireEvent.change(input, { target: { value: "абвгдежзиклм" } });
    expect(input.value).toBe("абвгдежзиклм");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(errorOf(input)).toBe("Помилка. Поле «Пошук» задовге: 12 з 10 символів. Скоротіть його.");
  });
});

function Dated({ spy, max, from = "2026-11-02" }: { spy: (v: string) => void; max?: string; from?: string }) {
  const [value, setValue] = useState(from);
  return (
    <DateField
      label="Дата"
      value={value}
      today="2026-11-02"
      max={max}
      onChange={(v) => {
        setValue(v);
        spy(v);
      }}
    />
  );
}

function setupDate(max?: string, from?: string) {
  const spy = vi.fn();
  render(wrap(<Dated spy={spy} {...(max ? { max } : {})} {...(from === undefined ? {} : { from })} />));
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Дата" });
  fireEvent.focus(input);
  const box = () => input.closest<HTMLElement>(".ws-select")!;
  const describedBy = () =>
    norm(
      (input.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" "),
    );
  return { input, spy, box, describedBy };
}

describe("CMP-02@ds: dates pasted", () => {
  it("CMP-02@ds AC27: the date of a longer text is taken and the field says what it took", () => {
    const { input, spy, describedBy } = setupDate();
    paste(input, "Оплата до 10 грудня 2026, дякуємо");
    fireEvent.blur(input);
    expect(spy).toHaveBeenLastCalledWith("2026-12-10");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(describedBy()).toContain("Взято зі вставленого: 10.12.2026");
    expect(input.getAttribute("aria-invalid")).toBeNull();
  });

  it("CMP-02@ds AC29: two dates: the value stays and the error gives an example", () => {
    const { input, spy, describedBy } = setupDate();
    paste(input, "з 01.12.2026 по 31.12.2026");
    fireEvent.blur(input);
    expect(spy).not.toHaveBeenCalled();
    expect(norm(input.value)).toContain("2 лист");
    expect(describedBy()).toBe(
      "Помилка. Не вдалося взяти одну дату зі вставленого. Введіть дату у форматі 02.11.2026.",
    );
  });

  it("CMP-02@ds AC29: two dates in different notations: the value stays", () => {
    const { input, spy } = setupDate();
    paste(input, "Рахунок від 10.12.2026, сплатити до 20-12-2026");
    expect(spy).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  it("CMP-02@ds AC27: an empty field takes the date too", () => {
    const { input, spy } = setupDate("2027-12-31", "");
    paste(input, "Оплата до 10 грудня 2026, дякуємо");
    expect(spy).toHaveBeenLastCalledWith("2026-12-10");
  });

  it("CMP-02@ds AC30: «31.02.2026» is refused", () => {
    const { input, spy, describedBy } = setupDate();
    paste(input, "31.02.2026");
    expect(spy).not.toHaveBeenCalled();
    expect(describedBy()).toBe(
      "Помилка. Дати 31.02.2026 немає. Лишили попередню дату. Введіть дату у форматі 02.11.2026.",
    );
  });

  it("CMP-02@ds AC30: a date after the field's last one is not taken", () => {
    const { input, spy, describedBy } = setupDate("2026-11-02");
    paste(input, "10.12.2026");
    expect(spy).not.toHaveBeenCalled();
    expect(describedBy()).toBe(
      "Помилка. 10.12.2026 ще не настала. Лишили попередню дату. Введіть сьогоднішню або ранішу.",
    );
  });
});
