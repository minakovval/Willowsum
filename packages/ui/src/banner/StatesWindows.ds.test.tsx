import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import type { ReactNode } from "react";
import { Skeleton } from "../skeleton/Skeleton.tsx";
import { PageLayoutSkeleton } from "../templates/PageLayout.tsx";
import { Toast } from "../toast/Toast.tsx";
import { ToastStack, type ToastEntry } from "../toast/ToastStack.tsx";
import { designTokens, motion } from "../tokens/index.ts";
import { placeTooltip, Tooltip } from "../tooltip/Tooltip.tsx";
import { Banner, BannerStack } from "./Banner.tsx";

/**
 * Release ds, row C5a: the behaviour of Banner, Toast, Tooltip and Skeleton in design v2 (the @ds slices of CMP-19,
 * 20, 22, 25), and that design v1 keeps its own. The look: StatesWindows.ds.css.test.ts. Synthetic texts.
 */
/** Outside the `v2()` wrapper an element is in design v1: the root asks for it (v2 is the default). */
beforeEach(() => document.documentElement.setAttribute("data-design", "v1"));
afterEach(() => {
  document.documentElement.removeAttribute("data-design");
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const v2 = (ui: ReactNode) => render(<div data-design="v2">{ui}</div>);
const close = "Закрити";
const later = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("CMP-19@ds Banner", () => {
  const glyph = (root: Element) => root.querySelector(".ws-banner-marker")!.innerHTML;

  it("CMP-19@ds FR3, FR6, AC1: an error is announced at once and carries the warning triangle, not the cross of v1", () => {
    const title = "Помилка: платіж не пройшов";
    const warning = v2(<Banner tone="warning" title="Увага" />).container;
    const triangle = glyph(warning);
    cleanup();
    const v2Error = v2(<Banner tone="error" title={title} action={{ label: "Оновити спосіб оплати" }} />);
    expect(screen.getByRole("alert").textContent).toContain("Помилка");
    expect(glyph(v2Error.container)).toBe(triangle);
    expect(screen.queryByRole("button", { name: close })).toBeNull();
    cleanup();
    expect(glyph(render(<Banner tone="error" title={title} />).container)).not.toBe(triangle);
  });

  it("CMP-19@ds FR5, AC2: three situations of one tone are one banner with the count", () => {
    v2(
      <BannerStack
        banners={[1, 2, 3].map((n) => ({ id: `c${n}`, tone: "warning" as const, title: `Банк ${n}` }))}
        mergedTitle={(n) => `${n} підключення потребують дії`}
      />,
    );
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("3 підключення потребують дії");
  });

  it("CMP-19@ds FR6, AC3: an `info` banner is announced politely", () => {
    v2(<Banner tone="info" title="Курси оновлено" />);
    expect(screen.getByRole("status")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("CMP-20@ds Toast", () => {
  const toast = (extra: Partial<ToastEntry> = {}) => ({
    text: "Ціль збережено",
    closeLabel: close,
    onDismiss: vi.fn(),
    ...extra,
  });

  it("CMP-20@ds FR5, AC1: in design v2 a success message goes after 5 s; in v1 after 8 s", () => {
    expect(designTokens("v2").motion["duration-toast"]).toBe(5000);
    vi.useFakeTimers();
    const two = toast();
    v2(<Toast {...two} />);
    later(4999);
    expect(two.onDismiss).not.toHaveBeenCalled();
    later(1);
    expect(two.onDismiss).toHaveBeenCalledTimes(1);
    const one = toast();
    render(<Toast {...one} />);
    later(motion["duration-toast"] - 1);
    expect(one.onDismiss).not.toHaveBeenCalled();
    later(1);
    expect(one.onDismiss).toHaveBeenCalledTimes(1);
  });

  it("CMP-20@ds FR5, AC2: the pointer over the message stops the timer", () => {
    vi.useFakeTimers();
    const props = toast();
    v2(<Toast {...props} />);
    later(3000);
    fireEvent.mouseEnter(screen.getByRole("status"));
    later(20000);
    expect(props.onDismiss).not.toHaveBeenCalled();
    fireEvent.mouseLeave(screen.getByRole("status"));
    later(1999);
    expect(props.onDismiss).not.toHaveBeenCalled();
    later(1);
    expect(props.onDismiss).toHaveBeenCalledTimes(1);
  });

  it("CMP-20@ds FR2, FR5, AC3: with «Відмінити» it stays 10 s and the action returns", () => {
    vi.useFakeTimers();
    const onAction = vi.fn();
    const props = toast({ text: "Транзакцію видалено", action: { label: "Відмінити", onAction } });
    v2(<Toast {...props} />);
    later(9999);
    expect(props.onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Відмінити" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    later(1);
    expect(props.onDismiss).toHaveBeenCalledTimes(1);
  });

  it("CMP-20@ds FR2: an error shows the triangle and another action its own symbol; v1 keeps the tone's marker", () => {
    const marker = (root: Element) => root.querySelector(".ws-toast-marker")!.innerHTML;
    const warning = marker(v2(<Toast {...toast({ icon: "warning" })} />).container);
    cleanup();
    expect(marker(v2(<Toast {...toast({ tone: "error" })} />).container)).toBe(warning);
    cleanup();
    expect(marker(render(<Toast {...toast({ icon: "warning" })} />).container)).not.toBe(warning);
  });

  it("CMP-20@ds FR4, AC4, AC11: a new success replaces the old one (and its «Відмінити») above an open error; at most two", () => {
    const entries: ToastEntry[] = [
      { id: "a", ...toast({ text: "Видалено", action: { label: "Відмінити", onAction: vi.fn() } }) },
      { id: "e", ...toast({ text: "Не збережено", tone: "error" }) },
      { id: "b", ...toast() },
    ];
    v2(<ToastStack toasts={entries} />);
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual([
      "Ціль збережено",
      "Не збережено",
    ]);
    expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
  });

  it("CMP-20@ds FR7, AC5, AC9: an error is a status, takes no focus and does not close by itself", () => {
    vi.useFakeTimers();
    const props = toast({ tone: "error" });
    v2(
      <>
        <input aria-label="Назва" />
        <Toast {...props} />
      </>,
    );
    screen.getByRole("textbox").focus();
    expect(screen.getByRole("status")).toBeDefined();
    later(60000);
    expect(props.onDismiss).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
  });
});

describe("CMP-25@ds Tooltip", () => {
  const view = { width: 1280, height: 800 };

  it("CMP-25@ds FR2, FR3, AC1: the arrow's centre (24 px + half of 10) stands under the element's middle, 8 px away", () => {
    const at = placeTooltip(
      { left: 600, top: 400, width: 40, bottom: 420 },
      { width: 200, height: 40 },
      view,
      true,
    );
    expect(at.left + 29).toBe(620);
    expect(at.arrow).toBe(24);
    expect(at.top).toBe(400 - 8 - 40);
  });

  it("CMP-25@ds FR3: at the window's edge the panel moves in and the arrow still points at the element", () => {
    const at = placeTooltip(
      { left: 1240, top: 400, width: 30, bottom: 420 },
      { width: 200, height: 40 },
      view,
      true,
    );
    expect(at.left).toBe(1280 - 8 - 200);
    expect(at.left + at.arrow! + 5).toBe(1255);
  });

  it("CMP-25@ds FR3, AC3, AC4: shown at once on focus; Esc and a scroll close it; the script hands the arrow its place in v2", () => {
    vi.useFakeTimers();
    v2(
      <Tooltip text="412 380,00 €">
        <button type="button" aria-label="412 380,00 €">
          412,4 тис. €
        </button>
      </Tooltip>,
    );
    const button = screen.getByRole("button");
    const tip = () => screen.queryByRole("tooltip");
    fireEvent.focus(button);
    expect(tip()).not.toBeNull();
    expect(tip()!.style.getPropertyValue("--ws-tooltip-arrow")).not.toBe("");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(tip()).toBeNull();
    fireEvent.blur(button);
    fireEvent.mouseEnter(button);
    expect(tip()).not.toBeNull();
    later(100);
    fireEvent.scroll(window);
    expect(tip()).toBeNull();
  });
});

describe("CMP-22@ds Skeleton", () => {
  const shapes = (root: Element) => root.querySelector<HTMLElement>(".ws-skeleton-shapes")!;
  const ui = (node: ReactNode) => <I18nProvider initialLocale="uk">{node}</I18nProvider>;

  it("CMP-22@ds FR2, AC7: in design v2 the shapes stay unseen for 300 ms; an answer before that shows none", () => {
    vi.useFakeTimers();
    const { container, unmount } = v2(ui(<Skeleton variant="row" />));
    expect(shapes(container).dataset["pending"]).toBe("true");
    later(299);
    expect(shapes(container).dataset["pending"]).toBe("true");
    later(1);
    expect(shapes(container).dataset["pending"]).toBeUndefined();
    unmount();
    expect(shapes(render(ui(<Skeleton variant="row" />)).container).dataset["pending"]).toBeUndefined();
  });

  it("CMP-22@ds FR2, AC7: the table and calendar areas of a page skeleton wait the 300 ms too; in v1 they do not", () => {
    vi.useFakeTimers();
    const page = ui(
      <PageLayoutSkeleton
        layout={{
          columns: 12,
          areas: [
            { id: "month", column: "1 / span 4", shape: { kind: "calendar", weeks: 5 } },
            { id: "rows", column: "5 / span 8", shape: { kind: "table", rows: 3, columns: 4 } },
          ],
        }}
      />,
    );
    const pending = (root: Element) =>
      [".ws-skeleton-table", ".ws-skeleton-calendar"].map(
        (c) => root.querySelector<HTMLElement>(c)!.dataset["pending"],
      );
    const { container, unmount } = v2(page);
    later(299);
    expect(pending(container)).toEqual(["true", "true"]);
    later(1);
    expect(pending(container)).toEqual([undefined, undefined]);
    unmount();
    expect(pending(render(page).container)).toEqual([undefined, undefined]);
  });

  it("CMP-22@ds FR2, AC2: after 10 s «Ще завантажується…» appears", () => {
    vi.useFakeTimers();
    v2(ui(<Skeleton variant="row" />));
    expect(screen.queryByText("Ще завантажується…")).toBeNull();
    later(motion["duration-skeleton-slow"]);
    expect(screen.getByText("Ще завантажується…")).toBeDefined();
  });

  it("CMP-22@ds FR4, AC4: the reader hears «Завантаження» once; the shapes are hidden and busy", () => {
    vi.useFakeTimers();
    const { container } = v2(ui(<Skeleton variant="row" />));
    later(20);
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual(["Завантаження"]);
    expect(shapes(container).getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });
});
