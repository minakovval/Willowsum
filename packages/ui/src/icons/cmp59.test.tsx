import { act, cleanup, fireEvent, queryAllByRole, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SlidersHorizontal } from "lucide";
import { I18nProvider } from "@willowsum/i18n";
import { MenuButton } from "../shell/MenuButton.tsx";
import { Icon } from "./Icon.tsx";
import { IconButton } from "./IconButton.tsx";

afterEach(cleanup);

describe("CMP-59@PoC IconButton", () => {
  it("CMP-59@PoC AC1: «Параметри» is the sliders icon, not «…»", () => {
    const { container } = render(<IconButton icon="options" label="Параметри" />);
    const more = render(<Icon name="more" size={20} inButton />);
    const svg = container.querySelector("svg")!;
    for (const [, attrs] of SlidersHorizontal) {
      const parts = Object.values(attrs as Record<string, string>).map(String);
      expect(parts.some((v) => svg.innerHTML.includes(v))).toBe(true);
    }
    expect(svg.querySelectorAll("line").length).toBe(
      SlidersHorizontal.filter(([tag]) => tag === "line").length,
    );
    expect(svg.innerHTML).not.toBe(more.container.querySelector("svg")!.innerHTML);
    expect(container.textContent).not.toMatch(/…|⋯|\.\.\./);
  });

  it('CMP-59@PoC AC3: a button that opens a menu reports aria-expanded="true" while the menu is open', () => {
    const { getByRole } = render(
      <I18nProvider>
        <MenuButton
          menuLabel="Параметри"
          ariaLabel="Параметри"
          title="Параметри"
          placement="down"
          className="ws-icon-button"
          items={[{ id: "a", label: "Пункт", icon: "eye", onSelect: () => {} }]}
        >
          <Icon name="options" size={20} inButton />
        </MenuButton>
      </I18nProvider>,
    );
    const button = getByRole("button", { name: "Параметри" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  /** The automatic accessibility check as a test: every button in the tree must have a non-empty accessible name. */
  const unnamedButtons = (root: HTMLElement) =>
    queryAllByRole(root, "button", { name: (name) => name.trim() === "" });

  it("CMP-59@PoC AC4: the automatic accessibility check does not pass an icon button without an accessible name", () => {
    // A bare icon-only button, as a developer might write it: the check finds it.
    const bare = render(
      <button type="button" className="ws-icon-button">
        <Icon name="options" size={20} inButton />
      </button>,
    );
    expect(unnamedButtons(bare.container)).toHaveLength(1);
    bare.unmount();

    // The component cannot be built without a name: the type requires `label` ...
    // @ts-expect-error a missing label is a type error
    const missing = <IconButton icon="options" />;
    expect(missing).toBeTruthy();

    // ... and with a name the same check passes, and the name is not the icon's.
    const named = render(<IconButton icon="options" label="Параметри" />);
    expect(unnamedButtons(named.container)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Параметри" })).toBeTruthy();
  });

  it("CMP-59@PoC AC6: a single-action icon button has its own action icon and its own tooltip on hover and focus, and Esc closes it", () => {
    const { container } = render(<IconButton icon="trash" label="Видалити" />);
    const button = screen.getByRole("button", { name: "Видалити" });
    const more = render(<Icon name="more" size={20} inButton />);
    expect(container.querySelector("svg")!.innerHTML).not.toBe(
      more.container.querySelector("svg")!.innerHTML,
    );
    expect(container.textContent).not.toMatch(/…|⋯|\.\.\./);
    expect(button.getAttribute("aria-haspopup")).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBeNull();

    const tooltip = () => document.getElementById(button.getAttribute("aria-describedby")!)!;
    fireEvent.mouseEnter(button);
    expect(tooltip().hidden).toBe(false);
    expect(tooltip().textContent).toBe("Видалити");
    fireEvent.mouseLeave(button);
    expect(tooltip().hidden).toBe(true);
    act(() => button.focus());
    expect(tooltip().hidden).toBe(false);
    expect(tooltip().textContent).toBe("Видалити");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(tooltip().hidden).toBe(true);
  });
});
