import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Banner, BannerStack, groupBanners, type BannerItem } from "./Banner.tsx";

afterEach(cleanup);

/** The Button's own hidden live region is also a `status`, so the banners are found by their class and checked by role. */
const banners = (role: "status" | "alert" = "status") =>
  Array.from(document.querySelectorAll<HTMLElement>(".ws-banner")).filter(
    (b) => b.getAttribute("role") === role,
  );
const first = () => banners()[0]!;

const merged = (count: number) => `${count} підключення потребують дії`;
const conn = (id: string, tone: BannerItem["tone"] = "warning"): BannerItem => ({
  id,
  tone,
  title: `Підключення ${id} потребує дії`,
  action: { label: "Відкрити", onAction: () => undefined },
});

describe("Banner (CMP-19@PoC)", () => {
  it("CMP-19@PoC AC1: a failed subscription payment is an `error` banner with «✕», «Помилка» in the heading and the action «Оновити спосіб оплати», announced at once", () => {
    const onAction = vi.fn();
    render(
      <Banner
        tone="error"
        title="Помилка оплати підписки"
        text="Банк відхилив платіж."
        action={{ label: "Оновити спосіб оплати", onAction }}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-tone")).toBe("error");
    expect(alert.querySelector(".ws-banner-title")!.textContent).toMatch(/^Помилка/);
    expect(alert.querySelector(".ws-banner-marker")!.getAttribute("aria-hidden")).toBe("true");
    expect(alert.querySelector(".ws-banner-marker svg")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Оновити спосіб оплати" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(banners()).toHaveLength(0);
  });

  it("CMP-19@PoC AC2: three connections that need action are one banner «3 підключення потребують дії», not three", () => {
    render(<BannerStack banners={[conn("a"), conn("b"), conn("c")]} mergedTitle={merged} />);
    expect(banners()).toHaveLength(1);
    expect(first().textContent).toContain("3 підключення потребують дії");
    expect(first().getAttribute("data-count")).toBe("3");
    expect(screen.queryByText("Підключення a потребує дії")).toBeNull();
  });

  it('CMP-19@PoC AC3: an `info` banner is announced politely (`role="status"`), not as an alert', () => {
    render(<Banner tone="info" title="Імпорт завершено" />);
    const status = first();
    expect(status.getAttribute("data-tone")).toBe("info");
    expect(screen.queryByRole("alert")).toBeNull();
    // Every tone but `error` is polite.
    cleanup();
    for (const tone of ["success", "warning"] as const) {
      render(<Banner tone={tone} title="Заголовок" />);
      expect(first().getAttribute("data-tone")).toBe(tone);
      cleanup();
    }
  });

  it("CMP-19@PoC AC4: the page banner «Підключення потребує дії» has the «!» marker and a small 32 px action button, no coloured edge", () => {
    render(
      <Banner
        tone="warning"
        title="Підключення потребує дії"
        action={{ label: "Відкрити", onAction: () => undefined }}
      />,
    );
    const banner = first();
    expect(banner.getAttribute("data-variant")).toBe("page");
    expect(banner.querySelector(".ws-banner-marker .ws-icon")).not.toBeNull();
    const button = screen.getByRole("button", { name: "Відкрити" });
    expect(button.className).toMatch(/ws-button-sm|sm/);
    expect(banner.querySelector(".ws-banner-action")).not.toBeNull();
    // Tone is shown by the marker and the words: the frame is the same for all tones (the styles test checks the CSS).
    expect(banner.getAttribute("style")).toBeNull();
  });

  it("CMP-19@PoC AC5: the inline banner in a dialog has a 16 px «i», one action at most and no close button", () => {
    render(
      <Banner
        inline
        tone="info"
        title="Залишки не збігаються"
        text="Коригування змінить залишок рахунку."
        onDismiss={() => undefined}
        closeLabel="Закрити повідомлення"
      />,
    );
    const banner = first();
    expect(banner.getAttribute("data-variant")).toBe("inline");
    expect(banner.querySelector(".ws-banner-marker .ws-icon")!.getAttribute("data-size")).toBe("16");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("DS-07@PoC FR 3: the banner has a tone marker, a heading, text and at most one action; the marker is not the only sign (heading words)", () => {
    render(
      <Banner
        tone="warning"
        title="Частина даних не оновлена"
        text="Банк недоступний."
        action={{ label: "Повторити", onAction: () => undefined }}
      />,
    );
    const banner = first();
    expect(banner.querySelector(".ws-banner-marker")).not.toBeNull();
    expect(banner.querySelector(".ws-banner-title")!.textContent).toBe("Частина даних не оновлена");
    expect(banner.querySelector(".ws-banner-text")!.textContent).toBe("Банк недоступний.");
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("DS-07@PoC EC2: a banner without an action is the frame, the tone marker and the heading, with no button", () => {
    render(<Banner tone="success" title="Імпорт завершено" />);
    const banner = first();
    expect(banner.querySelector(".ws-banner-marker")).not.toBeNull();
    expect(banner.textContent).toBe("Імпорт завершено");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("DS-03@PoC FR 10: a banner is a marker, a heading and usually one action, its text wraps; banners of one tone merge with a count", () => {
    render(
      <Banner
        tone="warning"
        title="Заголовок"
        text={"Дуже довгий текст ".repeat(20)}
        action={{ label: "Дія", onAction: () => undefined }}
      />,
    );
    expect(first().querySelectorAll("button")).toHaveLength(1);
    cleanup();
    const groups = groupBanners([conn("a"), conn("b", "error"), conn("c"), conn("a")]);
    expect(groups.map((g) => [g.tone, g.items.length])).toEqual([
      ["warning", 2],
      ["error", 1],
    ]);
    render(<BannerStack banners={[conn("a"), conn("b", "error"), conn("c")]} mergedTitle={merged} />);
    expect(screen.getByRole("alert").textContent).toContain("Підключення b потребує дії");
    expect(first().textContent).toContain("2 підключення потребують дії");
  });

  it("DS-03@PoC AC9: three `warning` banners about different connections show one banner with the counter «3»", () => {
    render(
      <BannerStack banners={[conn("a"), conn("b"), conn("c")]} mergedTitle={(n) => `Потребують дії: ${n}`} />,
    );
    expect(banners()).toHaveLength(1);
    expect(first().getAttribute("data-count")).toBe("3");
    expect(first().textContent).toContain("3");
  });

  it("CMP-19@PoC «Стани»: the action in its loading state is busy and ignores presses; «×» closes the banner for good and has its name", () => {
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    const { rerender } = render(
      <Banner
        tone="info"
        title="Імпорт"
        action={{ label: "Відкрити", onAction, loading: true }}
        onDismiss={onDismiss}
        closeLabel="Закрити повідомлення"
      />,
    );
    const action = screen.getByRole("button", { name: /Відкрити/ });
    expect(action.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(action);
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Закрити повідомлення" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(banners()).toHaveLength(0);
    rerender(<Banner tone="info" title="Імпорт" onDismiss={onDismiss} closeLabel="Закрити повідомлення" />);
    expect(banners()).toHaveLength(0);
  });

  it("CMP-19@PoC «Клавіатура»: the action and «×» are reachable by Tab, in that order", () => {
    render(
      <Banner
        tone="warning"
        title="Х"
        action={{ label: "Дія", onAction: () => undefined }}
        onDismiss={() => undefined}
        closeLabel="Закрити повідомлення"
      />,
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "Дія",
      "Закрити повідомлення",
    ]);
    for (const b of buttons) expect(b.getAttribute("tabindex")).not.toBe("-1");
  });
  it("CMP-19@PoC «Стани»: an action that leads to a page is a link; an unavailable action says why beside it; a screen adds a link or a bar under the text and may name the region", () => {
    const onAction = vi.fn();
    render(
      <>
        <Banner
          tone="warning"
          title="План з дефіцитом"
          action={{ label: "Відкрити «План»", href: "#/plan" }}
        />
        <Banner
          tone="success"
          title="Готово"
          label="Масова дія"
          action={{ label: "Відмінити", onAction, disabledReason: "Час минув." }}
        >
          <a href="#/import">Результат останнього імпорту</a>
        </Banner>
      </>,
    );
    expect(screen.getByRole("link", { name: "Відкрити «План»" }).getAttribute("href")).toBe("#/plan");
    const undo = screen.getByRole("button", { name: "Відмінити" });
    expect(undo.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(undo);
    expect(onAction).not.toHaveBeenCalled();
    expect(screen.getByText("Час минув.")).toBeTruthy();
    const named = screen.getByRole("status", { name: "Масова дія" });
    expect(named.textContent).toContain("Результат останнього імпорту");
    expect(named.querySelector(".ws-banner-body a")).not.toBeNull(); // in the text column, not beside the action
  });
});
