import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { useState } from "react";
import { colors, cssDeclarations, layout } from "../tokens/index.ts";
import { Tabs, type TabItem } from "./Tabs.tsx";

const stylesheet = (name: string) =>
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), `../styles/${name}.css`), "utf8");
const rule = (css: string, selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";
/** The light value of a token in design v1 (the @accounts view): its `[data-design="v1"]` root rule, else `:root`. */
const light = (name: string) => {
  const all = cssDeclarations(stylesheet("tokens")).filter((d) => d.property === `--ws-${name}`);
  return (all.find((d) => d.selector.startsWith(':root[data-design="v1"]:not(')) ?? all[0])?.value;
};

const TABS: TabItem[] = [
  { id: "overview", label: "Огляд" },
  { id: "documents", label: "Документи", count: 4 },
  { id: "history", label: "Історія", disabled: true, disabledReason: "Історії ще немає" },
  { id: "notes", label: "Нотатки" },
];

function Harness({ onSelect }: { onSelect?: (id: string) => void }) {
  const [selected, setSelected] = useState("documents");
  return (
    <Tabs
      label="Актив"
      tabs={TABS}
      selected={selected}
      onSelect={(id) => {
        onSelect?.(id);
        setSelected(id);
      }}
      panelId="p"
    >
      <p>Вміст</p>
    </Tabs>
  );
}

describe("Tabs: the «Вкладки картки» variant (CMP-11@accounts)", () => {
  it("CMP-11@accounts AC2: the active tab has a 3 px 0B2545 underline and weight 600; the others have none, so colour is not the only sign", () => {
    render(<Harness />);
    expect(screen.getByRole("tab", { selected: true }).textContent).toContain("Документи");
    const css = stylesheet("components");
    const active = rule(css, '.ws-tab[aria-selected="true"]');
    expect(active).toContain("border-bottom-color: var(--ws-brand);");
    expect(active).toContain("font-weight: 600;");
    const base = rule(css, ".ws-tab");
    expect(base).toContain("border-bottom: 3px solid transparent;");
    expect(base).toContain("font-weight: 500;");
    expect(light("brand")).toBe(colors.brand.light); // value: tokens/tokens.test.ts
    expect(rule(css, ".ws-tabs")).toContain("border-bottom: 1px solid var(--ws-line);");
  });

  it("CMP-11@accounts AC3: a tab «Документи» with 4 documents shows the pill «4» after the label and is named «Документи, 4»", () => {
    const { container } = render(<Harness />);
    const tab = screen.getByRole("tab", { name: "Документи, 4" });
    const pill = tab.querySelector(".ws-tab__count");
    expect(pill?.textContent).toBe("4");
    expect(tab.textContent).toBe("Документи4");
    expect(container.querySelectorAll(".ws-tab__count")).toHaveLength(1);
    const css = rule(stylesheet("components"), ".ws-tab__count");
    expect(css).toContain("border-radius: var(--ws-radius-pill);");
    expect(css).toContain("background: var(--ws-surface-300);");
    expect(css).toContain("font-variant-numeric: tabular-nums;");
  });

  it("CMP-11@accounts AC4: a disabled tab ignores a click and the keys, is grey 8A8F99 with a not-allowed cursor and a reason in its tooltip", () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    const disabled = screen.getByRole("tab", { name: "Історія" });
    expect(disabled.getAttribute("aria-disabled")).toBe("true");
    expect(disabled.getAttribute("title")).toBe("Історії ще немає");
    fireEvent.click(disabled);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { selected: true }).textContent).toContain("Документи");
    const css = rule(
      stylesheet("components"),
      '.ws-tab[aria-disabled="true"],\n.ws-tab[aria-disabled="true"]:hover',
    );
    expect(css).toContain("color: var(--ws-disabled-ink);");
    expect(css).toContain("cursor: not-allowed;");
    expect(light("disabled-ink")).toBe(colors["disabled-ink"].light); // value: tokens/tokens.test.ts
  });

  it("CMP-11@accounts AC1: → focuses the next enabled tab (skipping the disabled one) and selects it; ← wraps; Home and End jump", () => {
    render(<Harness />);
    const docs = screen.getByRole("tab", { name: "Документи, 4" });
    fireEvent.keyDown(docs, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Нотатки");
    expect(document.activeElement?.textContent).toBe("Нотатки");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Огляд");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Нотатки");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Огляд");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Нотатки");
  });

  it("CMP-11@accounts roles: a named tablist, only the selected tab in the Tab order, a labelled panel", () => {
    render(<Harness />);
    expect(screen.getByRole("tablist", { name: "Актив" })).toBeTruthy();
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("tabindex"))).toEqual([
      "-1",
      "0",
      "-1",
      "-1",
    ]);
    const panel = screen.getByRole("tabpanel", { name: "Документи, 4" });
    expect(panel.textContent).toBe("Вміст");
    expect(screen.getByRole("tab", { selected: true }).getAttribute("aria-controls")).toBe(panel.id);
  });

  it("CMP-11@accounts states: hover changes only the text colour; focus is the 3 px focus ring inside the tab; the tab is 44 px tall", () => {
    const css = stylesheet("components");
    expect(rule(css, ".ws-tab:hover")).toBe("\n  color: var(--ws-ink);\n");
    const focus = rule(css, ".ws-tab:focus-visible");
    expect(focus).toContain("outline: var(--ws-focus-ring-width) solid var(--ws-focus-ring-color);");
    expect(focus).toContain("outline-offset: calc(var(--ws-focus-ring-width) * -1);");
    expect(rule(css, ".ws-tab")).toContain("min-height: var(--ws-touch-target);");
    expect(light("touch-target")).toBe(`${layout["touch-target"]}px`);
    expect(light("focus-ring-width")).toBe(`${layout["focus-ring-width"]}px`); // 44, 3: tokens/tokens.test.ts
  });
});
