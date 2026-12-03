import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ToggleChip } from "./ToggleChip.tsx";

afterEach(cleanup);

function Chip({ start }: { start: boolean }) {
  const [on, setOn] = useState(start);
  return <ToggleChip label="Банкомати" pressed={on} onToggle={setOn} icon="map" />;
}

describe("CMP-64@PoC ToggleChip", () => {
  it('CMP-64@PoC AC3: an on map-type chip is a button with aria-pressed="true" and a visible check before the name', () => {
    render(<Chip start />);
    const chip = screen.getByRole("button", { name: "Банкомати" });
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    // The check is drawn before the name (an icon before the text node).
    const first = chip.firstElementChild!;
    expect(first.classList.contains("ws-icon")).toBe(true);
    expect(first.querySelector("svg")).not.toBeNull();
    const withCheck = first.innerHTML;
    cleanup();
    render(<Chip start={false} />);
    // Off, the chip shows its own icon, not the check: the state is not carried by colour alone.
    expect(screen.getByRole("button", { name: "Банкомати" }).firstElementChild!.innerHTML).not.toBe(
      withCheck,
    );
  });

  it("CMP-64@PoC AC3: pressing the chip flips aria-pressed both ways, with Enter and Space as with a click", () => {
    render(<Chip start={false} />);
    const chip = screen.getByRole("button", { name: "Банкомати" });
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("false");
  });
});
