import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChoiceCard, ChoiceGroup } from "./ChoiceCard.tsx";

/**
 * CMP-78@ui-base ChoiceCard on jsdom: roles, roving tabindex, arrows, Space, Enter, the action mode. jsdom does not
 * turn Space or Enter on a native button into a click; the tests check that the component does not stop that
 * (keydown not default-prevented) and send the click the browser would send. Real keys run in the Playwright check.
 */
afterEach(cleanup);

function Select({
  initial = null,
  onChange,
  disabledB = false,
  clearable = false,
}: {
  initial?: string | null;
  onChange?: (v: string | null) => void;
  disabledB?: boolean;
  clearable?: boolean;
}) {
  const [v, setV] = useState<string | null>(initial);
  return (
    <>
      <button type="button">before</button>
      <ChoiceGroup
        mode="select"
        label="Рядок"
        value={v}
        clearable={clearable}
        onChange={(x) => {
          setV(x);
          onChange?.(x);
        }}
      >
        <ChoiceCard kind="number" value="a" aria-label="A">
          1
        </ChoiceCard>
        <ChoiceCard kind="number" value="b" disabled={disabledB} aria-label="B">
          2
        </ChoiceCard>
        <ChoiceCard kind="number" value="c" aria-label="C">
          3
        </ChoiceCard>
      </ChoiceGroup>
      <button type="button">after</button>
    </>
  );
}
const radio = (n: string) => screen.getByRole("radio", { name: n });

