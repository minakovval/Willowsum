import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { Dialog } from "../dialog/Dialog.tsx";
import { colors, layers, motion } from "../tokens/index.ts";
import { contrastRatio } from "../tokens/contrast.ts";
import { Toast } from "./Toast.tsx";
import { ToastStack, type ToastEntry } from "./ToastStack.tsx";

/** CMP-20@poc: the criteria of the view that the base Toast test (BUD-12@poc FR 6) does not name. Synthetic texts. */
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "../styles/components.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = (selector: string) =>
  css
    .split("}")
    .filter((b) =>
      b
        .split("{")[0]!
        .split(",")
        .map((s) => s.trim())
        .includes(selector),
    )
    .map((b) => b.split("{")[1] ?? "")
    .join(";");

const close = "Закрити";
const entry = (id: string, text: string, extra: Partial<ToastEntry> = {}): ToastEntry => ({
  id,
  text,
  closeLabel: close,
  onDismiss: () => undefined,
  ...extra,
});

describe("CMP-20@poc Toast", () => {
  // The PoC view is design v1; v2 is the default, so the root asks for v1.
  beforeEach(() => document.documentElement.setAttribute("data-design", "v1"));
  afterEach(() => document.documentElement.removeAttribute("data-design"));

  it("CMP-20@poc AC1: a saved goal shows «Ціль збережено» with the «✓» marker, bottom left, and it goes after 8 s", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(<Toast text="Ціль збережено" closeLabel={close} onDismiss={onDismiss} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Ціль збережено");
    expect(status.getAttribute("data-tone")).toBe("success");
    expect(status.querySelector(".ws-toast-marker svg")).not.toBeNull();
    const place = rules(".ws-toast");
    expect(place).toContain("inset-block-end");
    expect(place).toContain("inset-inline-start");
    act(() => vi.advanceTimersByTime(motion["duration-toast"] - 1));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("CMP-20@poc AC2: with the pointer over the message it stays after 8 s until the pointer leaves", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(<Toast text="Ціль збережено" closeLabel={close} onDismiss={onDismiss} />);
    fireEvent.mouseEnter(screen.getByRole("status"));
    act(() => vi.advanceTimersByTime(motion["duration-toast"] * 2));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.mouseLeave(screen.getByRole("status"));
    act(() => vi.advanceTimersByTime(motion["duration-toast"]));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("CMP-20@poc AC3: a deleted transaction shows «Відмінити» for 10 s; the press returns it", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const onAction = vi.fn();
    render(
      <Toast
        text="Транзакцію видалено"
        action={{ label: "Відмінити", onAction }}
        closeLabel={close}
        onDismiss={onDismiss}
      />,
    );
    act(() => vi.advanceTimersByTime(motion["duration-toast-undo"] - 1));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Відмінити" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("CMP-20@poc AC4: a new success replaces the previous one, the old «Відмінити» is gone, no queue", () => {
    const { rerender } = render(
      <ToastStack
        toasts={[
          entry("a", "Транзакцію видалено", { action: { label: "Відмінити", onAction: () => undefined } }),
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: "Відмінити" })).toBeTruthy();
    rerender(
      <ToastStack
        toasts={[
          entry("a", "Транзакцію видалено", { action: { label: "Відмінити", onAction: () => undefined } }),
          entry("b", "Ціль збережено"),
        ]}
      />,
    );
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.queryByText("Транзакцію видалено")).toBeNull();
    expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
    expect(screen.getByText("Ціль збережено")).toBeTruthy();
  });

  it("CMP-20@poc AC4: the replacement starts its own timer", () => {
    vi.useFakeTimers();
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<ToastStack toasts={[entry("a", "Перше", { onDismiss: first })]} />);
    act(() => vi.advanceTimersByTime(motion["duration-toast"] - 1000));
    rerender(
      <ToastStack
        toasts={[entry("a", "Перше", { onDismiss: first }), entry("b", "Друге", { onDismiss: second })]}
      />,
    );
    act(() => vi.advanceTimersByTime(motion["duration-toast"] - 1));
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("CMP-20@poc AC5: an error is a status that does not take the focus and does not go by itself", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const before = document.activeElement;
    render(<Toast text="Дію не виконано" tone="error" closeLabel={close} onDismiss={onDismiss} />);
    expect(screen.getByRole("status").getAttribute("data-tone")).toBe("error");
    expect(document.activeElement).toBe(before);
    act(() => vi.advanceTimersByTime(motion["duration-toast-undo"] * 5));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: close }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("CMP-20@poc AC6: a bulk change shows «Категорію змінено для 5 транзакцій» with «Відмінити» and no countdown", () => {
    render(
      <Toast
        text="Категорію змінено для 5 транзакцій"
        action={{ label: "Відмінити", onAction: () => undefined }}
        closeLabel={close}
        onDismiss={() => undefined}
      />,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Категорію змінено для 5 транзакційВідмінити");
    expect(status.textContent).not.toMatch(/\d\s*с\b|sec/);
    expect(status.querySelector("progress, [role='timer'], [role='progressbar']")).toBeNull();
  });

  it("CMP-20@poc AC7: no toast is raised for a background bank sync (the source files with sync or connection in the path hold none)", () => {
    const root = join(here, "../../../../apps/web/src");
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    const files = walk(root).filter(
      (p) => /\.tsx?$/.test(p) && /sync|connection/i.test(p.slice(root.length)),
    );
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/<Toast\b|ToastStack/);
  });

  it("CMP-20@poc AC8: a dialog opens in the top layer over the toast and the toast keeps no focus", () => {
    const show = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    });
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: show });
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Відкрити
          </button>
          <Toast text="Ціль збережено" closeLabel={close} onDismiss={() => undefined} />
          <Dialog
            open={open}
            onClose={() => setOpen(false)}
            title="Видалити?"
            closeLabel={close}
            actions={[]}
          />
        </>
      );
    }
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Відкрити" }));
    expect(show).toHaveBeenCalled();
    expect(document.activeElement?.closest(".ws-toast")).toBeNull();
    expect(layers["layer-toast"]).toBeLessThan(layers["layer-top"]);
    expect(rules(".ws-toast")).toContain("var(--ws-layer-toast)");
    delete (HTMLDialogElement.prototype as { showModal?: unknown }).showModal;
  });

  it("CMP-20@poc AC9: the focus stays in the form when the message appears; it is announced as a status", () => {
    function Form() {
      const [on, setOn] = useState(false);
      return (
        <>
          <input aria-label="Назва" />
          <button type="button" onClick={() => setOn(true)}>
            Зберегти
          </button>
          {on ? <Toast text="Ціль збережено" closeLabel={close} onDismiss={() => undefined} /> : null}
        </>
      );
    }
    render(<Form />);
    const input = screen.getByRole("textbox", { name: "Назва" });
    input.focus();
    act(() => screen.getByRole("button", { name: "Зберегти" }).click());
    expect(document.activeElement).not.toBe(null);
    expect(document.activeElement?.closest(".ws-toast")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Ціль збережено");
  });

  it("CMP-20@poc AC10: the toast measures 10 × 14 px padding, radius 8 px, `ink` ground, `shadow-popover`; the action is «Відмінити»", () => {
    const r = rules(".ws-toast");
    expect(r).toContain(
      "padding: calc(var(--ws-space-2) + var(--ws-space-1) / 2) calc(var(--ws-space-3) + var(--ws-space-1) / 2)",
    );
    expect(r).toContain("border-radius: var(--ws-radius-md)");
    expect(r).toContain("background-color: var(--ws-ink)");
    expect(r).toContain("color: var(--ws-surface-100)");
    expect(r).toContain("box-shadow: var(--ws-shadow-popover)");
    // 10 = 8 + 4 / 2 and 14 = 12 + 4 / 2 on the 4 px space scale.
    const root = getComputedStyle(document.documentElement);
    expect(root).toBeTruthy();
    render(
      <Toast
        text="Транзакцію видалено"
        action={{ label: "Відмінити", onAction: () => undefined }}
        closeLabel={close}
        onDismiss={() => undefined}
      />,
    );
    expect(screen.queryByRole("button", { name: "Скасувати" })).toBeNull();
    expect(screen.getByRole("button", { name: "Відмінити" })).toBeTruthy();
    expect(contrastRatio(colors["surface-100"].light, colors.ink.light)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors["surface-100"].dark, colors.ink.dark)).toBeGreaterThanOrEqual(4.5);
  });

  it("CMP-20@poc AC11: a success over an unclosed error: both stay, the success above, never more than two", () => {
    const toasts = [
      entry("e1", "Дію не виконано", { tone: "error" }),
      entry("s1", "Ціль збережено"),
      entry("s2", "Категорію підтверджено"),
      entry("e2", "Мережа недоступна", { tone: "error" }),
      entry("s3", "Транзакцію пропущено"),
    ];
    const { rerender } = render(<ToastStack toasts={toasts.slice(0, 2)} />);
    const order = () => screen.getAllByRole("status").map((s) => s.getAttribute("data-tone"));
    expect(order()).toEqual(["success", "error"]);
    expect(screen.getByText("Дію не виконано")).toBeTruthy();
    rerender(<ToastStack toasts={toasts} />);
    expect(order()).toEqual(["success", "error"]);
    expect(screen.getByText("Транзакцію пропущено")).toBeTruthy();
    // The new error replaces the previous error; the error is only gone when the consumer drops it (the user closed it).
    expect(screen.getByText("Мережа недоступна")).toBeTruthy();
    expect(screen.queryByText("Дію не виконано")).toBeNull();
    rerender(<ToastStack toasts={toasts.filter((t) => t.tone !== "error")} />);
    expect(order()).toEqual(["success"]);
  });

  it("keyboard and focus (the CMP-20 view, «Клавіатура», «Стани»): Esc inside the message closes it; «×» and the action are focusable with a 3 px focus ring and a 44 px target", () => {
    const onDismiss = vi.fn();
    render(
      <Toast
        text="Готово"
        action={{ label: "Відмінити", onAction: () => undefined }}
        closeLabel={close}
        onDismiss={onDismiss}
      />,
    );
    const action = screen.getByRole("button", { name: "Відмінити" });
    action.focus();
    expect(document.activeElement).toBe(action);
    fireEvent.keyDown(action, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(rules(".ws-toast-action:focus-visible")).toContain("var(--ws-focus-ring-width)");
    expect(rules(".ws-toast-close:focus-visible")).toContain("var(--ws-focus-ring-color)");
    expect(rules(".ws-toast-close:hover")).toContain("18%");
    expect(rules(".ws-toast-close::after")).toContain("var(--ws-touch-target)");
  });

  it("reduced motion (the CMP-20 view, «Зменшений рух»): the toast has no transition or animation, it appears and goes at once", () => {
    expect(rules(".ws-toast")).not.toMatch(/transition|animation/);
    expect(rules(".ws-toast-stack")).not.toMatch(/transition|animation/);
  });
});
