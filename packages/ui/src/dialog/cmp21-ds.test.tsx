import { act, cleanup, render, screen } from "@testing-library/react";
import { DESIGN_ATTRIBUTE } from "../tokens/index.ts";
import { Dialog, type DialogAction } from "./Dialog.tsx";

/**
 * Release ds, CMP-21@ds: the button row of design v2 — the third action's place and when buttons stack. jsdom has no
 * layout, so widths are set per test; the real geometry is in apps/web/e2e/cmp21-ds-dialog.spec.ts.
 */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute(DESIGN_ATTRIBUTE);
});

const v2 = () => document.documentElement.setAttribute(DESIGN_ATTRIBUTE, "v2");
const dialogEl = () => document.querySelector<HTMLDialogElement>("dialog.ws-dialog")!;
const row = () => dialogEl().querySelector<HTMLElement>(".ws-dialog-actions")!;
const places = () => [...row().querySelectorAll("button")].map((b) => b.getAttribute("data-place"));
const labels = () => [...row().querySelectorAll("button")].map((b) => b.textContent);

/** The row is `narrow` wide in a 440 px dialog and `wide` wide once it is 560; each label is `widths[label]`. */
function sizes(widths: Record<string, number>, narrow: number, wide: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.closest("dialog")?.hasAttribute("data-wide") ? wide : narrow;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { width: widths[this.textContent ?? ""] ?? 0 } as DOMRect;
  });
}

const show = (actions: DialogAction[]) =>
  render(<Dialog open onClose={vi.fn()} title="Зберегти зміни?" actions={actions} />);

const action = (label: string, variant?: DialogAction["variant"]): DialogAction => ({
  label,
  variant,
  onClick: vi.fn(),
});

describe("CMP-21@ds the button row of design v2", () => {
  it("CMP-21@ds FR 4, AC10: with three actions the first is marked to stand aside at the left, the others are not", () => {
    show([action("Редагувати далі"), action("Не зберігати", "danger"), action("Зберегти", "primary")]);
    expect(places()).toEqual(["aside", null, null]);
  });

  it("CMP-21@ds FR 4, AC13: with two actions a quiet «Скасувати» is marked as the bordered pair of the main action", () => {
    show([action("Скасувати", "quiet"), action("Додати рахунок", "primary")]);
    expect(places()).toEqual(["paired", null]);
    cleanup();
    show([action("Скасувати"), action("Видалити", "danger")]);
    expect(places()).toEqual([null, null]);
  });

  it("CMP-21@ds FR 4: v2 buttons keep their own widths — one long label does not stack a row whose sum fits", () => {
    v2();
    sizes({ Ні: 40, Зберегти: 80, "Дуже довгий підпис кнопки": 240 }, 512, 512);
    show([action("Ні"), action("Зберегти", "primary"), action("Дуже довгий підпис кнопки")]);
    expect(row().getAttribute("data-layout")).toBe("row");
  });

  it("CMP-21@ds FR 4: a confirmation whose buttons do not fit 440 px but fit 560 px widens instead of stacking", () => {
    v2();
    sizes({ Скасувати: 200, "Видалити рахунок": 220 }, 392, 512);
    show([action("Скасувати"), action("Видалити рахунок", "danger")]);
    expect(row().getAttribute("data-layout")).toBe("row");
    expect(dialogEl().hasAttribute("data-wide")).toBe(true);
  });

  it("CMP-21@ds AC15, EC2: labels that do not fit one 560 px row stack, the main action (here `danger`) on top", () => {
    v2();
    sizes({ Скасувати: 300, "Видалити рахунок": 300 }, 392, 512);
    show([action("Скасувати"), action("Видалити рахунок", "danger")]);
    expect(row().getAttribute("data-layout")).toBe("column");
    expect(labels()).toEqual(["Видалити рахунок", "Скасувати"]);
  });

  it("CMP-21@ds AC15: a form bar stacks too when its labels do not fit", () => {
    v2();
    sizes({ Скасувати: 200, Далі: 200, "Додати ціль": 200 }, 512, 512);
    render(
      <Dialog
        open
        onClose={vi.fn()}
        title="Нова ціль"
        bar="form"
        actions={[action("Скасувати", "quiet"), action("Далі"), action("Додати ціль", "primary")]}
      />,
    );
    expect(row().getAttribute("data-layout")).toBe("column");
    expect(labels()[0]).toBe("Додати ціль");
    expect(screen.getByRole("button", { name: "Скасувати" })).toBeTruthy();
  });
});

/** A ResizeObserver that reports only what it observes; `resize` is the browser noticing that `el` changed size. */
function fakeResizeObserver() {
  const live = new Set<{ run: () => void; seen: Set<Element> }>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      entry: { run: () => void; seen: Set<Element> };
      constructor(run: () => void) {
        this.entry = { run, seen: new Set() };
        live.add(this.entry);
      }
      observe(el: Element) {
        this.entry.seen.add(el);
      }
      disconnect() {
        this.entry.seen.clear();
        live.delete(this.entry);
      }
    },
  );
  return {
    resize: (el: Element) => act(() => live.forEach((o) => o.seen.has(el) && o.run())),
    watched: () => [...live].flatMap((o) => [...o.seen]),
  };
}

