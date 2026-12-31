import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { DateField } from "./DateField.tsx";
import { maskDate, parseTypedDate, toTypedDate } from "./dateInput.ts";

const TODAY = "2026-11-02";
const HERE = dirname(fileURLToPath(import.meta.url));

function Controlled({ initial = TODAY, required = true }: { initial?: string; required?: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <DateField
      label="Дата"
      required={required}
      value={value}
      onChange={setValue}
      today={TODAY}
      max={TODAY}
      chips={[
        { label: "Сьогодні", value: TODAY },
        { label: "Учора", value: "2026-11-01" },
      ]}
      limitNote="Майбутні дати недоступні — для запланованих платежів є «Регулярні платежі»."
    />
  );
}

const field = () => screen.getByRole("textbox", { name: /^Дата/ });
/** Opens the calendar from the keyboard (Alt+↓): the focus goes to the day grid. */
const openGrid = (el: HTMLElement = field()) => fireEvent.keyDown(el, { key: "ArrowDown", altKey: true });
const calendar = () => screen.getByRole("dialog", { name: "Оберіть дату" });
const day = (n: number) =>
  within(calendar())
    .getAllByRole("gridcell")
    .find((c) => c.textContent === String(n))!;

describe("CMP-02@poc Field, type «дата»", () => {
  it("CMP-02@poc AC8: the date of a new transaction on 2 November 2026 opens November 2026 with the 2nd chosen, chips «Сьогодні» and «Учора», future days aria-disabled", () => {
    render(<Controlled />);
    expect((field() as HTMLInputElement).value).toBe("2 лист. 2026 р.");
    expect(screen.getByText("· сьогодні")).toBeTruthy();
    openGrid();
    expect(within(calendar()).getByText("Листопад 2026")).toBeTruthy();
    expect(day(2).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(day(2));
    expect(day(3).getAttribute("aria-disabled")).toBe("true");
    expect(day(30).getAttribute("aria-disabled")).toBe("true");
    expect(day(1).getAttribute("aria-disabled")).toBeNull();
    expect(within(calendar()).getByRole("button", { name: "Сьогодні" })).toBeTruthy();
    expect(within(calendar()).getByRole("button", { name: "Учора" })).toBeTruthy();
    expect(calendar().textContent).toContain("Майбутні дати недоступні");
    // The week starts on Monday.
    expect(within(calendar()).getAllByRole("columnheader")[0]!.textContent).toMatch(/^Пн/);
    fireEvent.click(day(5));
    expect(screen.getByRole("dialog", { name: "Оберіть дату" })).toBeTruthy();
  });

  it("CMP-02@poc AC8: «Учора» chooses the day before, closes the calendar and gives the focus back to the field", () => {
    render(<Controlled />);
    openGrid();
    act(() => within(calendar()).getByRole("button", { name: "Учора" }).click());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((field() as HTMLInputElement).value).toBe("1 лист. 2026 р.");
    expect(screen.queryByText("· сьогодні")).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it("CMP-02@poc AC 8: arrows move by a day and a week, PageUp by a month, Enter chooses, Esc closes back to the field", () => {
    render(<Controlled />);
    openGrid();
    const grid = within(calendar()).getByRole("grid");
    fireEvent.keyDown(grid, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(day(1));
    fireEvent.keyDown(grid, { key: "PageUp" });
    expect(within(calendar()).getByText("Жовтень 2026")).toBeTruthy();
    expect(document.activeElement).toBe(day(1));
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(document.activeElement).toBe(day(8));
    act(() => (document.activeElement as HTMLElement).click());
    expect((field() as HTMLInputElement).value).toBe("8 жовт. 2026 р.");
    openGrid();
    fireEvent.keyDown(calendar(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it("CMP-02@poc AC 8: Alt+↓ on the field opens the calendar; «Наступний місяць» shows December", () => {
    render(<Controlled />);
    fireEvent.keyDown(field(), { key: "ArrowDown", altKey: true });
    act(() => within(calendar()).getByRole("button", { name: "Наступний місяць" }).click());
    expect(within(calendar()).getByText("Грудень 2026")).toBeTruthy();
    expect(day(1).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(day(1));
    expect((field() as HTMLInputElement).value).toBe("2 лист. 2026 р.");
  });

  it("CMP-02@poc AC 8: an error is shown under the field with «Помилка.» and aria-invalid", () => {
    render(<DateField label="Дата" value="" onChange={() => {}} today={TODAY} error="Вкажіть дату." />);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("Помилка. Вкажіть дату.");
  });
  it("CMP-02@poc AC 8: an optional date with no value shows «Без дати»; a required one «Оберіть…»", () => {
    const { unmount } = render(
      <DateField label="Дата завершення" value="" onChange={() => {}} today={TODAY} />,
    );
    expect(screen.getByRole("textbox", { name: /^Дата завершення/ }).getAttribute("placeholder")).toBe(
      "Без дати",
    );
    unmount();
    render(<DateField label="Дата" required value="" onChange={() => {}} today={TODAY} />);
    expect(field().getAttribute("placeholder")).toBe("Оберіть…");
  });

  it("CMP-02@poc AC 8: an optional date once chosen is cleared with «Без дати» in the calendar; a required one has no such choice", () => {
    const { unmount } = render(<Controlled required={false} />);
    openGrid();
    act(() => within(calendar()).getByRole("button", { name: "Без дати" }).click());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((field() as HTMLInputElement).value).toBe("");
    expect(field().getAttribute("placeholder")).toBe("Без дати");
    expect(document.activeElement).toBe(field());
    openGrid();
    // Nothing to clear when there is no date.
    expect(within(calendar()).queryByRole("button", { name: "Без дати" })).toBeNull();
    unmount();
    render(<Controlled />);
    openGrid();
    expect(within(calendar()).queryByRole("button", { name: "Без дати" })).toBeNull();
  });

  it("CMP-02@poc AC 8: Home and End move to the start and the end of the week; PageDown by a month", () => {
    render(<Controlled initial="2026-10-14" />);
    openGrid();
    const grid = within(calendar()).getByRole("grid");
    fireEvent.keyDown(grid, { key: "Home" });
    expect(document.activeElement).toBe(day(12));
    fireEvent.keyDown(grid, { key: "End" });
    expect(document.activeElement).toBe(day(18));
    fireEvent.keyDown(grid, { key: "PageDown" });
    expect(within(calendar()).getByText("Листопад 2026")).toBeTruthy();
    expect(document.activeElement).toBe(day(18));
  });

  it("CMP-02@poc AC 8: Tab out of the calendar closes it", () => {
    render(
      <>
        <Controlled />
        <input aria-label="Далі" />
      </>,
    );
    openGrid();
    const next = screen.getByRole("textbox", { name: "Далі" });
    act(() => {
      fireEvent.blur(day(2), { relatedTarget: next });
      next.focus();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("CMP-02@poc AC 8: the month arrows are both on the right of the title", () => {
    render(<Controlled />);
    openGrid();
    const head = calendar().querySelector(".ws-calendar-head")!;
    expect(head.firstElementChild!.textContent).toBe("Листопад 2026");
    expect(
      [...head.querySelectorAll(".ws-calendar-navs button")].map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Попередній місяць", "Наступний місяць"]);
  });
});

// П-6 (RuleDate board): typing, the layer, months and years, the states. Own scope: its helpers differ from the above.
{
  const TODAY = "2026-12-07";

  function Controlled({
    initial = TODAY,
    mode,
    onValue,
    required = true,
  }: {
    initial?: string;
    mode?: "day" | "month";
    onValue?: (v: string) => void;
    required?: boolean;
  }) {
    const [value, setValue] = useState(initial);
    return (
      <DateField
        label="Дата"
        required={required}
        mode={mode}
        value={value}
        today={TODAY}
        onChange={(v) => {
          onValue?.(v);
          setValue(v);
        }}
      />
    );
  }

  const field = () => screen.getByRole("textbox", { name: /^Дата/ }) as HTMLInputElement;
  const calendar = () => screen.getByRole("dialog");
  const type = (el: HTMLElement, text: string) => fireEvent.change(el, { target: { value: text } });
  const typeChars = (el: HTMLInputElement, text: string) => {
    fireEvent.keyDown(el, { key: text[0]! });
    for (const ch of text.slice(1)) type(el, el.value + ch);
  };

  describe("CMP-02@poc AC9 (П-6 rule 6): typed «ДД.ММ.РРРР»", () => {
    it("CMP-02@poc AC9: digits only, the dots are put by the field", () => {
      expect(maskDate("0712", true)).toBe("07.12.");
      expect(maskDate("07122026", true)).toBe("07.12.2026");
      expect(maskDate("07/12-2026xx9", true)).toBe("07.12.2026");
      // Deleting backwards does not bring the dot back.
      expect(maskDate("07", false)).toBe("07");
      expect(toTypedDate("2026-12-07")).toBe("07.12.2026");
    });

    it("CMP-02@poc AC9: «07.12.20» leaves the value as it was; no year «0020» or «0019» is put in", () => {
      const seen: string[] = [];
      render(<Controlled initial="2026-11-02" onValue={(v) => seen.push(v)} />);
      typeChars(field(), "071220");
      expect(field().value).toBe("07.12.20");
      expect(seen).toEqual([]);
      expect(screen.getByText("Формат: ДД.ММ.РРРР")).toBeTruthy();
    });

    it("CMP-02@poc AC9: leaving the field with an incomplete date shows the message with «ДД.ММ.РРРР» and keeps the typed text and the old value", () => {
      const seen: string[] = [];
      render(<Controlled initial="2026-11-02" onValue={(v) => seen.push(v)} />);
      typeChars(field(), "071220");
      act(() => fireEvent.blur(field(), { relatedTarget: null }));
      expect(screen.getByRole("alert").textContent).toContain("Помилка. Введіть дату повністю: ДД.ММ.РРРР");
      expect(field().getAttribute("aria-invalid")).toBe("true");
      expect(field().value).toBe("07.12.20");
      expect(seen).toEqual([]);
    });

    it("CMP-02@poc AC9: a full real date is the value at once and shows in words after leaving; 31.02.2026 and year 0019 are not dates", () => {
      const seen: string[] = [];
      render(<Controlled initial="2026-11-02" onValue={(v) => seen.push(v)} />);
      typeChars(field(), "07122025");
      expect(seen).toEqual(["2025-12-07"]);
      act(() => fireEvent.blur(field(), { relatedTarget: null }));
      expect(field().value).toBe("7 груд. 2025 р.");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(parseTypedDate("31.02.2026")).toBeNull();
      expect(parseTypedDate("07.12.0019")).toBeNull();
      expect(parseTypedDate("07.12.2026")).toBe("2026-12-07");
    });

    it("CMP-02@poc AC9: a date after `max` typed in full is not taken", () => {
      const seen: string[] = [];
      render(
        <DateField
          label="Дата"
          required
          value="2026-12-01"
          today={TODAY}
          max={TODAY}
          onChange={(v) => seen.push(v)}
        />,
      );
      typeChars(field(), "08122026");
      expect(seen).toEqual([]);
      act(() => fireEvent.blur(field(), { relatedTarget: null }));
      expect(screen.getByRole("alert")).toBeTruthy();
    });

    it("CMP-02@poc AC9: an optional date emptied by the keyboard is cleared, a required one keeps its value", () => {
      const seen: string[] = [];
      const { unmount } = render(<Controlled required={false} onValue={(v) => seen.push(v)} />);
      fireEvent.keyDown(field(), { key: "Backspace" });
      act(() => fireEvent.blur(field(), { relatedTarget: null }));
      expect(seen).toEqual([""]);
      unmount();
      render(<Controlled />);
      fireEvent.keyDown(field(), { key: "Backspace" });
      act(() => fireEvent.blur(field(), { relatedTarget: null }));
      expect(field().value).toBe("7 груд. 2026 р.");
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("CMP-02@poc AC9: a date chosen in the calendar shows in words, not as digits, when the focus returns to the field", () => {
      render(<Controlled initial="2026-11-02" />);
      fireEvent.keyDown(field(), { key: "ArrowDown", altKey: true });
      fireEvent.click(within(calendar()).getByRole("gridcell", { name: /^5 листопада/ }));
      expect(field().value).toBe("5 лист. 2026 р.");
      expect(document.activeElement).toBe(field());
    });
  });

  describe("CMP-02@poc AC10 (П-6 rule 3): the calendar is a layer, the arrows do not move", () => {
    // The field's left edge; the calendar is placed from the field's rectangle.
    const left = 40;
    const rect = (top: number, bottom: number) =>
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
        () =>
          ({
            top,
            bottom,
            left,
            right: left + 300,
            width: 300,
            height: bottom - top,
            x: left,
            y: top,
            toJSON: () => ({}),
          }) as DOMRect,
      );
    afterEach(() => vi.restoreAllMocks());

    it("CMP-02@poc AC10: the layer is `position: fixed` (outside every scroll body) and is placed from the field, not left in the flow", () => {
      const css = readFileSync(join(HERE, "../styles/components.css"), "utf8");
      expect(/\.ws-dropdown-panel\.ws-calendar \{[^}]*position: fixed;/.test(css)).toBe(true);
      const bottom = 140;
      rect(100, bottom);
      render(<Controlled />);
      fireEvent.click(field());
      const style = calendar().style;
      expect(style.insetInlineStart).toBe(`${left}px`);
      expect(style.insetBlockStart).toBe(`${bottom}px`);
      expect(style.visibility).toBe("");
    });

    it("CMP-02@poc AC10: without room below the layer opens above the field and the top stays the same through December → February (4 weeks)", () => {
      const offset = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        if (this.classList.contains("ws-calendar-day")) return 34;
        if (this.classList.contains("ws-calendar"))
          return 100 + 34 * this.querySelectorAll('[role="row"]').length;
        return 0;
      });
      rect(700, 740);
      render(<Controlled initial="2026-12-07" />);
      fireEvent.click(field());
      const top = calendar().style.insetBlockStart;
      expect(Number.parseFloat(top)).toBeLessThan(700);
      const next = within(calendar()).getByRole("button", { name: "Наступний місяць" });
      fireEvent.click(next);
      fireEvent.click(next);
      expect(within(calendar()).getByText("Лютий 2027")).toBeTruthy();
      expect(calendar().style.insetBlockStart).toBe(top);
      offset.mockRestore();
    });

    it("CMP-02@poc AC10: «›» stays under the cursor: the head with the arrows is the first row whatever the number of weeks", () => {
      render(<Controlled initial="2027-01-10" />);
      fireEvent.click(field());
      const before = calendar().querySelector(".ws-calendar-head");
      fireEvent.click(within(calendar()).getByRole("button", { name: "Наступний місяць" }));
      expect(within(calendar()).getByText("Лютий 2027")).toBeTruthy();
      expect(calendar().querySelector(".ws-calendar-head")).toBe(before);
      // The rows are as many as the weeks of the month: 4 for February 2027 and a header row.
      expect(calendar().querySelectorAll('[role="grid"] [role="row"]').length).toBe(1 + 4);
    });

    it("CMP-02@poc AC10: a press in the layer keeps the focus in the field (the typed text is not lost)", () => {
      render(<Controlled />);
      fireEvent.click(field());
      const notPrevented = fireEvent.mouseDown(
        within(calendar()).getByRole("button", { name: "Наступний місяць" }),
      );
      expect(notPrevented).toBe(false);
    });
  });

  describe("CMP-02@poc AC11 (П-6 rules 4, 5): month and year", () => {
    const monthsOf = () =>
      within(calendar())
        .getAllByRole("button")
        .filter((b) => b.hasAttribute("data-month"));

    it("CMP-02@poc AC11: the title «Травень 2027 ▾» is a button; it opens the 12 months of 2027, «‹ ›» turn the years, a month returns to its days", () => {
      render(<Controlled initial="2027-05-12" />);
      fireEvent.keyDown(field(), { key: "ArrowDown", altKey: true });
      fireEvent.click(within(calendar()).getByRole("button", { name: "Травень 2027" }));
      expect(monthsOf()).toHaveLength(12);
      expect(within(calendar()).getByText("2027")).toBeTruthy();
      expect(monthsOf()[4]!.getAttribute("aria-label")).toBe("Травень 2027");
      fireEvent.click(within(calendar()).getByRole("button", { name: "Попередній рік" }));
      expect(within(calendar()).getByText("2026")).toBeTruthy();
      fireEvent.click(within(calendar()).getByRole("button", { name: "Наступний рік" }));
      fireEvent.click(within(calendar()).getByRole("button", { name: "Наступний рік" }));
      expect(within(calendar()).getByText("2028")).toBeTruthy();
      fireEvent.click(monthsOf()[0]!);
      expect(within(calendar()).getByRole("button", { name: "Січень 2028" })).toBeTruthy();
      expect(within(calendar()).getByRole("grid")).toBeTruthy();
      expect(field().value).toBe("12 трав. 2027 р.");
    });

    it("CMP-02@poc AC11: two years back takes one press of «Попередній рік» twice, not 24 presses of «‹»", () => {
      render(<Controlled initial="2026-12-07" />);
      fireEvent.keyDown(field(), { key: "ArrowDown", altKey: true });
      fireEvent.click(within(calendar()).getByRole("button", { name: "Грудень 2026" }));
      fireEvent.click(within(calendar()).getByRole("button", { name: "Попередній рік" }));
      fireEvent.click(within(calendar()).getByRole("button", { name: "Попередній рік" }));
      fireEvent.click(monthsOf()[2]!);
      expect(within(calendar()).getByText("Березень 2024")).toBeTruthy();
    });

    it("CMP-02@poc AC11: the months are reached by the keyboard: arrows move by 1 and 4, PageUp by a year, Enter chooses, Esc closes back to the field", () => {
      render(<Controlled initial="2027-05-12" />);
      fireEvent.keyDown(field(), { key: "ArrowDown", altKey: true });
      fireEvent.click(within(calendar()).getByRole("button", { name: "Травень 2027" }));
      const group = within(calendar()).getByRole("group", { name: "Оберіть місяць" });
      expect(document.activeElement).toBe(monthsOf()[4]);
      fireEvent.keyDown(group, { key: "ArrowRight" });
      expect(document.activeElement).toBe(monthsOf()[5]);
      fireEvent.keyDown(group, { key: "ArrowDown" });
      expect(document.activeElement).toBe(monthsOf()[9]);
      fireEvent.keyDown(group, { key: "PageUp" });
      expect(within(calendar()).getByText("2026")).toBeTruthy();
      fireEvent.keyDown(calendar(), { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(field());
    });

    it("CMP-02@poc AC11: a month-only field opens the 12 months at once and chooses a month, not a day", () => {
      const seen: string[] = [];
      render(<Controlled mode="month" initial="2027-03" onValue={(v) => seen.push(v)} />);
      const trigger = screen.getByRole("button", { name: /^Дата/ });
      expect(trigger.textContent).toContain("Березень 2027");
      fireEvent.click(trigger);
      expect(screen.getByRole("dialog", { name: "Оберіть місяць" })).toBeTruthy();
      expect(monthsOf()).toHaveLength(12);
      expect(screen.queryByRole("grid")).toBeNull();
      expect(monthsOf()[2]!.getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(within(calendar()).getByRole("button", { name: "Наступний рік" }));
      fireEvent.click(monthsOf()[10]!);
      expect(seen).toEqual(["2028-11"]);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(trigger);
      expect(trigger.textContent).toContain("Листопад 2028");
    });
  });

  describe("CMP-02@poc states of the date field", () => {
    it("CMP-02@poc AC5: disabled — no typing, no calendar, the reason beside it", () => {
      render(
        <DateField
          label="Дата"
          value="2026-11-02"
          today={TODAY}
          onChange={() => {}}
          disabled
          disabledReason="Дату задано рахунком"
        />,
      );
      expect(field().disabled).toBe(true);
      expect(screen.getByText("Дату задано рахунком")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Відкрити календар", hidden: true }));
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("CMP-02@poc AC4: error — aria-invalid, the error is announced and described", () => {
      render(
        <DateField label="Дата" required value="" today={TODAY} onChange={() => {}} error="Вкажіть дату." />,
      );
      expect(field().getAttribute("aria-invalid")).toBe("true");
      expect(field().getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
      expect(field().getAttribute("aria-required")).toBe("true");
    });

    it("CMP-02@poc AC8: loading — a skeleton instead of the field, no `for` without its control", () => {
      const { container } = render(
        <DateField label="Дата" value="" today={TODAY} onChange={() => {}} loading />,
      );
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(container.querySelector("label")!.hasAttribute("for")).toBe(false);
    });

    it("CMP-02@poc AC8: the chevron button opens the calendar; focus ring on the whole frame and no px in the date styles", () => {
      render(<Controlled />);
      fireEvent.click(screen.getByRole("button", { name: "Відкрити календар" }));
      expect(calendar()).toBeTruthy();
      const css = readFileSync(join(HERE, "../styles/components.css"), "utf8");
      const block = css.slice(css.indexOf(".ws-date-frame {"), css.indexOf(".ws-calendar-head {"));
      expect(block).toContain(".ws-date-frame:focus-within");
      expect(block).not.toMatch(/\d+px/);
    });
  });

  describe("CMP-02@poc AC12: no browser date input; a pair of 184 px fields stands in one row", () => {
    it("CMP-02@poc AC12: the day and the month field render no `type=date`/`type=month` input, only the 40 px frame with the calendar icon", () => {
      const { container } = render(
        <>
          <DateField label="Дата" value="2026-11-02" today={TODAY} onChange={() => {}} />
          <DateField label="Місяць" mode="month" value="2026-11" today={TODAY} onChange={() => {}} />
        </>,
      );
      expect(container.querySelector('input[type="date"], input[type="month"]')).toBeNull();
      expect(container.querySelector(".ws-date-frame svg")).toBeTruthy();
    });

    it("CMP-02@poc AC12: «Від» and «До» share one row while each has 180 px (auto-fit grid, 184 px fits), else they stack", () => {
      const css = readFileSync(join(HERE, "../styles/components.css"), "utf8");
      const rule = css.slice(
        css.indexOf(".ws-filter-daterange {"),
        css.indexOf("}", css.indexOf(".ws-filter-daterange {")),
      );
      expect(rule).toContain("auto-fit");
      expect(rule).toContain("minmax(calc(var(--ws-space-8) * 3 - var(--ws-space-3))");
      // 3 * 64 - 12 = 180 px with the tokens space-8 = 64 and space-3 = 12
      expect(rule).not.toMatch(/\d+px/);
    });
  });
}
