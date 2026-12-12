import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { PillTabs, type PillTab } from "./PillTabs.tsx";

afterEach(cleanup);

const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
  "utf8",
);
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

const TABS: PillTab[] = [
  { id: "all", label: "Усі", count: 8 },
  { id: "property", label: "Нерухомість", count: 3 },
  { id: "vehicle", label: "Транспорт", count: 5 },
  { id: "art", label: "Мистецтво", count: 0, disabled: true },
];

function Harness({ loading = false }: { loading?: boolean }) {
  const [id, setId] = useState("all");
  return (
    <I18nProvider>
      <PillTabs label="Тип активу" tabs={TABS} selected={id} onSelect={setId} loading={loading}>
        <p>Список: {id}</p>
      </PillTabs>
    </I18nProvider>
  );
}

describe("CMP-65@main-flows PillTabs", () => {
  it("CMP-65@main-flows AC1: «Усі» and the types are pills of a named tablist, «Усі» selected, in surface-300 with brand text 600 and no frame", () => {
    render(<Harness />);
    expect(screen.getByRole("tablist", { name: "Тип активу" })).toBeTruthy();
    expect(screen.getAllByRole("tab").length).toBe(4);
    expect(screen.getByRole("tab", { name: "Усі, 8" }).getAttribute("aria-selected")).toBe("true");
    const selected = rule('.ws-pill-tab[aria-selected="true"]');
    expect(selected).toMatch(/background:\s*var\(--ws-surface-300\)/);
    expect(selected).toMatch(/color:\s*var\(--ws-brand\)/);
    expect(selected).toMatch(/font-weight:\s*600/);
    expect(rule(".ws-pill-tab")).toMatch(/border:\s*0/);
  });

  it("CMP-65@main-flows AC2: → selects the next type and the list is filtered; Home and End go to the first and the last enabled", () => {
    render(<Harness />);
    const all = screen.getByRole("tab", { name: "Усі, 8" });
    all.focus();
    fireEvent.keyDown(all, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Нерухомість, 3" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Нерухомість, 3" }));
    expect(screen.getByRole("tabpanel").textContent).toBe("Список: property");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(screen.getByRole("tab", { name: "Транспорт, 5" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Усі, 8" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Транспорт, 5" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(screen.getByRole("tab", { name: "Усі, 8" }).getAttribute("aria-selected")).toBe("true");
  });

  it("CMP-65@main-flows AC3: the count is the real number and part of the name («Нерухомість, 3»); the tabpanel is named by the selected pill", () => {
    render(<Harness />);
    expect(screen.getByRole("tab", { name: "Нерухомість, 3" }).textContent).toContain("3");
    expect(screen.getByRole("tabpanel", { name: "Усі, 8" })).toBeTruthy();
    expect(rule(".ws-pill-count")).toMatch(/font-size:\s*var\(--ws-text-subline-size\)/);
    expect(rule(".ws-pill-count")).toMatch(/line-height:\s*var\(--ws-text-subline-line\)/);
  });

  it("CMP-65@main-flows AC4: a pill is 36 px high and its hit area 44 px (4 px above and below)", () => {
    expect(rule(".ws-pill-tab")).toMatch(
      /min-block-size:\s*calc\(var\(--ws-space-6\) \+ var\(--ws-space-1\)\)/,
    );
    expect(rule(".ws-pill-tab::after")).toMatch(
      /inset-block:\s*calc\(\(var\(--ws-touch-target\) - var\(--ws-space-6\) - var\(--ws-space-1\)\) \/ -2\)/,
    );
    // A full pill from a token that U1 (ugly theme) swaps: twice the largest radius exceeds half of 36 px.
    expect(rule(".ws-pill-tab")).toMatch(/border-radius:\s*calc\(var\(--ws-radius-xl\) \* 2\)/);
    expect(rule(".ws-pill-tabs")).toMatch(/gap:\s*var\(--ws-space-2\)/);
  });

  it("CMP-65@main-flows AC5: a decision changed in a hidden group stays after another group and «Усі» (the pills only change what is shown)", () => {
    function Decisions() {
      const [id, setId] = useState("all");
      const [decisions, setDecisions] = useState<Record<string, string>>({ a: "merge", b: "merge" });
      const rows = [
        { key: "a", group: "g1" },
        { key: "b", group: "g2" },
      ].filter((r) => id === "all" || r.group === id);
      return (
        <I18nProvider>
          <PillTabs
            label="Групи"
            tabs={[
              { id: "all", label: "Усі" },
              { id: "g1", label: "Група 1" },
              { id: "g2", label: "Група 2" },
            ]}
            selected={id}
            onSelect={setId}
          >
            {rows.map((r) => (
              <button
                key={r.key}
                type="button"
                onClick={() => setDecisions({ ...decisions, [r.key]: "skip" })}
              >
                {r.key}: {decisions[r.key]}
              </button>
            ))}
          </PillTabs>
        </I18nProvider>
      );
    }
    render(<Decisions />);
    fireEvent.click(screen.getByRole("tab", { name: "Група 1" }));
    fireEvent.click(screen.getByRole("button", { name: "a: merge" }));
    fireEvent.click(screen.getByRole("tab", { name: "Група 2" }));
    expect(screen.queryByRole("button", { name: /^a:/ })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Усі" }));
    expect(screen.getByRole("button", { name: "a: skip" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "b: merge" })).toBeTruthy();
  });

  it("CMP-65@main-flows look: states — hover is ink on surface-100, focus is the 3 px ring with a 2 px offset, disabled is disabled-ink and skipped by the arrows", () => {
    expect(rule(".ws-pill-tab:hover:not(:disabled)")).toMatch(/background:\s*var\(--ws-surface-100\)/);
    expect(rule(".ws-pill-tab:hover:not(:disabled)")).toMatch(/color:\s*var\(--ws-ink\)/);
    const focus = rule(".ws-pill-tab:focus-visible");
    expect(focus).toMatch(/var\(--ws-focus-ring-width\) solid var\(--ws-focus-ring-color\)/);
    expect(focus).toMatch(/outline-offset:\s*var\(--ws-focus-ring-offset\)/);
    expect(rule(".ws-pill-tab:disabled")).toMatch(/color:\s*var\(--ws-disabled-ink\)/);
    render(<Harness />);
    const vehicle = screen.getByRole("tab", { name: "Транспорт, 5" });
    fireEvent.click(vehicle);
    fireEvent.keyDown(vehicle, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Усі, 8" }).getAttribute("aria-selected")).toBe("true");
  });

  it("CMP-65@main-flows look: while the filtered list loads the selected pill is already marked and the panel shows a skeleton", () => {
    render(<Harness loading />);
    expect(screen.getByRole("tab", { name: "Усі, 8" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").querySelector(".ws-skeleton")).not.toBeNull();
    expect(screen.queryByText(/Список/)).toBeNull();
  });

  it("CMP-65@main-flows look: the pills wrap onto more lines, there is no sideways scroll", () => {
    const row = rule(".ws-pill-tabs");
    expect(row).toMatch(/flex-wrap:\s*wrap/);
    expect(row).not.toMatch(/overflow/);
  });

  it("CMP-65@main-flows look: only the selected pill is in the Tab order (roving tabindex)", () => {
    render(<Harness />);
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("tabindex"))).toEqual([
      "0",
      "-1",
      "-1",
      "-1",
    ]);
  });
});
