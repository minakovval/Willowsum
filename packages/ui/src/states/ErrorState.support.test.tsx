import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { useState } from "react";
import { ErrorState } from "./ErrorState.tsx";

afterEach(cleanup);

const wrap = (ui: React.ReactElement) => render(<I18nProvider>{ui}</I18nProvider>);

/** A place of use: counts the failed retries (every retry fails) and opens «Довідка і підтримка» with the code. */
function Place({ onSupport }: { onSupport: (code: string | undefined) => void }) {
  const [failed, setFailed] = useState(0);
  return (
    <ErrorState
      text="Не вдалося завантажити рахунки"
      code="7f3a-91c2"
      failedRetries={failed}
      onRetry={() => setFailed((n) => n + 1)}
      onSupport={onSupport}
    />
  );
}

describe("ErrorState: «Довідка і підтримка» (CMP-24@accounts)", () => {
  it("CMP-24@accounts AC2: after three failed retries «Довідка і підтримка» becomes the main action, «Спробувати ще раз» stays, and the form gets the request code", () => {
    const onSupport = vi.fn();
    wrap(<Place onSupport={onSupport} />);
    const support = () => screen.getByRole("button", { name: "Довідка і підтримка" });
    const retry = () => screen.getByRole("button", { name: "Спробувати ще раз" });
    // First error and the first two failed retries: support is a second action only.
    for (let i = 0; i < 3; i += 1) {
      expect(support().className).not.toContain("ws-button-primary");
      fireEvent.click(retry());
    }
    expect(support().className).toContain("ws-button-primary");
    expect(retry().className).not.toContain("ws-button-primary");
    // The primary action comes first in the reading order; the code is kept on screen.
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
    expect(buttons).toEqual(["Довідка і підтримка", "Спробувати ще раз"]);
    expect(screen.getByText("Код: 7f3a-91c2")).toBeTruthy();
    fireEvent.click(support());
    expect(onSupport).toHaveBeenCalledWith("7f3a-91c2");
  });

  it("CMP-24@accounts states: without a support handler (the PoC) there is no support button, even after many failed retries", () => {
    wrap(<ErrorState text="Не вдалося" code="C-1" failedRetries={5} onRetry={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Довідка і підтримка" })).toBeNull();
    expect(screen.getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
  });

  it("CMP-24@accounts states: the support button is reachable by Tab and the retry in progress keeps it available", () => {
    wrap(
      <ErrorState
        text="Не вдалося"
        code="C-1"
        retrying
        failedRetries={3}
        onRetry={() => undefined}
        onSupport={() => undefined}
      />,
    );
    const support = screen.getByRole("button", { name: "Довідка і підтримка" });
    support.focus();
    expect(document.activeElement).toBe(support);
    expect(support.getAttribute("aria-busy")).toBeNull();
    expect(screen.getByRole("button", { name: /Спробувати ще раз/ }).getAttribute("aria-busy")).toBe("true");
  });
});
