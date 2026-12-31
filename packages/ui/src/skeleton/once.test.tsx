import { act, cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { Skeleton } from "./Skeleton.tsx";
import { LoadingScope } from "./useLoadingNotice.tsx";

/** UX-09 (ux-guide 12.2): «Ще завантажується…» and «Завантаження» once on a page, however many skeletons it has. */
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const slowLines = () => screen.queryAllByText("Ще завантажується…");
const announced = () => screen.getAllByRole("status").filter((s) => s.textContent === "Завантаження");

describe("UX-09: several skeletons on one page", () => {
  const page = (first: boolean) => (
    <I18nProvider>
      {first ? <Skeleton key="a" variant="row" className="a" /> : null}
      <Skeleton key="b" variant="text" className="b" />
      <Skeleton key="c" variant="block" className="c" />
    </I18nProvider>
  );

  it("UX-09: only the first skeleton still loading has the slow line, and the loading is announced once", () => {
    vi.useFakeTimers();
    const view = render(page(true));
    act(() => vi.advanceTimersToNextFrame());
    expect(announced()).toHaveLength(1);
    act(() => vi.advanceTimersByTime(10_000));
    expect(slowLines()).toHaveLength(1);
    expect(slowLines()[0]!.closest(".a")).toBeTruthy();
    // The first block arrives: the line passes to the next one still loading, without a second announcement.
    view.rerender(page(false));
    act(() => vi.advanceTimersToNextFrame());
    expect(slowLines()).toHaveLength(1);
    expect(slowLines()[0]!.closest(".b")).toBeTruthy();
    expect(announced()).toHaveLength(0);
  });

  it("UX-09: a LoadingScope (a specimen of the gallery) has its own slow line and announcement", () => {
    vi.useFakeTimers();
    render(
      <I18nProvider>
        <Skeleton variant="row" className="a" />
        <LoadingScope>
          <Skeleton variant="row" className="b" />
        </LoadingScope>
      </I18nProvider>,
    );
    act(() => vi.advanceTimersToNextFrame());
    expect(announced()).toHaveLength(2);
    act(() => vi.advanceTimersByTime(10_000));
    expect(slowLines().map((line) => line.closest(".a, .b")!.classList.contains("a"))).toEqual([true, false]);
  });
});
