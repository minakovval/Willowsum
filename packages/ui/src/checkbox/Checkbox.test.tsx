import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checkbox, type CheckboxProps } from "./Checkbox.tsx";

/** CMP-04@PoC Checkbox: behaviour and ARIA here; sizes, colours and the focus ring on the stylesheet in `Checkbox.css.test.ts`. */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Controlled(props: Partial<CheckboxProps> & { initial?: boolean }) {
  const { initial = false, ...rest } = props;
  const [checked, setChecked] = useState(initial);
  return <Checkbox label="Нагадувати про платежі" {...rest} checked={checked} onChange={setChecked} />;
}
const show = (ui: React.ReactNode) => render(<I18nProvider>{ui}</I18nProvider>);
const box = (c: HTMLElement) => c.querySelector<HTMLElement>(".ws-checkbox")!;

describe("CMP-04@PoC Checkbox", () => {
  it("CMP-04@PoC AC1: a click on the label text checks it, and the square shows a tick", () => {
    const { container } = show(<Controlled />);
    const input = screen.getByRole("checkbox", { name: "Нагадувати про платежі" }) as HTMLInputElement;
    expect(input.checked).toBe(false);
    expect(box(container).dataset["state"]).toBe("unchecked");
    fireEvent.click(screen.getByText("Нагадувати про платежі"));
    expect(input.checked).toBe(true);
    expect(box(container).dataset["state"]).toBe("checked");
    // The tick is a drawn symbol (not only a colour); the 0B2545 fill is checked in Checkbox.css.test.ts.
    expect(container.querySelector(".ws-checkbox-tick path")).not.toBeNull();
  });

  it("CMP-04@PoC AC1: a click on the empty part of the row also toggles (the whole row is the target)", () => {
    const { container } = show(<Controlled />);
    fireEvent.click(container.querySelector(".ws-checkbox-row")!);
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
  });

  it("CMP-04@PoC AC2: a parent over 5 items with 2 checked is «частково»: a dash, aria-checked mixed", () => {
    const items = [true, true, false, false, false];
    const count = items.filter(Boolean).length;
    const { container } = show(
      <Checkbox
        label="Усі категорії"
        checked={count === items.length}
        indeterminate={count > 0 && count < items.length}
        onChange={() => undefined}
      />,
    );
    const parent = screen.getByRole("checkbox", { name: "Усі категорії" }) as HTMLInputElement;
    expect(parent.getAttribute("aria-checked")).toBe("mixed");
    expect(parent.indeterminate).toBe(true);
    expect(box(container).dataset["state"]).toBe("mixed");
    expect(container.querySelector(".ws-checkbox-dash")).not.toBeNull();
  });

  it("CMP-04@PoC AC2: checked and unchecked announce true and false", () => {
    show(
      <>
        <Checkbox label="A" checked onChange={() => undefined} />
        <Checkbox label="B" checked={false} onChange={() => undefined} />
      </>,
    );
    expect(screen.getByRole("checkbox", { name: "A" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("checkbox", { name: "B" }).getAttribute("aria-checked")).toBe("false");
  });

  it("CMP-04@PoC AC3: with the focus on the checkbox, Space changes the state and the focus stays on it", () => {
    const { container } = show(<Controlled />);
    const input = screen.getByRole("checkbox") as HTMLInputElement;
    act(() => input.focus());
    expect(document.activeElement).toBe(input);
    // jsdom does not turn Space into a click as a browser does; the Playwright check in the PR does it for real.
    fireEvent.keyDown(input, { key: " " });
    fireEvent.keyUp(input, { key: " " });
    fireEvent.click(input);
    expect(input.checked).toBe(true);
    expect(document.activeElement).toBe(input);
    // The 3 px ring is drawn on the square next to the focused input (Checkbox.css.test.ts).
    expect(input.nextElementSibling!.classList.contains("ws-checkbox-box")).toBe(true);
    expect(box(container).dataset["state"]).toBe("checked");
  });

  it("CMP-04@PoC AC4: disabled — the input is disabled, a reason is shown beside it and described", () => {
    const onChange = vi.fn();
    const { container } = show(
      <Checkbox
        label="Нагадувати"
        checked={false}
        disabled
        disabledReason="Недоступно: банк не підключено."
        onChange={onChange}
      />,
    );
    const input = screen.getByRole("checkbox") as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(box(container).dataset["disabled"]).toBe("true");
    const reason = within(container).getByText("Недоступно: банк не підключено.");
    expect(input.getAttribute("aria-describedby")).toContain(reason.id);
    fireEvent.click(screen.getByText("Нагадувати"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("CMP-04@PoC AC4: disabled — the label, hint and reason carry the inactive marker (aria-disabled), an enabled one does not", () => {
    const { container, rerender } = show(
      <Checkbox
        label="Нагадувати"
        checked={false}
        disabled
        hint="Підказка"
        disabledReason="Причина"
        onChange={() => {}}
      />,
    );
    for (const text of ["Нагадувати", "Підказка", "Причина"]) {
      expect(within(container).getByText(text).closest("[aria-disabled='true']")).not.toBeNull();
    }
    rerender(<Checkbox label="Нагадувати" checked={false} onChange={() => {}} />);
    expect(container.querySelector("[aria-disabled]")).toBeNull();
  });

  it("CMP-04@PoC AC4: the reason is shown only while disabled", () => {
    const { container } = show(
      <Checkbox label="A" checked={false} disabledReason="Причина" onChange={() => undefined} />,
    );
    expect(within(container).queryByText("Причина")).toBeNull();
  });

  it("CMP-04@PoC AC5: a label that does not fit is cut off and gets a tooltip with the full text; a short one has none", () => {
    const widths = { client: 40, scroll: 400 };
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => widths.client);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(() => widths.scroll);
    const long = "Щомісячний переказ на накопичувальний рахунок «Відпустка в Карпатах»";
    const { container, rerender } = show(
      <Checkbox label={long} checked={false} onChange={() => undefined} />,
    );
    const label = container.querySelector<HTMLElement>(".ws-checkbox-label")!;
    expect(label.tabIndex).toBe(0);
    fireEvent.mouseEnter(label);
    const tip = document.getElementById(label.getAttribute("aria-describedby")!)!;
    expect(tip.getAttribute("role")).toBe("tooltip");
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe(long);

    widths.scroll = 40;
    rerender(
      <I18nProvider>
        <Checkbox label="Коротко" checked={false} onChange={() => undefined} />
      </I18nProvider>,
    );
    const short = container.querySelector<HTMLElement>(".ws-checkbox-label")!;
    expect(short.hasAttribute("tabindex")).toBe(false);
    expect(short.hasAttribute("aria-describedby")).toBe(false);
  });

  it("CMP-04@PoC AC6: the row is the click area and the square is a drawn 16 px control; sizes are on the stylesheet", () => {
    const { container } = show(<Controlled hint="Підказка" />);
    const row = container.querySelector(".ws-checkbox-row")!;
    expect(row.tagName).toBe("LABEL");
    expect(row.contains(screen.getByRole("checkbox"))).toBe(true);
    expect(row.contains(container.querySelector(".ws-checkbox-box"))).toBe(true);
    expect(row.contains(screen.getByText("Нагадувати про платежі"))).toBe(true);
  });

  it("CMP-04@PoC FR «Помилка»: an unchecked required consent shows the word «Помилка» and the text, linked by aria-describedby; the symbol, not only the colour", () => {
    const { container } = show(
      <Checkbox label="Я погоджуюся" checked={false} error="Потрібна згода." onChange={() => undefined} />,
    );
    const input = screen.getByRole("checkbox");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const err = container.querySelector<HTMLElement>(".ws-checkbox-error")!;
    expect(err.textContent).toBe("Помилка. Потрібна згода.");
    expect(err.querySelector("svg")).not.toBeNull();
    expect(input.getAttribute("aria-describedby")).toContain(err.id);
  });

  it("CMP-04@PoC FR «Підказка»: the hint under the label is read as the description", () => {
    show(<Controlled hint="Приходять за три дні." />);
    const input = screen.getByRole("checkbox");
    const hint = document.getElementById(input.getAttribute("aria-describedby")!)!;
    expect(hint.textContent).toBe("Приходять за три дні.");
  });

  it("CMP-04@PoC FR «Клавіатура»: the control is a native checkbox that sits in the tab order", () => {
    show(<Controlled />);
    const input = screen.getByRole("checkbox") as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    expect(input.type).toBe("checkbox");
    expect(input.tabIndex).toBe(0);
  });
});
