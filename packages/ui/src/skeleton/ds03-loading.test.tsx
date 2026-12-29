import { act, cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { motion } from "../tokens/index.ts";
import { Skeleton } from "./Skeleton.tsx";

/**
 * DS-03@poc в) FR 12: the loading text. The container says «Завантаження» once; «Ще завантажується…» becomes visible
 * at 10 s, not before. The skeleton itself is CMP-22 (`Skeleton.test.tsx`).
 */
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const statusTexts = () => screen.getAllByRole("status").map((s) => s.textContent);

describe("DS-03@poc в) loading", () => {
  it("DS-03@poc FR 12: the container announces «Завантаження» once; «Ще завантажується…» is not shown at 9 999 ms and is shown at 10 s", () => {
    vi.useFakeTimers();
    render(
      <I18nProvider>
        <Skeleton variant="row" lines={3} />
      </I18nProvider>,
    );
    act(() => vi.advanceTimersToNextFrame());
    expect(statusTexts()).toEqual(["Завантаження"]);

    expect(motion["duration-skeleton-slow"]).toBe(10_000);
    act(() => vi.advanceTimersByTime(9999 - 16));
    expect(screen.queryByText("Ще завантажується…")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    const slow = screen.getByText("Ще завантажується…");
    // Visible text, not a second announcement: still one live region with the one word.
    expect(slow.classList.contains("ws-visually-hidden")).toBe(false);
    expect(slow.closest("[aria-live],[role=status],[aria-hidden=true]")).toBeNull();
    expect(statusTexts()).toEqual(["Завантаження"]);

    // Waiting longer adds nothing more.
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getAllByText("Ще завантажується…")).toHaveLength(1);
    expect(statusTexts()).toEqual(["Завантаження"]);
  });

  it("DS-03@poc FR 12: in English the same two texts come from the catalogue", () => {
    vi.useFakeTimers();
    render(
      <I18nProvider initialLocale="en">
        <Skeleton variant="text" />
      </I18nProvider>,
    );
    act(() => vi.advanceTimersToNextFrame());
    expect(statusTexts()).toEqual(["Loading"]);
    act(() => vi.advanceTimersByTime(motion["duration-skeleton-slow"]));
    expect(screen.getByText("Still loading…")).toBeTruthy();
  });
});
