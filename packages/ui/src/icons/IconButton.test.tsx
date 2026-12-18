import { createRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { IconButton } from "./IconButton.tsx";

/** CMP-33@poc / DS-12@poc: icon-only buttons have a name and a tooltip with the same name (CMP-25@poc Tooltip). */

const tooltipOf = (button: HTMLElement) => {
  const id = button.getAttribute("aria-describedby");
  expect(id, "the button is described by its tooltip").toBeTruthy();
  return document.getElementById(id!)!;
};

describe("IconButton (CMP-33@poc, DS-12@poc)", () => {
  it("CMP-33@poc AC3: on keyboard focus «Фільтр» is announced, and the pointer shows the tooltip «Фільтр»", () => {
    render(<IconButton icon="filter" label="Фільтр" />);
    const button = screen.getByRole("button", { name: "Фільтр" });
    expect(button.textContent).toBe("");
    const tip = tooltipOf(button);
    expect(tip.getAttribute("role")).toBe("tooltip");
    expect(tip.hidden).toBe(true);

    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    expect(tip.hidden, "keyboard focus shows the tooltip").toBe(false);
    expect(tip.textContent).toBe("Фільтр");
    act(() => button.blur());
    expect(tip.hidden).toBe(true);

    fireEvent.mouseEnter(button);
    expect(screen.getByRole("tooltip").textContent).toBe("Фільтр");
    fireEvent.mouseLeave(button);
    expect(tip.hidden).toBe(true);
  });

  it("DS-12@poc AC2, CMP-59@poc AC2: an icon-only button has an accessible name and a tooltip with the same name", () => {
    for (const [icon, label] of [
      ["options", "Параметри"],
      ["columns", "Колонки"],
      ["sort", "Сортувати"],
      ["close", "Закрити"],
    ] as const) {
      const { unmount } = render(<IconButton icon={icon} label={label} />);
      const button = screen.getByRole("button", { name: label });
      expect(button.getAttribute("aria-label")).toBe(label);
      fireEvent.mouseEnter(button);
      expect(tooltipOf(button).textContent).toBe(label);
      unmount();
    }
  });

  it("DS-12@poc FR 7: the icon inside is decorative and 16 px; no native title doubles the tooltip", () => {
    render(<IconButton icon="plus" label="Додати" />);
    const button = screen.getByRole("button", { name: "Додати" });
    expect(button.getAttribute("title")).toBeNull();
    const icon = button.querySelector(".ws-icon")!;
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    const svg = icon.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("16");
    // «+» inside a button draws 1.5 px (CMP-33@poc «Стиль»).
    expect(Number(svg.getAttribute("stroke-width")) * (16 / 24)).toBeCloseTo(1.5, 2);
  });

  it("CMP-33@poc «Стани»: the icon takes its state from the button — Enter and Space act, a toggle reports aria-pressed", () => {
    const onClick = vi.fn();
    const { rerender } = render(<IconButton icon="eye" label="Показати" onClick={onClick} pressed={false} />);
    const button = screen.getByRole("button", { name: "Показати" });
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    rerender(<IconButton icon="eye" label="Показати" onClick={onClick} pressed />);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    rerender(<IconButton icon="close" label="Закрити" />);
    expect(screen.getByRole("button", { name: "Закрити" }).hasAttribute("aria-pressed")).toBe(false);
  });

  it("Esc closes the tooltip without moving the focus (CMP-25@poc, WCAG 1.4.13)", () => {
    render(<IconButton icon="filter" label="Фільтр" />);
    const button = screen.getByRole("button", { name: "Фільтр" });
    act(() => button.focus());
    const tip = tooltipOf(button);
    expect(tip.hidden).toBe(false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(tip.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it("DS-24@ui-base FR 4: `tooltip` is a longer text for the hover and focus tooltip; the accessible name stays the label", () => {
    render(<IconButton icon="info" label="Що це" tooltip="Сума, яку можна витратити" />);
    const button = screen.getByRole("button", { name: "Що це" });
    fireEvent.mouseEnter(button);
    expect(tooltipOf(button).textContent).toBe("Сума, яку можна витратити");
  });

  it("DS-24@ui-base FR 2, CMP-59@poc «Розміри і стиль»: `compact` is a class; the default is the 32 px button with a 16 px glyph", () => {
    const { rerender } = render(<IconButton icon="filter" label="Фільтр" />);
    const button = screen.getByRole("button", { name: "Фільтр" });
    expect(button.className).toBe("ws-icon-button");
    rerender(<IconButton icon="filter" label="Фільтр" compact />);
    expect(button.className).toBe("ws-icon-button ws-icon-button-compact");
    expect(button.querySelector("svg")!.getAttribute("width")).toBe("16");
  });

  it("DS-24@ui-base FR 2: `onMouseDown` reaches the button, and preventDefault there keeps the focus in the field", () => {
    const onMouseDown = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(
      <>
        <input aria-label="Пароль" />
        <IconButton icon="eye" label="Показати" onMouseDown={onMouseDown} />
      </>,
    );
    const input = screen.getByLabelText("Пароль");
    act(() => input.focus());
    const notPrevented = fireEvent.mouseDown(screen.getByRole("button", { name: "Показати" }));
    expect(onMouseDown).toHaveBeenCalledTimes(1);
    expect(notPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it("DS-24@ui-base FR 2: `ref` is the button and `data-*` attributes are passed on", () => {
    const ref = createRef<HTMLButtonElement>();
    render(<IconButton icon="close" label="Закрити" ref={ref} data-case="close" />);
    const button = screen.getByRole("button", { name: "Закрити" });
    expect(ref.current).toBe(button);
    expect(button.getAttribute("data-case")).toBe("close");
  });

  it("DS-24@ui-base FR 2: `controls` stays on a pressed toggle and is left out only while a disclosure is closed", () => {
    const { rerender } = render(<IconButton icon="eye" label="Показати" pressed controls="pw" />);
    expect(screen.getByRole("button", { name: "Показати" }).getAttribute("aria-controls")).toBe("pw");
    rerender(<IconButton icon="eye" label="Показати" expanded={false} controls="pw" />);
    expect(screen.getByRole("button", { name: "Показати" }).getAttribute("aria-controls")).toBeNull();
    rerender(<IconButton icon="eye" label="Показати" expanded controls="pw" />);
    expect(screen.getByRole("button", { name: "Показати" }).getAttribute("aria-controls")).toBe("pw");
  });
});
