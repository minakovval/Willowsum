import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { colors } from "../tokens/index.ts";
import { Badge, type BadgeTone } from "./Badge.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TONES: BadgeTone[] = ["positive", "negative", "attention", "info", "neutral"];
const text = (el: Element | null) => (el?.textContent ?? "").trim();

describe("CMP-18@poc Badge", () => {
  it("CMP-18@poc AC1: a failed connection shows the marker «✕» and the word «Помилка» in the colour `loss` (B23A3A, light)", () => {
    const { container } = render(<Badge tone="negative" label="Помилка" />);
    const badge = container.querySelector(".ws-badge")!;
    expect(text(badge)).toBe("✕Помилка");
    expect(badge.querySelector('[aria-hidden="true"]')!.textContent).toBe("✕");
    // The tone class paints `loss` (Badge.css.test.ts); the value is pinned in tokens/tokens.test.ts.
    expect(badge.classList.contains("ws-badge-negative")).toBe(true);
  });

  it("CMP-18@poc AC2: a stale valuation is the tone `attention` with the symbol «!» and the word «Оцінка застаріла»; its ink is 7A4505 on FBF3E8", () => {
    const { container } = render(<Badge tone="attention" label="Оцінка застаріла" />);
    const badge = container.querySelector(".ws-badge")!;
    expect(badge.getAttribute("data-tone")).toBe("attention");
    expect(text(badge)).toBe("!Оцінка застаріла");
    // The tone class paints on-warning on tint-warning (Badge.css.test.ts); values: tokens/tokens.test.ts.
    expect(badge.classList.contains("ws-badge-attention")).toBe(true);
  });

  it("CMP-18@poc AC3: in grayscale «Активне» and «Помилка» differ by the marker and the word, not by colour", () => {
    const { container } = render(
      <>
        <Badge tone="positive" label="Активне" />
        <Badge tone="negative" label="Помилка" />
      </>,
    );
    const [active, failed] = Array.from(container.querySelectorAll(".ws-badge")).map(text);
    expect(active).toBe("✓Активне");
    expect(failed).toBe("✕Помилка");
    expect(active![0]).not.toBe(failed![0]);
  });

  it("CMP-18@poc AC4: a label wider than the badge is cut and the tooltip shows its full text; a label that fits has no tooltip", () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    const cut = render(<Badge tone="info" label="Дуже довга назва статусу підключення" />);
    const label = cut.container.querySelector<HTMLElement>(".ws-badge-label")!;
    expect(label.classList.contains("ws-truncate")).toBe(true);
    fireEvent.focus(label);
    expect(screen.getByRole("tooltip").textContent).toBe("Дуже довга назва статусу підключення");
    cut.unmount();
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(50);
    const fits = render(<Badge tone="info" label="Активне" />);
    fireEvent.focus(fits.container.querySelector(".ws-badge-label")!);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("CMP-18@poc AC5: the amber E3A33B is not the ink or the ground of any tone", () => {
    // The accent value is pinned in tokens/tokens.test.ts; no tone colour is the accent.
    const amber = colors.accent.light.toUpperCase();
    for (const name of [
      "gain",
      "loss",
      "on-warning",
      "link",
      "ink-muted",
      "tint-positive",
      "tint-negative",
      "tint-warning",
      "tint-info",
      "surface-300",
    ] as const)
      expect(colors[name].light.toUpperCase(), name).not.toBe(amber);
  });

  it("CMP-18@poc AC6: every tone puts its symbol before the word; no badge is the word alone", () => {
    const symbols = new Set<string>();
    for (const tone of TONES) {
      const { container, unmount } = render(<Badge tone={tone} label="Слово" />);
      const [symbol, word] = Array.from(container.querySelector(".ws-badge")!.children);
      expect(symbol!.getAttribute("aria-hidden")).toBe("true");
      expect(symbol!.textContent, tone).toMatch(/\S/);
      expect(word!.textContent).toBe("Слово");
      symbols.add(symbol!.textContent!);
      unmount();
    }
    expect(symbols.size).toBe(TONES.length);
  });

  it("CMP-18@poc AC7: «Активне» is the tone `positive` («✓»), «Помилка» the tone `negative` («✕») — not `info` or `attention`", () => {
    const { container } = render(
      <>
        <Badge tone="positive" label="Активне" />
        <Badge tone="negative" label="Помилка" />
      </>,
    );
    const [active, failed] = Array.from(container.querySelectorAll<HTMLElement>(".ws-badge"));
    expect([active!.dataset.tone, text(active!)[0]]).toEqual(["positive", "✓"]);
    expect([failed!.dataset.tone, text(failed!)[0]]).toEqual(["negative", "✕"]);
    // The tone classes paint tint-positive and tint-negative (Badge.css.test.ts); values: tokens/tokens.test.ts.
    expect(active!.classList.contains("ws-badge-positive")).toBe(true);
    expect(failed!.classList.contains("ws-badge-negative")).toBe(true);
  });
});
