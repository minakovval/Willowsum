import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { problem, resetAuthState } from "../auth/testing.tsx";
import { ImportWizardPage } from "../pages/ImportWizardPage.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import type { ImportStep } from "../routing/routes.ts";
import { BATCH, F1, wizardApi, type Model } from "./imp08-refusals.testing.ts";

/**
 * CMP-14@main-flows «Крок, якого може не бути», IMP-08@main-flows FR 1 (owner acceptance of main-flows): every screen of
 * the wizard shows the same five steps — Файли, Рахунки, Категорії, Перевірка, Готово — from the first render, and marks
 * a step done only by the server's readiness. Synthetic batch.
 */
const NAMES = ["Файли", "Рахунки", "Категорії", "Перевірка", "Готово"];

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  window.localStorage.clear();
});
afterEach(cleanup);

const show = (step: ImportStep, model: Model) => {
  const api = wizardApi(model);
  render(
    <I18nProvider initialLocale="uk">
      <AuthApiProvider value={api.client}>
        <ImportWizardPage batchId={BATCH} step={step} />
      </AuthApiProvider>
    </I18nProvider>,
  );
};
const items = () => within(screen.getByRole("list", { name: /Кроки/ })).getAllByRole("listitem");
const names = () => items().map((li) => li.querySelector(".ws-stepper-label")!.firstChild!.textContent);
const state = (i: number) => items()[i]!.querySelector("[data-state]")!.getAttribute("data-state");

describe("CMP-14@main-flows: the same five steps on every screen", () => {
  it.each(["files", "accounts", "categories", "review", "result"] as const)(
    "CMP-14@main-flows, IMP-08@main-flows FR 1: «%s» has the five steps in order from the first render, with and without categories",
    async (step) => {
      for (const categories of [false, true]) {
        show(step, { accountId: null, categories });
        expect(names()).toEqual(NAMES);
        if (categories) await waitFor(() => expect(screen.queryByText("не потрібен")).toBeNull());
        expect(names()).toEqual(NAMES);
        cleanup();
      }
    },
  );

  it("CMP-14@main-flows AC3: without the user's category column «Категорії» says it is not needed and has no done mark", async () => {
    show("review", { accountId: null, categories: false });
    expect(await screen.findByText("не потрібен")).toBeTruthy();
    expect(names()).toEqual(NAMES);
    expect(state(2)).toBe("unavailable");
  });

  it("CMP-14@main-flows: an earlier step with undecided accounts is not marked done; a settled one is", async () => {
    show("result", {
      accountId: null,
      categories: true,
      refusals: [{ code: "file-accounts", files: [] }],
    });
    await waitFor(() => expect(state(0)).toBe("done"));
    expect(state(1)).toBe("available");
    expect(state(2)).toBe("done");
    expect(state(3)).toBe("available");
    cleanup();
    show("result", { accountId: null, categories: true });
    await waitFor(() => expect(state(1)).toBe("done"));
  });

  it("CMP-14@main-flows: «Категорії» whose list cannot be read is neither done nor «не потрібен»", async () => {
    const path = `GET /v1/import/batches/${BATCH}/files/${F1}/categories`;
    show("review", { accountId: null, over: { [path]: () => problem(500, "INTERNAL") } });
    await waitFor(() => expect(state(1)).toBe("done"));
    expect(state(2)).toBe("available");
    expect(screen.queryByText("не потрібен")).toBeNull();
  });

  it("CMP-14@main-flows: with no file read no step is marked done", async () => {
    show("review", { accountId: null, state: "failed" });
    await screen.findByText("Жоден файл ще не прочитано");
    // The mark comes from reads of the row's own, answered after the step's.
    await new Promise((r) => setTimeout(r, 100));
    for (const i of [0, 1, 2, 4]) expect(state(i)).not.toBe("done");
  });

  it.each(["files", "accounts", "categories", "review", "result"] as const)(
    "CMP-14@main-flows «Кроки · стани»: «%s» shows the row in the page size",
    (step) => {
      show(step, { accountId: null, categories: true });
      expect(screen.getByRole("list", { name: /Кроки/ }).getAttribute("data-size")).toBe("page");
    },
  );
});
