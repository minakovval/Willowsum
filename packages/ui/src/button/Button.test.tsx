import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { ICON_STROKE_BUTTON } from "../tokens/layout.ts";
import { Button, ButtonRow, primaryButtonViolations } from "./Button.tsx";

/**
 * CMP-01@poc Button: markup, keyboard, screen-reader behaviour and the press guard. Sizes, colours and motion
 * are checked on the stylesheet in `Button.css.test.ts` (jsdom does not resolve `var(--ws-…)`).
 */
afterEach(cleanup);

const tooltipOf = (el: HTMLElement) => {
  const ids = (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
  return ids.map((id) => document.getElementById(id)!).find((n) => n.getAttribute("role") === "tooltip")!;
};

describe("CMP-01@poc Button", () => {
  it("CMP-01@poc AC1: at most one primary per area — two primaries side by side are reported, one per area is not", () => {
    const { container } = render(
      <main>
        <section aria-label="a">
          <ButtonRow>
            <Button label="Скасувати" variant="quiet" />
            <Button label="Зберегти ціль" variant="primary" />
          </ButtonRow>
        </section>
        <form aria-label="b">
          <Button label="Додати рахунок" variant="primary" />
        </form>
      </main>,
    );
    expect(primaryButtonViolations(container)).toEqual([]);
    cleanup();

    const { container: two } = render(
      <section aria-label="c">
        <Button label="Зберегти" variant="primary" />
        <Button label="Додати" variant="primary" />
      </section>,
    );
    expect(primaryButtonViolations(two)).toHaveLength(2);
  });

  it("CMP-01@poc AC1: the variant is a class on the native button; secondary is the default", () => {
    render(
      <>
        <Button label="Зберегти" variant="primary" />
        <Button label="Імпортувати виписку" />
        <Button label="Скасувати" variant="quiet" />
        <Button label="Видалити рахунок" variant="danger" />
      </>,
    );
    const cls = (name: string) => screen.getByRole("button", { name }).className;
    expect(cls("Зберегти")).toBe("ws-button ws-button-primary");
    expect(cls("Імпортувати виписку")).toBe("ws-button");
    expect(cls("Скасувати")).toBe("ws-button ws-button-quiet");
    expect(cls("Видалити рахунок")).toBe("ws-button ws-button-danger");
  });

  it("CMP-01@poc AC3: every variant is reached with Tab (a native button, in the focus order) and activated by Enter and Space", () => {
    const pressed: string[] = [];
    render(
      <>
        {(["primary", "secondary", "quiet", "danger"] as const).map((v) => (
          <Button key={v} label={v} variant={v} onClick={() => pressed.push(v)} />
        ))}
      </>,
    );
    for (const v of ["primary", "secondary", "quiet", "danger"]) {
      const button = screen.getByRole("button", { name: v });
      expect(button.tagName).toBe("BUTTON");
      expect(button.getAttribute("type")).toBe("button");
      expect(button.tabIndex).toBe(0);
      act(() => button.focus());
      expect(document.activeElement).toBe(button);
      // A native button turns Enter and Space into a click; jsdom does not, so the click stands for both.
      fireEvent.click(button);
    }
    expect(pressed).toEqual(["primary", "secondary", "quiet", "danger"]);
  });

  it("CMP-01@poc AC4: while loading a second press does not start the action, the label stays, the spinner takes the icon slot", () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <Button label="Зберегти" variant="primary" loading={false} onClick={onClick} />,
    );
    const button = screen.getByRole("button", { name: "Зберегти" });
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<Button label="Зберегти" variant="primary" loading onClick={onClick} />);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.querySelector(".ws-button-label")!.textContent).toBe("Зберегти");
    const slot = button.querySelector(".ws-button-slot")!;
    expect(slot.getAttribute("aria-hidden")).toBe("true");
    expect(slot.querySelector(".ws-spinner.ws-button-spinner")).not.toBeNull();
    // The accessible name stays the label: the spinner is hidden.
    expect(screen.getByRole("button", { name: "Зберегти" })).toBe(button);

    rerender(<Button label="Зберегти" variant="primary" icon="check" loading onClick={onClick} />);
    expect(button.querySelectorAll(".ws-button-slot")).toHaveLength(1);
    expect(button.querySelector(".ws-button-slot .ws-icon")).toBeNull();
    rerender(<Button label="Зберегти" variant="primary" icon="check" loading={false} onClick={onClick} />);
    expect(button.querySelector(".ws-button-slot .ws-icon")).not.toBeNull();
    expect(button.hasAttribute("aria-busy")).toBe(false);
  });

  it("CMP-01@poc AC4: a busy submit button does not submit its form again", () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button label="Зберегти" type="submit" variant="primary" loading />
      </form>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("CMP-01@poc AC4: a reader hears «Виконується» once when the action starts, and nothing after it ends", () => {
    const { rerender } = render(<Button label="Зберегти" loading={false} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    rerender(<Button label="Зберегти" loading />);
    expect(status.textContent).toBe("Виконується");
    rerender(<Button label="Зберегти" loading />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    rerender(<Button label="Зберегти" loading={false} />);
    expect(status.textContent).toBe("");
    cleanup();
    // A button that is never busy has no live region.
    render(<Button label="Скасувати" />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("CMP-01@poc AC5: a disabled button stays in the focus order, is announced as unavailable, ignores presses and has no text beside it", () => {
    const onClick = vi.fn();
    const { container } = render(<Button label="Зберегти" variant="primary" disabled onClick={onClick} />);
    const button = screen.getByRole("button", { name: "Зберегти" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    // An obvious reason: no explanation, no tooltip, nothing drawn beside the button.
    expect(container.textContent).toBe("Зберегти");
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("CMP-01@ds AC7: a non-obvious reason is visible text beside the button and its description, not repeated by a tooltip; an obvious one has no text", () => {
    const { container, rerender } = render(
      <Button label="Імпортувати" disabled disabledReason="Спершу оберіть рахунок" />,
    );
    const button = screen.getByRole("button", { name: "Імпортувати" });
    const text = screen.getByText("Спершу оберіть рахунок");
    expect(text.hidden).toBe(false);
    expect(text.className).toContain("ws-disabled-reason");
    expect(button.getAttribute("aria-describedby")).toBe(text.id);
    fireEvent.mouseEnter(button);
    act(() => button.focus());
    expect(screen.queryByRole("tooltip")).toBeNull();
    rerender(<Button label="Імпортувати" disabled />);
    expect(container.textContent).toBe("Імпортувати");
    // The button is the same element with or without the text, so it keeps the focus.
    expect(screen.getByRole("button", { name: "Імпортувати" })).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it("CMP-01@ds FR 3: `reasonSide` puts the text before the button; an icon-only button keeps the reason in its tooltip; a busy button shows none", () => {
    const { container, rerender } = render(
      <Button label="Далі" disabled disabledReason="Оберіть період" reasonSide="before" />,
    );
    expect(container.firstElementChild!.textContent).toBe("Оберіть період");
    rerender(<Button label="Наступна" icon="chevron-right" iconOnly disabled disabledReason="Остання" />);
    expect(screen.queryByText("Остання")).toBeNull();
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Наступна" }));
    expect(screen.getByRole("tooltip").textContent).toBe("Наступна · Остання");
    rerender(<Button label="Далі" loading disabled disabledReason="Оберіть період" />);
    expect(screen.queryByText("Оберіть період")).toBeNull();
  });

  it("CMP-01@ds FR 3: `reasonInTooltip` keeps the reason in a tooltip on hover and keyboard focus, as the button's description", () => {
    const { container } = render(
      <Button label="Імпортувати" disabled disabledReason="Спершу оберіть рахунок" reasonInTooltip />,
    );
    const button = screen.getByRole("button", { name: "Імпортувати" });
    expect(container.textContent).not.toContain("Спершу оберіть рахунок");
    expect(screen.getByRole("button", { description: "Спершу оберіть рахунок" })).toBe(button);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.hidden).toBe(true);
    fireEvent.mouseEnter(button);
    expect(screen.getByRole("tooltip").textContent).toBe("Спершу оберіть рахунок");
    fireEvent.mouseLeave(button);
    act(() => button.focus());
    expect(screen.getByRole("tooltip").textContent).toBe("Спершу оберіть рахунок");
  });

  it("CMP-01@poc AC6: a reason on a button that is not disabled is not shown", () => {
    render(<Button label="Імпортувати" disabledReason="Спершу оберіть рахунок" />);
    const button = screen.getByRole("button", { name: "Імпортувати" });
    fireEvent.mouseEnter(button);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(button.hasAttribute("aria-describedby")).toBe(false);
  });

  it("DS-24@ui-base FR 4: `describedBy` is the button's description, next to a tooltip's id when there is one", () => {
    render(
      <>
        <p id="why">Введіть пошту</p>
        <Button label="Далі" describedBy="why" />
        <Button label="Інші" tooltip="Кава, Таксі" describedBy="why" />
      </>,
    );
    expect(screen.getByRole("button", { name: "Далі", description: "Введіть пошту" })).toBeTruthy();
    const others = screen.getByRole("button", { name: "Інші" });
    expect((others.getAttribute("aria-describedby") ?? "").split(" ")).toContain("why");
    fireEvent.mouseEnter(others);
    expect(screen.getByRole("tooltip").textContent).toBe("Кава, Таксі");
  });

  it("DS-24@ui-base FR 4: `onDisabledClick` runs on a press of a disabled button, not of a busy one, and the action does not", () => {
    const onClick = vi.fn();
    const onDisabledClick = vi.fn();
    const { rerender } = render(
      <Button label="Зберегти" disabled onClick={onClick} onDisabledClick={onDisabledClick} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    expect(onDisabledClick).toHaveBeenCalledTimes(1);
    rerender(
      <Button label="Зберегти" disabled loading onClick={onClick} onDisabledClick={onDisabledClick} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    expect(onDisabledClick).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("DS-24@ui-base FR 4: `expanded` is `aria-expanded` on the button, absent when not given", () => {
    const { rerender } = render(<Button label="Додати" />);
    expect(screen.getByRole("button", { name: "Додати" }).hasAttribute("aria-expanded")).toBe(false);
    rerender(<Button label="Додати" expanded={false} />);
    expect(screen.getByRole("button", { name: "Додати" }).getAttribute("aria-expanded")).toBe("false");
    rerender(<Button label="Додати" expanded />);
    expect(screen.getByRole("button", { name: "Додати" }).getAttribute("aria-expanded")).toBe("true");
  });

  it('CMP-01@poc AC7 (current): `current="step"` is `aria-current="step"` on the button, absent when not given', () => {
    const { rerender } = render(<Button label="Далі" />);
    expect(screen.getByRole("button", { name: "Далі" }).hasAttribute("aria-current")).toBe(false);
    rerender(<Button label="Далі" current="step" />);
    expect(screen.getByRole("button", { name: "Далі" }).getAttribute("aria-current")).toBe("step");
  });

  it("CMP-01@poc AC7: `tonal` is a class on the native button", () => {
    render(<Button label="Нова транзакція" variant="tonal" icon="plus" />);
    expect(screen.getByRole("button", { name: "Нова транзакція" }).className).toBe(
      "ws-button ws-button-tonal ws-button-with-icon",
    );
  });

  it("DS-24@ui-base FR 2, CMP-01@poc «Клавіатура і екранний читач»: `ariaLabel` is the accessible name of a text button and starts with the visible label", () => {
    render(<Button label="Відхилити" ariaLabel="Відхилити платіж Netflix" />);
    const button = screen.getByRole("button", { name: "Відхилити платіж Netflix" });
    expect(button.textContent).toBe("Відхилити");
    expect(screen.queryByRole("button", { name: "Відхилити" })).toBeNull();
  });

  it("DS-24@ui-base FR 2: `ref` is the button (or the link), so the focus can return to it", () => {
    const ref = createRef<HTMLElement>();
    const { rerender } = render(<Button label="Видалити дані" ref={ref} />);
    expect(ref.current).toBe(screen.getByRole("button", { name: "Видалити дані" }));
    act(() => ref.current!.focus());
    expect(document.activeElement).toBe(ref.current);
    rerender(<Button label="Відкрити" href="#/x" ref={ref} />);
    expect(ref.current).toBe(screen.getByRole("link", { name: "Відкрити" }));
  });

  it("DS-24@ui-base FR 2: `data-*` attributes go to the element", () => {
    render(<Button label="Показати" data-case="a" data-toast="info" />);
    const button = screen.getByRole("button", { name: "Показати" });
    expect(button.getAttribute("data-case")).toBe("a");
    expect(button.getAttribute("data-toast")).toBe("info");
  });

  it("DS-24@ui-base FR 2: a busy button (`loading`) is the inert-while-saving state — aria-busy, presses ignored, the label stays", () => {
    const onClick = vi.fn();
    render(<Button label="Зберегти" loading onClick={onClick} />);
    const button = screen.getByRole("button", { name: "Зберегти" });
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("CMP-01@poc AC8: an `sm` button carries the sm class (32 px visible, 44 px hit area on the stylesheet)", () => {
    render(<Button label="Зарахувати" size="sm" />);
    expect(screen.getByRole("button", { name: "Зарахувати" }).className).toBe("ws-button ws-button-sm");
  });

  it("CMP-01@poc AC9: an icon-only button announces its name, and the pointer and focus show a tooltip with the same text", () => {
    render(<Button label="Додати транзакцію" icon="plus" iconOnly variant="primary" />);
    const button = screen.getByRole("button", { name: "Додати транзакцію" });
    expect(button.textContent).toBe("");
    expect(button.className).toContain("ws-button-icon-only");
    const tip = tooltipOf(button);
    expect(tip.hidden).toBe(true);
    act(() => button.focus());
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe("Додати транзакцію");
    act(() => button.blur());
    fireEvent.mouseEnter(button);
    expect(screen.getByRole("tooltip").textContent).toBe("Додати транзакцію");
    fireEvent.mouseLeave(button);
  });

  it("CMP-33@poc AC2: a 16 px icon stands before the label, decorative; «+» and «✓» are drawn with the 1.5 px stroke", () => {
    render(<Button label="Додати рахунок" icon="plus" variant="primary" />);
    const button = screen.getByRole("button", { name: "Додати рахунок" });
    const [slot, label] = [...button.children];
    expect(slot!.className).toBe("ws-button-slot");
    expect(label!.textContent).toBe("Додати рахунок");
    const icon = slot!.querySelector(".ws-icon")!;
    expect(icon.getAttribute("data-size")).toBe("16");
    // The 24-unit glyph is drawn at 16 px: 3 units = 2 px.
    expect((Number(slot!.querySelector("svg")!.getAttribute("stroke-width")) * 16) / 24).toBe(
      ICON_STROKE_BUTTON,
    );
    expect(ICON_STROKE_BUTTON).toBe(1.5);
  });

  it("CMP-01@poc «Клавіатура і екранний читач»: with `href` it is a link that looks like a button", () => {
    render(<Button label="Додати рахунок" href="#/money/accounts/new" variant="primary" />);
    const link = screen.getByRole("link", { name: "Додати рахунок" });
    expect(link.getAttribute("href")).toBe("#/money/accounts/new");
    expect(link.className).toBe("ws-button ws-button-primary");
  });

  it("CMP-01@poc: no text of its own — the label and the busy announcement follow the interface language", () => {
    render(
      <I18nProvider initialLocale="en">
        <Button label="Save" loading />
      </I18nProvider>,
    );
    expect(screen.getByRole("status").textContent).toBe("In progress");
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });
});
