import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { WizardBar } from "../wizard/WizardBar.tsx";
import { ACTION_BAR_MIN_WINDOW, ActionBar } from "./ActionBar.tsx";

const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");
const block = (selector: string) =>
  css.match(
    new RegExp(`(?:^|\\})\\s*${selector.replace(/[.[\]()*+?^$|:>"=-]/g, "\\$&")}\\s*\\{([^{}]*)\\}`),
  )?.[1] ?? "";

/** A length as the stylesheet and the root variables write it. */
const px = (n: number) => `${n}px`;

const root = () => document.documentElement.style;
const height = () => root().getPropertyValue("--ws-action-bar-height");
const clearance = () => root().getPropertyValue("--ws-action-bar-clearance");

/** jsdom lays nothing out: every action bar reports the box set here (by its text, else the default). */
let boxes: Record<string, { top: number; bottom: number }> = {};
const observers: { callback: () => void; disconnected: boolean }[] = [];

beforeEach(() => {
  boxes = {};
  observers.length = 0;
  vi.stubGlobal("innerHeight", 800);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const box = this.classList.contains("ws-action-bar")
      ? (boxes[this.textContent ?? ""] ?? { top: 728, bottom: 800 })
      : { top: 0, bottom: 0 };
    return { ...box, height: box.bottom - box.top } as DOMRect;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      entry: { callback: () => void; disconnected: boolean };
      constructor(callback: () => void) {
        this.entry = { callback, disconnected: false };
        observers.push(this.entry);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        this.entry.disconnected = true;
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DS-14@accounts FR 12: the pinned action bar", () => {
  it("DS-14@accounts FR 12: the bar is pinned to the bottom edge, in the flow, opaque, with a top line, on the sticky layer", () => {
    const rule = block(".ws-action-bar");
    expect(rule).toContain("position: sticky;");
    expect(rule).toContain("inset-block-end: 0;");
    expect(rule).toContain("z-index: var(--ws-layer-sticky);");
    expect(rule).toContain(`border-block-start: ${px(1)} solid var(--ws-line);`);
    expect(rule).toContain("background: var(--ws-surface-100);");
  });

  it("DS-14@accounts FR 12: in a window lower than 320 px the bar is not pinned (WCAG 1.4.10)", () => {
    const below = px(ACTION_BAR_MIN_WINDOW - 0.02).replace(".", "\\.");
    expect(css).toMatch(
      new RegExp(`@media \\(max-height: ${below}\\)\\s*\\{\\s*\\.ws-action-bar\\s*\\{\\s*position: static;`),
    );
  });

  it("DS-14@accounts FR 12: on paper the bar is not pinned, so it covers no row", () => {
    expect(css).toMatch(/@media print\s*\{\s*\.ws-action-bar\s*\{\s*position: static;/);
  });

  it("DS-14@accounts FR 12: the page scrolls with a bottom offset of the bar's height, so a focused element is not under it", () => {
    expect(block("html")).toContain("scroll-padding-block-end: var(--ws-action-bar-height, 0px);");
    render(<ActionBar>a</ActionBar>);
    expect(height()).toBe(px(72));
  });

  it("SCR-02 «Майстер»: the wizard bar stands in the shared pinned bar", () => {
    const { getByRole } = render(
      <I18nProvider initialLocale="uk">
        <WizardBar status="" primary={{ label: "Далі", onClick: () => {} }} />
      </I18nProvider>,
    );
    expect(getByRole("group", { name: "Дії майстра" }).parentElement?.className).toBe("ws-action-bar");
    expect(height()).toBe(px(72));
  });

  it("SCR-02 «Майстер»: in a narrow window the status line is above and «Назад» shares a row with the actions, by CSS order only", () => {
    const narrow = css.slice(css.indexOf("@media (max-width: 40rem)"));
    expect(narrow).toMatch(/\.ws-wizard-bar-status\s*\{\s*flex-basis: 100%;\s*order: -1;/);
    expect(narrow).toMatch(/\.ws-wizard-bar-reason\s*\{\s*flex-basis: 100%;\s*order: 1;/);
    expect(narrow).toContain("padding-block: var(--ws-space-2);");
  });

  it("SCR-02 «Майстер»: toasts stand above the bar, so they do not cover its buttons", () => {
    for (const toast of [".ws-toast", ".ws-toast-stack"])
      expect(block(toast)).toContain(
        "inset-block-end: calc(var(--ws-space-5) + var(--ws-action-bar-clearance, 0px));",
      );
    // Pinned, then at its own place a little above the edge (scrolled to the end): the toast clears its top.
    render(<ActionBar>a</ActionBar>);
    expect(clearance()).toBe(px(72));
    boxes["a"] = { top: 668, bottom: 740 };
    act(() => void window.dispatchEvent(new Event("scroll")));
    expect(clearance()).toBe(px(132));
    // Under short content, high in the window, or not yet on screen: the toast keeps its own place.
    for (const box of [
      { top: 228, bottom: 300 },
      { top: 900, bottom: 972 },
    ]) {
      boxes["a"] = box;
      act(() => void window.dispatchEvent(new Event("resize")));
      expect(clearance()).toBe("");
    }
  });

  it("DS-14@accounts FR 12: a low window adds no scroll offset, while the toast still clears the bar in the flow", () => {
    vi.stubGlobal("innerHeight", 300);
    boxes["a"] = { top: 228, bottom: 300 };
    render(<ActionBar>a</ActionBar>);
    expect(height()).toBe("");
    expect(clearance()).toBe(px(72));
  });

  it("DS-14@accounts FR 12: two bars at once give the larger values, and the variables go with the last bar", () => {
    boxes["a"] = { top: 750, bottom: 800 };
    boxes["b"] = { top: 700, bottom: 800 };
    const two = render(
      <>
        <ActionBar>a</ActionBar>
        <ActionBar>b</ActionBar>
      </>,
    );
    expect(height()).toBe(px(100));
    two.rerender(
      <>
        <ActionBar>a</ActionBar>
      </>,
    );
    expect(height()).toBe(px(50));
    expect(observers[0]!.disconnected).toBe(false);
    two.unmount();
    expect(height()).toBe("");
    expect(clearance()).toBe("");
    expect(observers[0]!.disconnected).toBe(true);
  });

  it("DS-14@accounts FR 12: a bar that grows is measured again", () => {
    render(<ActionBar>a</ActionBar>);
    boxes["a"] = { top: 678, bottom: 800 };
    act(() => observers[0]!.callback());
    expect(height()).toBe(px(122));
  });

  it("DS-14@accounts FR 12: without ResizeObserver the bar still works and follows the window", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const bar = render(<ActionBar>a</ActionBar>);
    expect(height()).toBe(px(72));
    boxes["a"] = { top: 700, bottom: 800 };
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(height()).toBe(px(100));
    bar.unmount();
    expect(height()).toBe("");
  });
});
