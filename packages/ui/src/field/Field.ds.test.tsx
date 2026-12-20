import { cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Select } from "../select/Select.tsx";
import { SearchSelect } from "../select/SearchSelect.tsx";
import { AmountField, Field } from "./Field.tsx";

/** CMP-02@ds, CMP-03@ds: the markup the v2 look hangs on (the lock before a reason, the fixed-currency field). */

const wrap = (ui: ReactNode) => <I18nProvider>{ui}</I18nProvider>;
const noop = () => undefined;
const OPTIONS = [{ value: "EUR", label: "EUR" }];

afterEach(cleanup);

describe("CMP-02@ds, CMP-03@ds: ds markup", () => {
  it("CMP-03@ds FR 3: a disabled Select shows the lock before its reason, an enabled one shows none", () => {
    const { container, rerender } = render(
      wrap(
        <Select
          label="Банк"
          options={OPTIONS}
          value="EUR"
          onChange={noop}
          disabled
          disabledReason="Не змінюється."
        />,
      ),
    );
    const reason = screen.getByText("Не змінюється.");
    expect(reason.querySelector(".ws-reason-lock")).not.toBeNull();
    expect(reason.firstElementChild?.getAttribute("aria-hidden") ?? "true").toBe("true");
    rerender(wrap(<Select label="Банк" options={OPTIONS} value="EUR" onChange={noop} />));
    expect(container.querySelector(".ws-reason-lock")).toBeNull();
  });

  it("CMP-02@ds FR 4: a disabled Field shows the lock before its hint, an enabled one shows none", () => {
    const { container, rerender } = render(
      wrap(<Field label="Назва" value="x" onChange={noop} disabled hint="Задає банк." />),
    );
    expect(container.querySelector(".ws-field-hint .ws-reason-lock")).not.toBeNull();
    rerender(wrap(<Field label="Назва" value="x" onChange={noop} hint="Задає банк." />));
    expect(container.querySelector(".ws-reason-lock")).toBeNull();
  });

  it("CMP-02@ds AC15: a field with a fixed currency shows the symbol after the input and no currency button", () => {
    const { container } = render(
      wrap(<AmountField label="Сума" currency="EUR" value={null} onChange={noop} hint="Валюта рахунку." />),
    );
    const input = screen.getByRole("textbox");
    const suffix = container.querySelector(".ws-field-suffix")!;
    expect(suffix.textContent).toContain("€");
    expect(input.compareDocumentPosition(suffix) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector("[aria-haspopup]")).toBeNull();
    expect(screen.getByText("Валюта рахунку.")).toBeTruthy();
  });

  it("CMP-03@ds FR 6: #2114 a required «з пошуком» button has no aria-required (not allowed on a button), «обов’язкове» stays in its name", () => {
    render(wrap(<SearchSelect label="Рахунок" groups={[]} value="" onChange={noop} required />));
    const control = screen.getByRole("button", { name: /Рахунок/ });
    expect(control.hasAttribute("aria-required")).toBe(false);
    expect(control.closest(".ws-select")?.textContent).toContain("обов’язкове");
  });
});