describe("CMP-21@ds the v2 button row after it was first measured", () => {
  it("CMP-21@ds FR 4: a label that grows later, the row keeping its size, is measured again; closing stops watching", () => {
    v2();
    const observer = fakeResizeObserver();
    const widths = { Скасувати: 100, Видалити: 100 };
    sizes(widths, 392, 512);
    const view = show([action("Скасувати"), action("Видалити", "danger")]);
    expect(row().getAttribute("data-layout")).toBe("row");
    widths.Видалити = 600;
    observer.resize(screen.getByRole("button", { name: "Видалити" }));
    expect(row().getAttribute("data-layout")).toBe("column");
    view.unmount();
    expect(observer.watched()).toEqual([]);
  });

  it("CMP-21@ds FR 4: a widened confirmation does not narrow while its action runs with a shorter label", () => {
    v2();
    const observer = fakeResizeObserver();
    sizes({ Скасувати: 200, "Видалити рахунок": 220, "Видаляємо…": 90 }, 392, 512);
    const dialog = (busy: boolean) => (
      <Dialog
        open
        busy={busy}
        onClose={vi.fn()}
        title="Видалити рахунок?"
        actions={[action("Скасувати"), { ...action("Видалити рахунок", "danger"), busyLabel: "Видаляємо…" }]}
      />
    );
    const view = render(dialog(false));
    view.rerender(dialog(true));
    observer.resize(screen.getByRole("button", { name: "Видаляємо…" }));
    expect(dialogEl().hasAttribute("data-wide")).toBe(true);
  });
});

describe("design v1 keeps its own button row (CMP-21@ds changes v2 only)", () => {
  // v2 is the default, so design v1 is asked for by name (the file's afterEach removes the attribute).
  beforeEach(() => document.documentElement.setAttribute(DESIGN_ATTRIBUTE, "v1"));

  it("stacks by the widest label times the count, not by the sum of the labels", () => {
    sizes({ Ні: 40, Зберегти: 80, "Дуже довгий підпис кнопки": 240 }, 512, 512);
    show([action("Ні"), action("Зберегти", "primary"), action("Дуже довгий підпис кнопки")]);
    expect(row().getAttribute("data-layout")).toBe("column");
    expect(dialogEl().hasAttribute("data-wide")).toBe(false);
  });

  it("leaves a stacked `danger` confirmation in its order: only a primary goes on top", () => {
    sizes({ Скасувати: 300, "Видалити рахунок": 300 }, 392, 392);
    show([action("Скасувати"), action("Видалити рахунок", "danger")]);
    expect(row().getAttribute("data-layout")).toBe("column");
    expect(labels()).toEqual(["Скасувати", "Видалити рахунок"]);
  });

  it("never stacks a form bar", () => {
    sizes({ Скасувати: 300, "Додати ціль": 300 }, 392, 392);
    render(
      <Dialog
        open
        onClose={vi.fn()}
        title="Нова ціль"
        bar="form"
        actions={[action("Скасувати", "quiet"), action("Додати ціль", "primary")]}
      />,
    );
    expect(row().getAttribute("data-layout")).toBe("row");
  });
});

describe("security review #2239: a danger action never becomes the default", () => {
  it("focus stays on «Скасувати» when the buttons stack after opening and the danger action moves to the top", () => {
    v2();
    const observer = fakeResizeObserver();
    const widths = { Скасувати: 100, Видалити: 100 };
    sizes(widths, 392, 512);
    show([action("Скасувати"), action("Видалити", "danger")]);
    const cancel = screen.getByRole("button", { name: "Скасувати" });
    expect(document.activeElement).toBe(cancel);
    widths.Видалити = 600;
    observer.resize(screen.getByRole("button", { name: "Видалити" }));
    expect(labels()).toEqual(["Видалити", "Скасувати"]);
    expect(document.activeElement?.textContent).toBe("Скасувати");
  });

  it("a confirmation stacked from the start opens with the focus on «Скасувати»", () => {
    v2();
    sizes({ Скасувати: 300, Видалити: 300 }, 392, 512);
    show([action("Скасувати"), action("Видалити", "danger")]);
    expect(labels()).toEqual(["Видалити", "Скасувати"]);
    expect(document.activeElement?.textContent).toBe("Скасувати");
  });

  it("a running danger action is not started a second time", () => {
    v2();
    sizes({}, 392, 512);
    const remove = action("Видалити", "danger");
    render(<Dialog open busy onClose={vi.fn()} title="Видалити?" actions={[action("Скасувати"), remove]} />);
    act(() => screen.getByRole("button", { name: "Видалити" }).click());
    expect(remove.onClick).not.toHaveBeenCalled();
  });
});
