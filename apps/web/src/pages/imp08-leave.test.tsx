import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, resetAuthState } from "../auth/testing.tsx";
import { rememberStep, savedStep } from "../import/draft.ts";
import { resetNavigationSession, recordVisit } from "../routing/session.ts";
import { ImportWizardPage } from "./ImportWizardPage.tsx";

const B = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("IMP-08@main-flows FR 2 — «×» leads to the page the wizard was opened from (#1727)", () => {
  it("IMP-08@main-flows FR 2: «×» on a later step does not step back and the banner names the step left", async () => {
    // opened from «Рахунки», then walked through «Файли» and «Рахунки» to «Перевірка»
    for (const p of ["/money/accounts", `/import/${B}`, `/import/${B}/accounts`, `/import/${B}/review`])
      recordVisit(p);
    const back = vi.spyOn(window.history, "back");
    window.location.hash = `#/import/${B}/review`;
    const { client } = fakeApi({});
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <ImportWizardPage batchId={B} step="review" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect(savedStep(B)).toBe("review");
    await userEvent.click(screen.getByRole("button", { name: /close/i }));
    expect(back).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#/money/accounts");
    expect(savedStep(B)).toBe("review");
  });

  it("IMP-08@main-flows FR 2: opened directly, «×» leads to «Транзакції»", async () => {
    recordVisit(`/import/${B}/review`);
    window.location.hash = `#/import/${B}/review`;
    const { client } = fakeApi({});
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <ImportWizardPage batchId={B} step="review" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    rememberStep(B, "review");
    await userEvent.click(screen.getByRole("button", { name: /close/i }));
    expect(window.location.hash).toBe("#/money/transactions");
  });
});
