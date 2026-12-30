import { cleanup, render, screen } from "@testing-library/react";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { MoreActions, RowActions } from "../shell/MoreActions.tsx";
import { ListRowTemplate } from "../templates/ListRowTemplate.tsx";
import { Icon } from "./Icon.tsx";
import { IconButton } from "./IconButton.tsx";

afterEach(cleanup);

// Three actions: from three they are «…» (CMP-61 AC11).
const items = [
  { id: "c", label: "Перейменувати", icon: "edit" as const },
  { id: "a", label: "Дублювати", icon: "note" as const },
  { id: "b", label: "Видалити", icon: "trash" as const, danger: true },
];

describe("DS-12@poc FR 6: the «…» of a row (register 2026-12-07-04, board RuleIcons)", () => {
  it("DS-12@poc FR 6: a row has one «…» button, 16 px in a 32 px button, with the name and tooltip «Ще дії»; no edit pencil (owner decision 2026-12-10)", () => {
    const { container } = render(<RowActions items={items} />);
    const more = screen.getByRole("button", { name: "Ще дії" });
    expect(more.getAttribute("title")).toBe("Ще дії");
    expect(more.className).toContain("ws-icon-button");
    expect(more.querySelector(".ws-icon")?.getAttribute("data-size")).toBe("16");
    expect(container.querySelectorAll("button")).toHaveLength(1);
  });

  it("DS-12@poc FR 6: the «…» of a row sits in a reveal wrapper, and it is the only button of the row — no pencil, in a list row or a table row", () => {
    render(<RowActions items={items} />);
    expect(screen.getByRole("button", { name: "Ще дії" }).closest(".ws-row-actions--reveal")).not.toBeNull();
    cleanup();
    const { container } = render(
      <HideAmountsProvider>
        <ListRowTemplate title="Кафе" href="#/cafe" actions={items} />
      </HideAmountsProvider>,
    );
    expect(container.querySelectorAll(".ws-list-row-template__actions button")).toHaveLength(1);
    expect(container.querySelector('[aria-label="Редагувати"]')).toBeNull();
  });

  it("DS-12@poc FR 6: the hidden «…» stays in the keyboard order and keeps its name (icon-only button keeps tooltip and aria-label)", () => {
    render(
      <HideAmountsProvider>
        <ListRowTemplate title="Кафе" href="#/cafe" actions={items} />
      </HideAmountsProvider>,
    );
    const more = screen.getByRole("button", { name: "Ще дії" });
    expect(more.tabIndex).not.toBe(-1);
    expect(more.getAttribute("aria-hidden")).toBeNull();
  });

  it("DS-12@poc FR 6: the «…» in a page heading (MoreActions) is not hidden", () => {
    const { container } = render(<MoreActions items={items} />);
    expect(container.querySelector(".ws-row-actions--reveal")).toBeNull();
  });
});

describe("DS-12@poc FR 3: icon size by role", () => {
  it("DS-12@poc FR 3: an icon-only button holds a 16 px icon; navigation (20) and empty-state (40) sizes stay available", () => {
    const { container } = render(<IconButton icon="close" label="Закрити" />);
    expect(container.querySelector(".ws-icon")?.getAttribute("data-size")).toBe("16");
    cleanup();
    for (const size of [16, 20, 24, 32, 40] as const) {
      const { container: c } = render(<Icon name="home" size={size} />);
      expect(c.querySelector("svg")?.getAttribute("width")).toBe(String(size));
      cleanup();
    }
  });
});
