import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { colors, contrastRatio, layout, radii, space } from "../tokens/index.ts";
import { Segmented } from "./Segmented.tsx";

/**
 * CMP-12@PoC «Сегментований перемикач»: the criteria of docs/requirements/cmp/CMP-12.poc.md, named by their
 * number. AC2: the arrow move itself is the browser's native radio behaviour (jsdom has none), so the test
 * checks what makes it work: one named radio group, one chosen segment, the chosen state in the accessibility tree.
 */
const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
  "utf8",
);
const rule = (selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";

const VIEWS = [
  { value: "merchants", label: "Мерчанти" },
  { value: "single", label: "По одній" },
];
const KINDS = [
  { value: "out", label: "Списання" },
  { value: "in", label: "Надходження" },
  { value: "transfer", label: "Переказ" },
];

function Queue() {
  const [view, setView] = useState("merchants");
  return (
    <>
      <Segmented legend="Вигляд черги" options={VIEWS} value={view} onChange={setView} />
      <p data-testid="queue">{view === "single" ? "Транзакції по одній" : "Черга за мерчантами"}</p>
    </>
  );
}

describe("CMP-12@PoC Segmented", () => {
  it("CMP-12@PoC AC1: choosing «По одній» over the queue «До розбору» shows the transactions one by one at once", () => {
    render(<Queue />);
    expect(screen.getByTestId("queue").textContent).toBe("Черга за мерчантами");
    fireEvent.click(screen.getByRole("radio", { name: "По одній" }));
    expect(screen.getByTestId("queue").textContent).toBe("Транзакції по одній");
    expect((screen.getByRole("radio", { name: "По одній" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: "Мерчанти" }) as HTMLInputElement).checked).toBe(false);
  });

  it("the segments of the switch are the radios of one named group, exactly one chosen — so → moves the choice to the next segment and the reader says «вибрано» (the arrows themselves are the browser's)", () => {
    render(<Segmented legend="Тип" options={KINDS} value="out" onChange={() => {}} />);
    expect(screen.getByRole("group", { name: "Тип" })).toBeTruthy();
    const radios = screen.getAllByRole<HTMLInputElement>("radio");
    expect(radios.map((r) => r.type)).toEqual(["radio", "radio", "radio"]);
    expect(new Set(radios.map((r) => r.name)).size).toBe(1);
    expect(radios[0]!.name).not.toBe("");
    expect(radios.map((r) => r.checked)).toEqual([true, false, false]);
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("CMP-12@PoC AC3: a switch of three options is as wide as its segments, never the width of an 800 px container", () => {
    const options = rule(".ws-segmented-options");
    expect(options).toMatch(/width:\s*fit-content/);
    expect(options).not.toMatch(/(?<!max-)width:\s*100%/);
    expect(options).toMatch(/max-width:\s*100%/);
  });

  it("CMP-12@PoC AC5: «Списання» chosen — a grey track of radius 8, a raised white tile 32 px high with weight 600 ink, the others in ink-muted, a hit area of 44 px", () => {
    const { container } = render(<Segmented legend="Тип" options={KINDS} value="out" onChange={() => {}} />);
    const chosen = container.querySelectorAll<HTMLInputElement>("input")[0]!;
    expect(chosen.checked).toBe(true);
    // The track: surface-300, radius-md (8 px), no border.
    const track = rule(".ws-segmented-options");
    expect(track).toContain("background: var(--ws-surface-300);");
    expect(track).toContain("border-radius: var(--ws-radius-md);");
    expect(track).not.toMatch(/border:\s*[1-9]/);
    expect(radii["radius-md"]).toBe(8);
    // A segment is 32 px visible; the chosen one is the raised surface-200 tile in ink, weight 600.
    expect(rule(".ws-segmented-option")).toContain("min-height: var(--ws-space-6);");
    expect(rule(".ws-segmented-option")).toContain("color: var(--ws-ink-muted);");
    expect(space["space-6"]).toBe(32);
    const active = rule(".ws-segmented-option:has(input:checked)");
    expect(active).toContain("background: var(--ws-surface-200);");
    expect(active).toContain("box-shadow: var(--ws-shadow-raised);");
    expect(active).toContain("color: var(--ws-ink);");
    expect(active).toContain("font-weight: 600;");
    // The native radio grows the hit area from 32 to the 44 px touch target.
    expect(rule(".ws-segmented-option input")).toContain(
      "inset-block: calc((var(--ws-touch-target) - var(--ws-space-6)) / -2);",
    );
    expect(layout["touch-target"]).toBe(44);
  });
});

describe("CMP-12@PoC Segmented: the group in the accessibility tree and the quiet variant", () => {
  const PERIODS = [
    { value: "1m", label: "1М" },
    { value: "3m", label: "3М" },
    { value: "1y", label: "1Р" },
    { value: "all", label: "Усе" },
  ];
  const tokens = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../styles/tokens.css"),
    "utf8",
  );
  const light = (name: string) => tokens.match(new RegExp(`--ws-${name}:\\s*(#[0-9A-Fa-f]{6})`))?.[1];

  it("CMP-12@PoC AC2: the segments are the radios of one named group with one chosen; → moves the choice to the next segment, which the reader announces as chosen", () => {
    function Kinds() {
      const [v, setV] = useState("out");
      return <Segmented legend="Тип" options={KINDS} value={v} onChange={setV} radiogroup />;
    }
    render(<Kinds />);
    const radios = screen.getAllByRole<HTMLInputElement>("radio");
    expect(new Set(radios.map((r) => r.name)).size).toBe(1);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    // What → does in a browser on a native radio group: the next radio is chosen and fires `change`.
    fireEvent.click(radios[1]!);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(radios.filter((r) => r.checked)).toHaveLength(1);
  });

  it("CMP-12@PoC AC4: the chart period switch is the `quiet` variant of the same component with «1М», «3М», «1Р», «Усе»", () => {
    const { container } = render(
      <Segmented legend="Період" options={PERIODS} value="3m" onChange={() => {}} variant="quiet" />,
    );
    expect(container.querySelector(".ws-segmented")!.getAttribute("data-variant")).toBe("quiet");
    expect(screen.getAllByRole("radio").map((r) => r.closest("label")!.textContent)).toEqual([
      "1М",
      "3М",
      "1Р",
      "Усе",
    ]);
    expect(rule('.ws-segmented[data-variant="quiet"] .ws-segmented-options')).toBeTruthy();
  });

  it("CMP-12@PoC AC6: «3М» chosen — no track, no frame, «3М» on F1F1EF in weight 600, the others ink-muted; a `radiogroup` with `role=radio` and `aria-checked`", () => {
    render(<Segmented legend="Період" options={PERIODS} value="3m" onChange={() => {}} variant="quiet" />);
    expect(screen.getByRole("radiogroup", { name: "Період" })).toBeTruthy();
    const three = screen.getByRole("radio", { name: "3М" });
    expect(three.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "1М" }).getAttribute("aria-checked")).toBe("false");
    const track = rule('.ws-segmented[data-variant="quiet"] .ws-segmented-options');
    expect(track).toContain("background: transparent;");
    expect(track).not.toMatch(/border:\s*[1-9]/);
    expect(track).not.toMatch(/box-shadow/);
    const chosen = rule('.ws-segmented[data-variant="quiet"] .ws-segmented-option:has(input:checked)');
    expect(chosen).toContain("background: var(--ws-surface-300);");
    expect(light("surface-300")).toBe("#F1F1EF");
    // Weight 600 and the ink-muted of the others come from the base segment rules the variant keeps.
    expect(rule(".ws-segmented-option:has(input:checked)")).toContain("font-weight: 600;");
    expect(rule(".ws-segmented-option")).toContain("color: var(--ws-ink-muted);");
    expect(light("ink-muted")).toBe("#566174");
  });

  it("CMP-12@PoC AC7: the chosen quiet segment has a 2 px underline in brand 0B2545 (light) or EBDFC6 (dark), at least 3 : 1 to the card", () => {
    const chosen = rule('.ws-segmented[data-variant="quiet"] .ws-segmented-option:has(input:checked)');
    expect(chosen).toContain("box-shadow: inset 0 calc(var(--ws-space-1) / -2) 0 var(--ws-brand);");
    expect(space["space-1"] / 2).toBe(2);
    expect(colors.brand.light.toUpperCase()).toBe("#0B2545");
    expect(colors.brand.dark.toUpperCase()).toBe("#EBDFC6");
    for (const theme of ["light", "dark"] as const) {
      expect(contrastRatio(colors.brand[theme], colors["surface-200"][theme])).toBeGreaterThanOrEqual(3);
    }
  });

  it("CMP-12@PoC AC8: the «З порівнянням / Рік: план і факт» switch is a `radiogroup` of two `radio`, not a `tablist`", () => {
    render(
      <Segmented
        legend="Вигляд таблиці"
        options={[
          { value: "cmp", label: "З порівнянням" },
          { value: "year", label: "Рік: план і факт" },
        ]}
        value="cmp"
        onChange={() => {}}
        radiogroup
      />,
    );
    expect(screen.getByRole("radiogroup", { name: "Вигляд таблиці" })).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
  });
});
