import { act, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { FitAmount } from "./FitAmount.tsx";

const norm = (s: string | null) => (s ?? "").replace(/&nbsp;|\u00A0|\u202F/g, " ");

function wrap(ui: ReactNode, hidden = false) {
  return (
    <I18nProvider>
      <HideAmountsProvider initialHidden={hidden}>{ui}</HideAmountsProvider>
    </I18nProvider>
  );
}

describe("FitAmount (CMP-07)", () => {
  it("shows a new value immediately after the value changes", () => {
    const { container, rerender } = render(wrap(<FitAmount value="€ 1,00" compact={null} />));
    expect(norm(container.textContent)).toContain("€ 1,00");
    rerender(wrap(<FitAmount value="€ 2,00" compact={null} />));
    expect(norm(container.textContent)).toContain("€ 2,00");
    expect(norm(container.textContent)).not.toContain("€ 1,00");
  });

  it("does not put the real value in the DOM while amounts are hidden", () => {
    const { container } = render(wrap(<FitAmount value="48 250,40 €" compact="48,25 тис. €" />, true));
    expect(norm(container.innerHTML)).not.toContain("48 250");
    expect(norm(container.innerHTML)).not.toContain("48,25");
  });
});

describe("FitAmount and a web font that arrives late (DS-05@poc FR 3)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, "fonts");
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  });

  /** A box of 100 px; a character is `glyph.width` px wide, as the font in use draws it. */
  function layout() {
    const glyph = { width: 5 };
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 100 });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const scale = parseFloat((this as HTMLElement).style.fontSize || "1");
      return { width: (this.textContent?.length ?? 0) * glyph.width * scale } as DOMRect;
    });
    const fonts = Object.assign(new EventTarget(), { ready: new Promise<void>(() => {}) });
    Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
    return { glyph, fonts };
  }

  const shown = (root: HTMLElement) =>
    norm(root.querySelector(".ws-amount:not(.ws-amount-fit__probe)")!.textContent);

  it("measures again when fonts finish loading, though the box kept its size", () => {
    const { glyph, fonts } = layout();
    const { container, unmount } = render(wrap(<FitAmount value="412 380,55 €" compact="412 тис. €" />));
    expect(shown(container)).toBe("412 380,55 €");
    glyph.width = 12;
    act(() => {
      fonts.dispatchEvent(new Event("loadingdone"));
    });
    expect(shown(container)).toBe("412 тис. €");
    const removed = vi.spyOn(fonts, "removeEventListener");
    unmount();
    expect(removed).toHaveBeenCalledWith("loadingdone", expect.any(Function));
  });

  it("measures again when document.fonts is ready", async () => {
    const { glyph, fonts } = layout();
    let ready = () => {};
    fonts.ready = new Promise<void>((done) => (ready = done));
    const { container } = render(wrap(<FitAmount value="412 380,55 €" compact="412 тис. €" />));
    glyph.width = 12;
    await act(async () => {
      ready();
      await fonts.ready;
    });
    expect(shown(container)).toBe("412 тис. €");
  });
});
