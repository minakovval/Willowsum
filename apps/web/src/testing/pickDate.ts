import { fireEvent } from "@testing-library/react";

/** The control of a `DateField` whose label starts with `label` (a text field for a day, a button for a month). */
export function dateTrigger(label: string | RegExp): HTMLElement {
  const starts = (name: string) => (typeof label === "string" ? name.startsWith(label) : label.test(name));
  const hit = [...document.querySelectorAll<HTMLElement>('[aria-haspopup="dialog"]')].find((b) =>
    starts(accessibleLabel(b)),
  );
  if (!hit) throw new Error(`No date field «${String(label)}»`);
  return hit;
}

const accessibleLabel = (b: HTMLElement): string =>
  (b instanceof HTMLInputElement
    ? [...(b.labels ?? [])].map((l) => l.textContent ?? "").join(" ")
    : (b.getAttribute("aria-labelledby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")
  ).trim();

/** Chooses `iso` (`YYYY-MM-DD`) in the calendar of the date field: opens it, pages to the month, presses the day. */
export function pickDate(label: string | RegExp, iso: string): void {
  fireEvent.click(dateTrigger(label));
  const [prev, next] = Array.from(document.querySelectorAll<HTMLElement>(".ws-calendar-nav"));
  const day = () => document.querySelector<HTMLElement>(`[data-day="${iso}"]`);
  const shown = () => document.querySelector<HTMLElement>("[data-day]")!.dataset.day!.slice(0, 7);
  for (let i = 0; i < 240 && !day(); i += 1) fireEvent.click(shown() > iso.slice(0, 7) ? prev! : next!);
  fireEvent.click(day()!);
}

/** Chooses the month `YYYY-MM` in a month-only date field: opens it, turns the years, presses the month. */
export function pickMonth(label: string | RegExp, month: string): void {
  fireEvent.click(dateTrigger(label));
  const [prev, next] = Array.from(document.querySelectorAll<HTMLElement>(".ws-calendar-nav"));
  const shownYear = () => Number(document.querySelector<HTMLElement>(".ws-calendar-title")!.textContent);
  for (let i = 0; i < 100 && shownYear() !== Number(month.slice(0, 4)); i += 1)
    fireEvent.click(shownYear() > Number(month.slice(0, 4)) ? prev! : next!);
  fireEvent.click(document.querySelector<HTMLElement>(`[data-month="${month}"]`)!);
}

/** The date a `DateField` shows as text (its value in the locale's format, then «· сьогодні» when it is today). */
export const dateText = (label: string | RegExp): string => {
  const el = dateTrigger(label);
  if (!(el instanceof HTMLInputElement)) return el.textContent ?? "";
  // The value (or the «Без дати» placeholder of an empty field) and the grey «· сьогодні» after it.
  return `${el.value || el.placeholder} ${el.closest(".ws-date-frame")?.textContent ?? ""}`.trim();
};
