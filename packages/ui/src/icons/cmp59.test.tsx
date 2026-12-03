import { cleanup, fireEvent, render } from "@testing-library/react";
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
});
