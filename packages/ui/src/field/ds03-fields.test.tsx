import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider, translate } from "@willowsum/i18n";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AmountField, Field, type AmountFieldProps } from "./Field.tsx";
import { nameLength } from "./graphemes.ts";

/**
 * DS-03@poc б) and DS-05@poc FR 12: the name fields (40 characters with a visible counter) and the errors of the
 * amount field («3 000,005» for euro, letters). The rest of the field is CMP-02 (`Field.test.tsx`).
 */

const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const wrap = (ui: ReactNode) => <I18nProvider>{ui}</I18nProvider>;
const description = (el: HTMLElement) =>
  norm(
    (el.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" "),
  );
const fieldOf = (el: HTMLElement) => el.closest<HTMLElement>(".ws-field")!;
const counterOf = (el: HTMLElement) => norm(fieldOf(el).querySelector(".ws-field-counter")!.textContent);

/** An account name field as the screens use it: 40 characters, counter on. */
function AccountName({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return <Field label="Назва рахунку" value={value} onChange={setValue} maxLength={40} counter />;
}

function Amount(
  props: Omit<AmountFieldProps, "value" | "onChange"> & {
    spy?: AmountFieldProps["onChange"];
    onSubmit?: () => void;
  },
) {
  const { spy, onSubmit, ...rest } = props;
  const [value, setValue] = useState<string | null>(null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit?.();
      }}
    >
      <AmountField
        {...rest}
        value={value}
        onChange={(v, p) => {
          spy?.(v, p);
          if (p === null) setValue(v);
        }}
      />
      <output data-testid="state">{value ?? ""}</output>
      <button type="submit">Зберегти</button>
    </form>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DS-03@poc б) name and amount fields", () => {
  it("DS-03@poc AC8: the 41st character of an account name is not added and the counter shows 40 of 40", () => {
    render(wrap(<AccountName initial={"Рахунок ".repeat(5)} />));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Назва рахунку" });
    expect(input.value).toHaveLength(40);
    expect(counterOf(input)).toBe("40 / 40");
    // Typed at the end: not added.
    fireEvent.change(input, { target: { value: `${input.value}ж` } });
    expect(input.value).toBe("Рахунок ".repeat(5));
    expect(counterOf(input)).toBe("40 / 40");
    // Typed in the middle: not added either, and the end of the name is not cut off instead.
    fireEvent.change(input, { target: { value: `Ж${input.value}` } });
    expect(input.value).toBe("Рахунок ".repeat(5));
    expect(counterOf(input)).toBe("40 / 40");
  });

  it("DS-03@poc FR 13: a name is limited to 40 characters as the server counts them (code points), never cut inside a flag or a family emoji, and the counter is read with the field", () => {
    const flag = "\u{1F1FA}\u{1F1E6}"; // 2 code points, 4 UTF-16 units
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"; // 5 code points, 8 UTF-16 units
    expect(nameLength(flag + family + "й")).toBe(8);
    render(wrap(<AccountName />));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Назва рахунку" });
    // No `maxlength` attribute: the browser would count UTF-16 units and stop a name of flags at 10.
    expect(input.hasAttribute("maxlength")).toBe(false);
    const forty = (flag + family + "ій").repeat(4) + flag.repeat(2); // 36 + 4 = 40 code points
    expect(nameLength(forty)).toBe(40);
    fireEvent.change(input, { target: { value: forty } });
    expect(input.value).toBe(forty);
    expect(counterOf(input)).toBe("40 / 40");
    fireEvent.change(input, { target: { value: forty + flag } });
    expect(input.value).toBe(forty);
    // The counter is part of the field's description, and reaching the limit is said politely once.
    expect(description(input)).toContain("40 / 40");
    const live = fieldOf(input).querySelector<HTMLElement>(".ws-field-counter-live")!;
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(norm(live.textContent)).toBe("40 / 40");
    fireEvent.change(input, { target: { value: "Картка" } });
    expect(counterOf(input)).toBe("6 / 40");
    expect(live.textContent).toBe("");
    // No unbounded input: one letter with many combining marks is not one character of 40; nothing is cut in half.
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.change(input, { target: { value: `Рахунок ${"а" + "\u0301".repeat(10000)}` } });
    expect(input.value).toBe("Рахунок ");
    // A family emoji that does not fit whole is left out, not split.
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.change(input, { target: { value: "а".repeat(37) + family } });
    expect(input.value).toBe("а".repeat(37));
  });

  it("DS-03@poc AC3: «3 000,005» for euro shows on leaving «Помилка. …» about 2 decimal places with the marker in place of the hint, the loss state, and saves nothing", () => {
    const spy = vi.fn();
    render(wrap(<Amount label="Сума" currency="EUR" hint="До 999 999 999,99" spy={spy} />));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Сума" });
    fireEvent.focus(input);
    // The thousands separator as `Intl` writes it in uk: the narrow no-break space.
    fireEvent.change(input, { target: { value: "3 000,005" } });
    expect(input.getAttribute("aria-invalid")).toBeNull();
    fireEvent.blur(input);
    const field = fieldOf(input);
    const error = field.querySelector(".ws-field-error")!;
    // The text of the canvas «Тексти» block (PocMoneyNewAccTexts, `field.amount.error.places`), see the PR body.
    expect(norm(error.textContent)).toBe("Помилка. Використовуйте до 2 знаків після коми для євро.");
    expect(error.querySelector(".ws-icon")).not.toBeNull();
    expect(field.querySelector(".ws-field-hint")).toBeNull();
    // Tied to the field for screen readers (then the currency).
    expect(description(input)).toBe("Помилка. Використовуйте до 2 знаків після коми для євро. €");
    expect(field.dataset.state).toBe("error");
    // The error state paints the field's border `loss`.
    const css = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
      "utf8",
    );
    expect(css).toMatch(
      /\.ws-field\[data-state="error"\] \.ws-field-box\s*\{[^}]*border-color:\s*var\(--ws-loss\)/,
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(norm(input.value)).toBe("3 000,005");
    expect(spy).toHaveBeenLastCalledWith(null, "places");
    expect(screen.getByTestId("state").textContent).toBe("");
    // Two decimals with the same separators are fine, and a long amount stays exact (decimal strings, no float).
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "12 345 678 901 234 567,89" } });
    fireEvent.blur(input);
    expect(field.querySelector(".ws-field-error")).toBeNull();
    expect(screen.getByTestId("state").textContent).toBe("12345678901234567.89");
  });

  it("DS-03@poc AC4: letters in the amount show on submitting the form «Помилка. Введіть суму числом, наприклад 1 200,50.», announced at once with the field's name", () => {
    const spy = vi.fn();
    const submitted = vi.fn();
    render(
      wrap(
        <Amount label="Сума" currency="EUR" spy={spy} onSubmit={() => submitted(spy.mock.calls.at(-1))} />,
      ),
    );
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Сума" });
    const live = fieldOf(input).querySelector<HTMLElement>(".ws-field-live")!;
    expect(live.getAttribute("aria-live")).toBe("assertive");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "сто євро" } });
    expect(live.textContent).toBe("");
    // Enter in the field submits without leaving it.
    fireEvent.submit(input.form!);
    const error = fieldOf(input).querySelector(".ws-field-error")!;
    expect(norm(error.textContent)).toBe("Помилка. Введіть суму числом, наприклад 1 200,50.");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(description(input)).toBe("Помилка. Введіть суму числом, наприклад 1 200,50. €");
    // Announced at once: the assertive live region is filled with the text that starts with the error word.
    expect(norm(live.textContent)).toBe("Помилка. Введіть суму числом, наприклад 1 200,50.");
    // The consumer's submit handler already knows the amount is not valid.
    expect(submitted).toHaveBeenCalledWith([null, "invalid"]);
    expect(screen.getByTestId("state").textContent).toBe("");

    // Submitted with the button: the field in error takes the focus, so the reader says its name with the error.
    const save = screen.getByRole("button", { name: "Зберегти" });
    save.focus();
    fireEvent.submit(input.form!);
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("textbox", { name: "Сума", description: /^Помилка\. Введіть суму числом/ })).toBe(
      input,
    );
  });

  it("DS-03@poc AC4: of two amount fields in error, only the first takes the focus on submit", () => {
    render(
      wrap(
        <form onSubmit={(e) => e.preventDefault()}>
          <AmountField label="Сума" currency="EUR" value={null} initialText="сто" />
          <AmountField label="Комісія" currency="EUR" value={null} initialText="п'ять" />
          <button type="submit">Зберегти</button>
        </form>,
      ),
    );
    const save = screen.getByRole("button", { name: "Зберегти" });
    save.focus();
    fireEvent.submit(save.closest("form")!);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Сума" }));
  });

  it("DS-03@poc AC4: the error texts are in the uk and en catalogues and the shown error starts with the error word in both", () => {
    expect(translate("uk", "field.error.word")).toBe("Помилка.");
    expect(translate("en", "field.error.word")).toBe("Error.");
    // Each error has its own English text, not the Ukrainian fallback.
    for (const key of ["field.amount.error.number", "field.amount.error.places"] as const) {
      expect(translate("uk", key)).not.toBe(key);
      expect(translate("en", key)).not.toBe(translate("uk", key));
    }
    render(
      <I18nProvider initialLocale="en">
        <Amount label="Amount" currency="EUR" />
      </I18nProvider>,
    );
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Amount" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.submit(input.form!);
    expect(norm(fieldOf(input).querySelector(".ws-field-error")!.textContent)).toBe(
      "Error. Enter the amount as a number, for example 1,200.50.",
    );
  });
});

describe("DS-05@poc FR 12 name field", () => {
  it("DS-05@poc FR 12: a pasted name longer than 40 characters is kept to its first 40, the field does not grow and the counter sits inside it", () => {
    render(wrap(<AccountName />));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Назва рахунку" });
    expect(counterOf(input)).toBe("0 / 40");
    const long = "Спільний рахунок для витрат на ремонт квартири у Львові";
    fireEvent.change(input, { target: { value: long } });
    expect(input.value).toBe(long.slice(0, 40));
    expect(counterOf(input)).toBe("40 / 40");
    expect(fieldOf(input).querySelector(".ws-field-box .ws-field-counter")).not.toBeNull();
    // A flag cut at 40 is kept whole or not at all, never half a surrogate pair.
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.change(input, { target: { value: `${"а".repeat(38)}\u{1F1FA}\u{1F1E6}\u{1F1FA}\u{1F1E6}` } });
    expect(input.value).toBe(`${"а".repeat(38)}\u{1F1FA}\u{1F1E6}`);
  });
});
