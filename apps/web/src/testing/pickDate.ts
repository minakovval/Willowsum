import { fireEvent, screen } from "@testing-library/react";

/** The trigger of a `DateField` whose label starts with `label` (its name is «<label> <value>»). */
export function dateTrigger(label: string | RegExp): HTMLElement {
  const starts = (name: string) => (typeof label === "string" ? name.startsWith(label) : label.test(name));
  const hit = screen
    .getAllByRole("button")
    .find((b) => b.getAttribute("aria-haspopup") === "dialog" && starts(accessibleLabel(b)));
  if (!hit) throw new Error(`No date field «${String(label)}»`);
  return hit;
}

const accessibleLabel = (b: HTMLElement): string =>
  (b.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ")
    .trim();

/** Chooses `iso` (`YYYY-MM-DD`) in the calendar of the date field: opens it, pages to the month, presses the day. */
export function pickDate(label: string | RegExp, iso: string): void {
  fireEvent.click(dateTrigger(label));
  const [prev, next] = Array.from(document.querySelectorAll<HTMLElement>(".ws-calendar-nav"));
  const day = () => document.querySelector<HTMLElement>(`[data-day="${iso}"]`);
  const shown = () => document.querySelector<HTMLElement>("[data-day]")!.dataset.day!.slice(0, 7);
  for (let i = 0; i < 240 && !day(); i += 1) fireEvent.click(shown() > iso.slice(0, 7) ? prev! : next!);
  fireEvent.click(day()!);
}

/** The date a `DateField` shows as text (its value in the locale's format, without «· сьогодні»). */
export const dateText = (label: string | RegExp): string => dateTrigger(label).textContent ?? "";
