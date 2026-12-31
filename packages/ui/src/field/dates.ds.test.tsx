// Component tests of CMP-02@ds, UX guide 19.1 and 19.4: a typed date and why one is refused. Synthetic data only.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { DateField } from "./DateField.tsx";

afterEach(cleanup);

const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00a0\u202f]/g, " ");

function setup(max?: string, initial = "2026-11-01") {
  const spy = vi.fn();
  function Harness() {
    const [value, setValue] = useState(initial);
    return (
      <DateField
        label="Дата"
        today="2026-11-02"
        max={max}
        value={value}
        onChange={(v) => {
          setValue(v);
          spy(v);
        }}
      />
    );
  }
  render(
    <I18nProvider initialLocale="uk">
      <Harness />
    </I18nProvider>,
  );
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: /^Дата/ });
  return { input, spy };
}

/** The keyboard: the first key replaces the chosen date, the next ones are appended. */
function typeChars(input: HTMLInputElement, text: string) {
  fireEvent.keyDown(input, { key: text[0]! });
  for (const ch of text.slice(1)) fireEvent.change(input, { target: { value: input.value + ch } });
}

const leave = (input: HTMLInputElement) => act(() => void fireEvent.blur(input, { relatedTarget: null }));
const errorOf = () => norm(screen.queryByRole("alert")?.textContent) || null;

describe("CMP-02@ds: a date typed by hand", () => {
  it("CMP-02@ds AC36: «4.3.2026», «4/3/2026», «4-3-2026» and «4 3 2026» are 4 March 2026", () => {
    for (const text of ["4.3.2026", "4/3/2026", "4-3-2026", "4 3 2026"]) {
      const { input, spy } = setup();
      typeChars(input, text);
      leave(input);
      expect(spy.mock.calls, text).toEqual([["2026-03-04"]]);
      expect(errorOf()).toBeNull();
      cleanup();
    }
  });

  it("CMP-02@ds AC37: an empty field shows the sample format before anything is typed", () => {
    const { input } = setup(undefined, "");
    const describedBy = (input.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(describedBy).toContain("Формат: ДД.ММ.РРРР");
  });

  it("CMP-02@ds AC38: the refusal names the date, says the earlier one is kept and drops «· сьогодні»", () => {
    const { input, spy } = setup("2026-11-02", "2026-11-02");
    expect(screen.queryByText("· сьогодні")).not.toBeNull();
    typeChars(input, "10.12.2026");
    leave(input);
    expect(spy).not.toHaveBeenCalled();
    expect(errorOf()).toBe(
      "Помилка. 10.12.2026 ще не настала. Лишили попередню дату. Введіть сьогоднішню або ранішу.",
    );
    expect(screen.queryByText("· сьогодні")).toBeNull();
  });

  it("CMP-02@ds AC39: with no date before, the refusal does not speak of an earlier one", () => {
    const { input, spy } = setup("2026-11-02", "");
    typeChars(input, "10.12.2026");
    leave(input);
    expect(spy).not.toHaveBeenCalled();
    expect(errorOf()).toBe("Помилка. 10.12.2026 ще не настала. Введіть сьогоднішню або ранішу.");
  });

  it("CMP-02@ds AC40: a date after a last date other than today names both dates", () => {
    const kept = setup("2026-11-03");
    typeChars(kept.input, "10.12.2026");
    leave(kept.input);
    expect(errorOf()).toBe(
      "Помилка. 10.12.2026 пізніша за дозволену. Лишили попередню дату. Введіть 03.11.2026 або ранішу.",
    );
    cleanup();
    const empty = setup("2026-11-03", "");
    typeChars(empty.input, "10.12.2026");
    leave(empty.input);
    expect(errorOf()).toBe("Помилка. 10.12.2026 пізніша за дозволену. Введіть 03.11.2026 або ранішу.");
  });

  it("CMP-02@ds AC13: «31.2.2026» is said to be a day that does not exist", () => {
    const kept = setup();
    typeChars(kept.input, "31.2.2026");
    leave(kept.input);
    expect(errorOf()).toBe(
      "Помилка. Дати 31.02.2026 немає. Лишили попередню дату. Введіть дату у форматі 02.11.2026.",
    );
    cleanup();
    const empty = setup(undefined, "");
    typeChars(empty.input, "31.02.2026");
    leave(empty.input);
    expect(errorOf()).toBe("Помилка. Дати 31.02.2026 немає. Введіть дату у форматі 02.11.2026.");
  });

  it("CMP-02@ds AC41: a year before 1900 is refused as too old, typed or pasted", () => {
    const keptText =
      "Помилка. 01.02.1899 занадто давня. Лишили попередню дату. Введіть 01.01.1900 або пізнішу.";
    const typed = setup();
    typeChars(typed.input, "01.02.1899");
    leave(typed.input);
    expect(errorOf()).toBe(keptText);
    cleanup();
    const pasted = setup();
    fireEvent.paste(pasted.input, { clipboardData: { getData: () => "1.2.1899" } });
    expect(errorOf()).toBe(keptText);
    expect(pasted.spy).not.toHaveBeenCalled();
    cleanup();
    const empty = setup(undefined, "");
    typeChars(empty.input, "01.02.1899");
    leave(empty.input);
    expect(errorOf()).toBe("Помилка. 01.02.1899 занадто давня. Введіть 01.01.1900 або пізнішу.");
  });

  it("CMP-02@ds AC38: the English texts name the date too", () => {
    render(
      <I18nProvider initialLocale="en">
        <DateField label="Date" today="2026-11-02" max="2026-11-02" value="2026-11-01" onChange={() => {}} />
      </I18nProvider>,
    );
    const input = screen.getByRole<HTMLInputElement>("textbox");
    typeChars(input, "10.12.2026");
    leave(input);
    expect(errorOf()).toBe(
      "Error. 10.12.2026 has not come yet. The previous date is kept. Enter today’s date or an earlier one.",
    );
  });
});
