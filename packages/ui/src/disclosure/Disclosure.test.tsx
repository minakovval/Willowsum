import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Disclosure } from "./Disclosure.tsx";

/** CMP-76@ui-base Disclosure: state, aria, keyboard, empty. The look is checked in `Disclosure.css.test.ts`. */
afterEach(cleanup);

// The browser turns Enter and Space on a native button into a click; jsdom does not, so the click is sent
// after checking that the element is a native, focusable <button type="button"> with no role or tabindex override.
function press(button: HTMLElement) {
  button.focus();
  expect(button.tagName).toBe("BUTTON");
  expect(button.getAttribute("type")).toBe("button");
  expect(button.hasAttribute("role")).toBe(false);
  expect(button.hasAttribute("tabindex")).toBe(false);
  fireEvent.click(button);
}

describe("CMP-76@ui-base Disclosure", () => {
  it("CMP-76@ui-base AC1: a click, Enter or Space opens it: aria-expanded true, the block shown, aria-controls on its id, the focus on the button", () => {
    render(<Disclosure panel={<p>Деталі</p>}>Заголовок</Disclosure>);
    const button = screen.getByRole("button", { name: "Заголовок" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.hasAttribute("aria-controls")).toBe(false);
    expect(screen.queryByText("Деталі")).toBeNull();
    for (let round = 0; round < 3; round += 1) {
      if (button.getAttribute("aria-expanded") === "true") press(button);
      press(button);
      expect(button.getAttribute("aria-expanded")).toBe("true");
      const block = screen.getByText("Деталі").parentElement!;
      expect(block.id).not.toBe("");
      expect(button.getAttribute("aria-controls")).toBe(block.id);
      expect(document.activeElement).toBe(button);
    }
  });

  it("CMP-76@ui-base AC2: a second press closes it: aria-expanded false, the block gone from the layout and the accessibility tree", () => {
    render(<Disclosure panel={<p>Деталі</p>}>Заголовок</Disclosure>);
    const button = screen.getByRole("button");
    press(button);
    expect(screen.getByText("Деталі")).toBeTruthy();
    press(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Деталі")).toBeNull();
    expect(button.hasAttribute("aria-controls")).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it("CMP-76@ui-base AC3: in a list of three rows Tab order goes row to row and each is a focusable button, no arrow handling", () => {
    render(
      <>
        {["Перший", "Другий", "Третій"].map((n) => (
          <Disclosure key={n} variant="row">
            {n}
          </Disclosure>
        ))}
      </>,
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(3);
    for (const b of buttons) {
      expect(b.hasAttribute("tabindex")).toBe(false);
      b.focus();
      expect(document.activeElement).toBe(b);
      fireEvent.keyDown(b, { key: "ArrowDown" });
      expect(document.activeElement).toBe(b);
    }
    expect(buttons.every((b) => b.getAttribute("aria-expanded") === "false")).toBe(true);
  });

  it("CMP-76@ui-base AC4: the show-all kind changes its label from «Показати всі» to «Менше» with aria-expanded true and has no chevron", () => {
    function Live() {
      const [all, setAll] = useState(false);
      return (
        <Disclosure variant="toggle" open={all} onToggle={setAll}>
          {all ? "Менше" : "Показати всі"}
        </Disclosure>
      );
    }
    const { container } = render(<Live />);
    const button = screen.getByRole("button", { name: "Показати всі" });
    expect(container.querySelector(".ws-icon")).toBeNull();
    press(button);
    expect(screen.getByRole("button", { name: "Менше" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("CMP-76@ui-base FR 2: controlled by open and onToggle: it calls onToggle with the next state and does not change by itself", () => {
    const onToggle = vi.fn();
    render(
      <Disclosure open={false} onToggle={onToggle}>
        Заголовок
      </Disclosure>,
    );
    const button = screen.getByRole("button");
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledWith(true);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("CMP-76@ui-base FR 2: aria-controls points at the page's block while it is in the DOM; controlsInDom keeps it when closed", () => {
    const { rerender } = render(<Disclosure controls="list-1">Група</Disclosure>);
    const button = screen.getByRole("button");
    expect(button.hasAttribute("aria-controls")).toBe(false);
    rerender(
      <Disclosure controls="list-1" open>
        Група
      </Disclosure>,
    );
    expect(button.getAttribute("aria-controls")).toBe("list-1");
    rerender(
      <Disclosure controls="list-1" controlsInDom open={false}>
        Група
      </Disclosure>,
    );
    expect(button.getAttribute("aria-controls")).toBe("list-1");
  });

  it("CMP-76@ui-base FR 2: the chevron is aria-hidden and the name is the visible text or the aria-label", () => {
    const { container } = render(<Disclosure aria-label="Деталі партії за 3 травня">3 трав.</Disclosure>);
    expect(container.querySelector(".ws-icon")!.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("button", { name: "Деталі партії за 3 травня" })).toBeTruthy();
  });

  it("CMP-76@ui-base FR 5: the heading content is passed through unchanged and the component adds no layout of its own to it", () => {
    render(
      <Disclosure variant="row" indicator={false} className="imp-r-line">
        <span data-testid="c1">1</span>
        <span data-testid="c2">2</span>
      </Disclosure>,
    );
    const button = screen.getByRole("button");
    expect(button.className).toBe("ws-disclosure ws-disclosure-row imp-r-line");
    expect(button.querySelector(".ws-icon")).toBeNull();
    expect([...button.children].map((c) => c.getAttribute("data-testid"))).toEqual(["c1", "c2"]);
  });

  it("CMP-76@ui-base EC1: an empty block disables the button and drops the indicator", () => {
    const onToggle = vi.fn();
    const { container } = render(
      <Disclosure empty onToggle={onToggle} panel={null}>
        Порожньо
      </Disclosure>,
    );
    const button = screen.getByRole("button", { name: "Порожньо" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector(".ws-icon")).toBeNull();
    fireEvent.click(button);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("CMP-76@ui-base EC3: several disclosures stay open together, none closes its neighbours", () => {
    render(
      <>
        <Disclosure panel={<p>А</p>}>Один</Disclosure>
        <Disclosure panel={<p>Б</p>}>Два</Disclosure>
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Один" }));
    fireEvent.click(screen.getByRole("button", { name: "Два" }));
    expect(screen.getByText("А")).toBeTruthy();
    expect(screen.getByText("Б")).toBeTruthy();
  });

  it("CMP-76@ui-base FR 1: the chevron follows the state (right collapsed, down expanded) as on the replaced elements", () => {
    const { container, rerender } = render(<Disclosure open={false}>З</Disclosure>);
    const before = container.querySelector(".ws-icon")!.innerHTML;
    rerender(<Disclosure open>З</Disclosure>);
    expect(container.querySelector(".ws-icon")!.innerHTML).not.toBe(before);
  });
});
