import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FilterDateRange } from "../filter/FilterBar.tsx";
import { DateField } from "./DateField.tsx";

/**
 * CMP-02@ds FR 7, AC 18, FR 8 (#2114): the markup the design v2 date field hangs on — the calendar after the date,
 * decorative, with no hit area of its own; `aria-required` only where the role allows it. Which drawing shows (v1:
 * the icon on the left and the chevron; v2: the icon on the right, no chevron): `DateField.ds.css.test.ts`.
 */

const TODAY = "2026-12-20";
const noop = () => undefined;

afterEach(cleanup);

const endIcon = (container: HTMLElement) => container.querySelector<HTMLElement>(".ws-date-end")!;
const calendar = () => screen.queryByRole("dialog", { name: "Оберіть дату" });

describe("CMP-02@ds FR 7, AC 18: the date field of design v2", () => {
  it("CMP-02@ds AC18, FR 7: «17 груд. 2026 р.» stands first, the 16 px calendar after it is hidden from screen readers and is no control", () => {
    const { container } = render(<DateField label="Дата" value="2026-12-17" onChange={noop} today={TODAY} />);
    const input = screen.getByRole("textbox", { name: /^Дата/ });
    expect((input as HTMLInputElement).value).toBe("17 груд. 2026 р.");
    const icon = endIcon(container);
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.querySelector(".ws-icon")?.getAttribute("data-size")).toBe("16");
    expect(icon.querySelector(".ws-icon")?.classList.contains("ws-icon-muted")).toBe(true);
    expect(input.compareDocumentPosition(icon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // No hit area of its own: not a button, not focusable, nothing inside it is.
    expect(icon.closest("button")).toBeNull();
    expect(icon.querySelector("button, [tabindex]")).toBeNull();
    expect(icon.hasAttribute("tabindex")).toBe(false);
  });

  it("CMP-02@ds AC18: a press on the calendar opens the calendar as a press on the text does, the focus stays in the field", () => {
    const { container } = render(<DateField label="Дата" value="2026-12-17" onChange={noop} today={TODAY} />);
    const input = screen.getByRole("textbox", { name: /^Дата/ });
    fireEvent.mouseDown(endIcon(container).querySelector("svg") ?? endIcon(container));
    expect(calendar()).not.toBeNull();
    expect(document.activeElement).toBe(input);
    fireEvent.mouseDown(endIcon(container));
    expect(calendar()).toBeNull();
    fireEvent.click(input);
    expect(calendar()).not.toBeNull();
  });

  it("CMP-02@ds FR 7: a disabled date field does not open its calendar from the icon", () => {
    const { container } = render(
      <DateField
        label="Дата"
        value="2026-12-17"
        onChange={noop}
        today={TODAY}
        disabled
        disabledReason="Закрито."
      />,
    );
    fireEvent.mouseDown(endIcon(container));
    expect(calendar()).toBeNull();
  });

  it("CMP-02@ds FR 7: the month-only field has the same calendar after its value, inside its button", () => {
    const { container } = render(
      <DateField mode="month" label="Місяць" value="2027-03" onChange={noop} today={TODAY} />,
    );
    const button = screen.getByRole("button", { name: /Місяць/ });
    const icon = endIcon(container);
    expect(button.contains(icon)).toBe(true);
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(
      button.querySelector(".ws-select-value")!.compareDocumentPosition(icon) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("CMP-02@ds AC12, FR 7: «Від» and «До» of the filter «Період» are the same date field with the calendar after the date", () => {
    const { container } = render(
      <FilterDateRange fromLabel="Від" toLabel="До" from="2026-12-01" to="" today={TODAY} onChange={noop} />,
    );
    const fields = container.querySelectorAll(".ws-date-frame");
    expect(fields).toHaveLength(2);
    for (const frame of fields) {
      const input = frame.querySelector("input")!;
      const icon = frame.querySelector(".ws-date-end")!;
      expect(input.compareDocumentPosition(icon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(container.querySelector('input[type="date"]')).toBeNull();
  });
});

describe("CMP-02@ds FR 8: #2114 aria-required only where the role allows it", () => {
  it("CMP-02@ds FR 8: a required day field is a text field with aria-required; no aria-expanded on the text field (the calendar is its own dialog); a required month field is a button without aria-required, «обов’язкове» stays in its name", () => {
    render(<DateField label="Дата" required value="2026-12-17" onChange={noop} today={TODAY} />);
    const input = screen.getByRole("textbox", { name: /^Дата/ });
    expect(input.getAttribute("aria-required")).toBe("true");
    expect(input.hasAttribute("aria-expanded")).toBe(false);
    fireEvent.click(input);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(input.hasAttribute("aria-expanded")).toBe(false);
    cleanup();
    render(<DateField mode="month" label="Місяць" required value="2027-03" onChange={noop} today={TODAY} />);
    const button = screen.getByRole("button", { name: /Місяць/ });
    expect(button.hasAttribute("aria-required")).toBe(false);
    expect(button.getAttribute("aria-labelledby")).toBeTruthy();
    const label = document.getElementById(button.getAttribute("aria-labelledby")!.split(" ")[0]!)!;
    expect(label.textContent).toContain("обов’язкове");
  });
});