describe("CMP-78@ui-base ChoiceCard select mode", () => {
  it("CMP-78@ui-base AC1: a radiogroup with a name; with nothing chosen only the first card has tabindex 0", () => {
    render(<Select />);
    expect(screen.getByRole("radiogroup", { name: "Рядок" })).toBeTruthy();
    expect(screen.getAllByRole("radio").map((r) => r.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    expect(screen.getAllByRole("radio").every((r) => r.getAttribute("aria-checked") === "false")).toBe(true);
  });

  it("CMP-78@ui-base AC1: with a chosen card it is the one tab stop", () => {
    render(<Select initial="c" />);
    expect(screen.getAllByRole("radio").map((r) => r.getAttribute("tabindex"))).toEqual(["-1", "-1", "0"]);
  });

  it("CMP-78@ui-base AC2: ArrowRight moves focus and choice to the next card, aria-checked only there", () => {
    const onChange = vi.fn();
    render(<Select onChange={onChange} />);
    radio("A").focus();
    fireEvent.keyDown(radio("A"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(radio("B"));
    expect(radio("B").getAttribute("aria-checked")).toBe("true");
    expect(radio("A").getAttribute("aria-checked")).toBe("false");
    expect(radio("B").getAttribute("tabindex")).toBe("0");
    expect(onChange).toHaveBeenLastCalledWith("b");
  });

  it("CMP-78@ui-base AC2: ArrowDown is next, ArrowLeft and ArrowUp are previous", () => {
    render(<Select initial="b" />);
    radio("B").focus();
    fireEvent.keyDown(radio("B"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(radio("C"));
    fireEvent.keyDown(radio("C"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(radio("B"));
    fireEvent.keyDown(radio("B"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(radio("A"));
    expect(radio("A").getAttribute("aria-checked")).toBe("true");
  });

  it("CMP-78@ui-base AC3: from the last card ArrowRight goes to the first, ArrowLeft from the first to the last", () => {
    render(<Select initial="c" />);
    radio("C").focus();
    fireEvent.keyDown(radio("C"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(radio("A"));
    expect(radio("A").getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(radio("A"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(radio("C"));
  });

  it("CMP-78@ui-base AC4: Space on a card that is not chosen chooses it: onChange once, aria-checked only there", () => {
    const onChange = vi.fn();
    render(<Select initial="a" onChange={onChange} />);
    radio("C").focus();
    expect(fireEvent.keyDown(radio("C"), { key: " " })).toBe(true); // the native activation is not stopped
    fireEvent.click(radio("C")); // what the browser sends for Space
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("c");
    expect(radio("C").getAttribute("aria-checked")).toBe("true");
    expect(radio("A").getAttribute("aria-checked")).toBe("false");
  });

  it("CMP-78@ui-base FR 2: Enter has no action of its own: the keydown is default-prevented, onChange is not called", () => {
    const onChange = vi.fn();
    render(<Select onChange={onChange} />);
    radio("A").focus();
    expect(fireEvent.keyDown(radio("A"), { key: "Enter" })).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("CMP-78@ui-base AC5: the chosen card has aria-checked and a mark that is not colour (data-checked, a 2 px frame and a ✓ in the stylesheet)", () => {
    render(<Select initial="b" />);
    expect(radio("B").getAttribute("aria-checked")).toBe("true");
    expect(radio("B").getAttribute("data-checked")).toBe("true");
  });

  it("CMP-78@ui-base EC1: a single card is chosen the same way and the arrows stay on it", () => {
    const onChange = vi.fn();
    render(
      <ChoiceGroup mode="select" label="Один" value={null} onChange={onChange}>
        <ChoiceCard value="only" aria-label="Єдина">
          x
        </ChoiceCard>
      </ChoiceGroup>,
    );
    const only = radio("Єдина");
    fireEvent.click(only);
    expect(onChange).toHaveBeenCalledWith("only");
    only.focus();
    fireEvent.keyDown(only, { key: "ArrowRight" });
    expect(document.activeElement).toBe(only);
  });

  it("CMP-78@ui-base EC2: a disabled card is skipped by the arrows, has aria-disabled and tabindex -1, and a click does nothing", () => {
    const onChange = vi.fn();
    render(<Select disabledB onChange={onChange} />);
    expect(radio("B").getAttribute("aria-disabled")).toBe("true");
    expect(radio("B").getAttribute("tabindex")).toBe("-1");
    fireEvent.click(radio("B"));
    expect(onChange).not.toHaveBeenCalled();
    radio("A").focus();
    fireEvent.keyDown(radio("A"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(radio("C"));
  });

  it("CMP-78@ui-base FR 2: a click on the chosen card clears the choice only when the group is clearable", () => {
    const { unmount } = render(<Select initial="a" />);
    fireEvent.click(radio("A"));
    expect(radio("A").getAttribute("aria-checked")).toBe("true");
    unmount();
    render(<Select initial="a" clearable />);
    fireEvent.click(radio("A"));
    expect(radio("A").getAttribute("aria-checked")).toBe("false");
  });

  it("CMP-78@ui-base EC3: the arrows act among the cards shown (cards that come and go)", () => {
    function Shown({ show }: { show: string[] }) {
      return (
        <ChoiceGroup mode="select" label="g" value="b" onChange={() => undefined}>
          {show.map((v) => (
            <ChoiceCard key={v} value={v} aria-label={v}>
              {v}
            </ChoiceCard>
          ))}
        </ChoiceGroup>
      );
    }
    const { rerender } = render(<Shown show={["a", "b", "c"]} />);
    rerender(<Shown show={["x", "y"]} />);
    expect(screen.getAllByRole("radio").map((r) => r.getAttribute("tabindex"))).toEqual(["0", "-1"]);
  });
});

describe("CMP-78@ui-base ChoiceCard action mode", () => {
  it("CMP-78@ui-base AC6: a group of <button type=button> with a name; no radio role, no aria-checked; click calls onChoose once", () => {
    const onChoose = vi.fn();
    render(
      <ChoiceGroup mode="action" label="Шаблони">
        <ChoiceCard onChoose={onChoose}>Подорож</ChoiceCard>
        <ChoiceCard>Авто</ChoiceCard>
      </ChoiceGroup>,
    );
    expect(screen.getByRole("group", { name: "Шаблони" })).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    const b = screen.getByRole("button", { name: "Подорож" });
    expect(b.tagName).toBe("BUTTON");
    expect(b.getAttribute("type")).toBe("button");
    expect(b.hasAttribute("aria-checked")).toBe(false);
    fireEvent.click(b);
    expect(onChoose).toHaveBeenCalledTimes(1);
  });

  it("CMP-78@ui-base AC6: Enter and Space are native button activation: the keydown is not stopped", () => {
    render(
      <ChoiceGroup mode="action" label="Шаблони">
        <ChoiceCard>Подорож</ChoiceCard>
      </ChoiceGroup>,
    );
    const b = screen.getByRole("button", { name: "Подорож" });
    expect(fireEvent.keyDown(b, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(b, { key: " " })).toBe(true);
  });

  it("CMP-78@ui-base AC9: every card is a tab stop and the arrows do not move focus", () => {
    render(
      <ChoiceGroup mode="action" label="Шаблони">
        <ChoiceCard>Один</ChoiceCard>
        <ChoiceCard>Два</ChoiceCard>
        <ChoiceCard>Три</ChoiceCard>
      </ChoiceGroup>,
    );
    const cards = screen.getAllByRole("button");
    expect(cards.every((c) => c.getAttribute("tabindex") === null)).toBe(true);
    cards[0]!.focus();
    expect(fireEvent.keyDown(cards[0]!, { key: "ArrowRight" })).toBe(true);
    expect(document.activeElement).toBe(cards[0]);
  });

  it("CMP-78@ui-base EC2: a disabled action card is a disabled button", () => {
    const onChoose = vi.fn();
    render(
      <ChoiceGroup mode="action" label="g">
        <ChoiceCard disabled onChoose={onChoose}>
          Закрита
        </ChoiceCard>
      </ChoiceGroup>,
    );
    const b = screen.getByRole("button", { name: "Закрита" }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    fireEvent.click(b);
    expect(onChoose).not.toHaveBeenCalled();
  });
});
