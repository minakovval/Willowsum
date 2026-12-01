import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { layout, radii, space } from "../tokens/index.ts";
import { Segmented } from "./Segmented.tsx";

/**
 * CMP-12@PoC «Сегментований перемикач»: the criteria of docs/requirements/cmp/CMP-12.poc.md, named by their
 * number. Not covered here: AC2 (the arrow move and «вибрано» need a real browser), AC4, AC6 and AC7 (the «тихий» variant: the component has none yet), AC8 (the group
 * is a native `fieldset`, role `group`, not `radiogroup`) — both listed in the PR body.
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
