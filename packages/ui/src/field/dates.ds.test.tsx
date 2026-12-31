// Component tests of CMP-02@ds, UX guide 19.1 and 19.4: a typed date and why one is refused. Synthetic data only.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { Dialog } from "../dialog/Dialog.tsx";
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

  it("CMP-02@ds AC38: a date not yet come stays as typed, the message writes it as dates read", () => {
    const { input, spy } = setup("2026-11-02", "2026-11-02");
    expect(screen.queryByText("· сьогодні")).not.toBeNull();
    typeChars(input, "10.12.2026");
    leave(input);
    expect(spy).not.toHaveBeenCalled();
    expect(input.value).toBe("10.12.2026");
    expect(errorOf()).toBe("Помилка. 10 груд. 2026 р. ще не настала. Введіть сьогоднішню або ранішу.");
    expect(screen.queryByText("· сьогодні")).toBeNull();
    // Coming back to the field keeps both; correcting the text takes the message away.
    fireEvent.focus(input);
    expect(errorOf()).not.toBe("");
    fireEvent.change(input, { target: { value: "01.11.2026" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(spy).toHaveBeenLastCalledWith("2026-11-01");
  });

  it("CMP-02@ds AC39: Escape or a day of the calendar brings a date back", () => {
    const { input, spy } = setup("2026-11-02");
    typeChars(input, "10.12.2026");
    leave(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toMatch(/^1\s+лист/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    typeChars(input, "10.12.2026");
    leave(input);
    fireEvent.click(input);
    fireEvent.click(document.querySelector('[data-day="2026-11-02"]')!);
    expect(input.value).toMatch(/^2\s+лист/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("CMP-02@ds AC40: a date after a last date other than today names both dates", () => {
    const { input } = setup("2026-11-03");
    typeChars(input, "10.12.2026");
    leave(input);
    expect(errorOf()).toBe(
      "Помилка. 10 груд. 2026 р. пізніша за дозволену. Введіть 3 лист. 2026 р. або ранішу.",
    );
  });

  it("CMP-02@ds AC13: «31.2.2026» is said to be a day that does not exist", () => {
    const { input } = setup();
    typeChars(input, "31.2.2026");
    leave(input);
    expect(input.value).toBe("31.2.2026");
    expect(errorOf()).toBe("Помилка. Дати 31 лют. 2026 р. немає. Введіть дату у форматі 02.11.2026.");
  });

  it("CMP-02@ds AC41: a year before 1900 is refused as too old, typed or pasted", () => {
    const text = "Помилка. 1 лют. 1899 р. занадто давня. Введіть 1 січ. 1900 р. або пізнішу.";
    const typed = setup();
    typeChars(typed.input, "01.02.1899");
    leave(typed.input);
    expect(errorOf()).toBe(text);
    cleanup();
    const pasted = setup();
    fireEvent.paste(pasted.input, { clipboardData: { getData: () => "1.2.1899" } });
    expect(pasted.input.value).toBe("01.02.1899");
    expect(errorOf()).toBe(text);
    expect(pasted.spy).not.toHaveBeenCalled();
  });

  it("CMP-02@ds AC38: the English texts write the date the English way", () => {
    render(
      <I18nProvider initialLocale="en">
        <DateField label="Date" today="2026-11-02" max="2026-11-02" value="2026-11-01" onChange={() => {}} />
      </I18nProvider>,
    );
    const input = screen.getByRole<HTMLInputElement>("textbox");
    typeChars(input, "10.12.2026");
    leave(input);
    expect(errorOf()).toBe("Error. 10 Dec 2026 has not come yet. Enter today’s date or an earlier one.");
  });

  it("CMP-02@ds AC42: the dialog's main action waits while the field holds a refused date", () => {
    const save = vi.fn();
    render(
      <I18nProvider initialLocale="uk">
        <Dialog
          open
          onClose={() => {}}
          title="Запис"
          actions={[{ label: "Зберегти", variant: "primary", onClick: save }]}
        >
          <DateField
            label="Дата"
            today="2026-11-02"
            max="2026-11-02"
            value="2026-11-01"
            onChange={() => {}}
          />
        </Dialog>
      </I18nProvider>,
    );
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: /^Дата/ });
    const button = screen.getByRole("button", { name: "Зберегти" });
    typeChars(input, "10.12.2026");
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(button);
    expect(save).not.toHaveBeenCalled();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.body.textContent).toContain("Щоб продовжити, виправте дату.");
    typeChars(input, "01.11.2026");
    fireEvent.click(button);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
