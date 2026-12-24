import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, resetAuthState } from "../auth/testing.tsx";
import { diffStepRow, finishBlocked } from "@willowsum/ui";
import { stepRow } from "../import/useStepRow.ts";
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

describe("IMP-08@main-flows AC22, AC25, AC26 — the step row and the step the draft is kept on", () => {
  const t = (key: string) => key;
  // The steps with something to do; the row itself is always the five (CMP-14@main-flows «Крок, якого може не бути»).
  const ids = (categories: boolean) =>
    stepRow(t, categories)
      .filter((r) => !r.skipped)
      .map((r) => r.id as string);

  it("IMP-08@main-flows AC22: moving to a step saves it on the server, and «×» leaves the draft on that step", async () => {
    recordVisit("/money/accounts");
    recordVisit(`/import/${B}/categories`);
    window.location.hash = `#/import/${B}/categories`;
    const api = fakeApi({
      "PUT /v1/import/draft/step": { status: 200, body: { batchId: B, step: "categories" } },
    });
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={api.client}>
          <ImportWizardPage batchId={B} step="categories" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: /close/i }));
    expect(window.location.hash).toBe("#/money/accounts");
    expect(api.calls.filter((c) => c.method === "PUT" && c.path === "/v1/import/draft/step")).toEqual([
      expect.objectContaining({ body: { batchId: B, step: "categories" } }),
    ]);
  });

  it("IMP-08@main-flows AC22: a step that cannot be saved on the server leaves the wizard working and the step kept on this device", async () => {
    window.location.hash = `#/import/${B}/accounts`;
    const api = fakeApi({
      "PUT /v1/import/draft/step": { status: 503, body: { code: "MODULE_UNAVAILABLE" } },
    });
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={api.client}>
          <ImportWizardPage batchId={B} step="accounts" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    await screen.findByRole("button", { name: /close/i });
    expect(savedStep(B)).toBe("accounts");
  });

  it("IMP-08@main-flows AC25: a table with the category column makes the row «Файли · Рахунки · Категорії · Перевірка · Готово»", () => {
    expect(ids(true)).toEqual(["files", "accounts", "categories", "review", "result"]);
    expect(ids(false)).toEqual(["files", "accounts", "review", "result"]);
  });

  it("IMP-08@main-flows AC26: the row gaining «Категорії» is marked «!», and «Застосувати» is blocked until that step is opened", () => {
    const diff = diffStepRow(ids(false), ids(true));
    expect(diff).toEqual({ added: ["categories"], removed: [], changed: true });
    expect(finishBlocked([{ hasNew: false }, { hasNew: diff.added.includes("categories") }])).toBe(true);
    expect(finishBlocked([{ hasNew: false }, { hasNew: false }])).toBe(false);
  });
});
