import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Popover } from "../popover/Popover.tsx";
import { IconButton } from "./IconButton.tsx";

/** DS-01@poc AC36 (FR 35): the «i» button of an explanation — one look, opens on hover, focus and tap, closes on Esc. */
const TEXT = "Залишок × ставка річних ÷ 12";
const button = () => screen.getByRole("button", { name: "Як рахуємо" });
const tip = () => screen.getByRole("tooltip", { hidden: true });
const info = <IconButton icon="info" label="Як рахуємо" tooltip={TEXT} />;

afterEach(cleanup);

describe("DS-01@poc AC36: the «i» button", () => {
  it("DS-01@poc AC36: the same 16 px «i» in a compact button, and its text reaches a screen reader", () => {
    render(info);
    expect(button().className).toContain("ws-icon-button-compact");
    expect(button().className).toContain("ws-icon-button-info");
    expect(tip().textContent).toBe(TEXT);
    expect(button().getAttribute("aria-describedby")).toBe(tip().id);
    expect(tip().hidden).toBe(true);
  });

  it("DS-01@poc AC36: a tap opens it and a tap outside closes it", () => {
    render(info);
    // A touch screen: a click with no hover and no keyboard focus before it.
    fireEvent.click(button());
    expect(tip().hidden).toBe(false);
    fireEvent.pointerDown(document.body);
    expect(tip().hidden).toBe(true);
  });

  it("DS-01@poc AC36: hover and keyboard focus open it, Esc closes it, Enter or a tap opens it again", () => {
    render(info);
    fireEvent.mouseEnter(button());
    expect(tip().hidden).toBe(false);
    fireEvent.mouseLeave(button());
    fireEvent.focus(button());
    expect(tip().hidden).toBe(false);
    fireEvent.keyDown(button(), { key: "Escape" });
    expect(tip().hidden).toBe(true);
    fireEvent.click(button());
    expect(tip().hidden).toBe(false);
  });

  it("DS-01@poc AC36: inside a popover the first Esc closes the explanation, not the popover", () => {
    const onClose = vi.fn();
    render(
      <Popover open onClose={onClose} label="Розбивка" anchor={{ current: null }}>
        {info}
      </Popover>,
    );
    fireEvent.click(button());
    fireEvent.keyDown(button(), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(button(), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
