import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider, useT } from "@willowsum/i18n";
import { Stepper } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, resetAuthState } from "../auth/testing.tsx";
import type { WizardStep } from "./useStepRow.ts";
import { useWizardRow } from "./useStepRow.ts";

/**
 * IMP-08@main-flows AC 26 (#1793, CMP-14@main-flows «Повернення на ранній крок»): the row that gains «Категорії» marks it
 * «!» («є нове») and blocks «Застосувати» until the step is opened. The hook is the one the steps use; the page around it
 * is the same `Stepper` and a button standing for «Застосувати». Synthetic batch; every request is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const batch = {
  id: BATCH,
  name: null,
  state: "needs-review",
  version: 1,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
  fileList: [{ id: F1, name: "Моно.csv", status: "accepted" }],
};

const acc = (key: string) => ({ parts: [{ fileId: F1, key }], name: key });
function server(applicable: boolean, accounts: string[] = ["a0"], accountsDelayMs = 0) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}/accounts`]: async () => {
      if (accountsDelayMs > 0) await new Promise((r) => setTimeout(r, accountsDelayMs));
      return { status: 200, body: { accounts: accounts.map(acc) } };
    },
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    // CMP-14@main-flows: an earlier step is marked done only by the server's readiness.
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({
      status: 200,
      body: { files: [{ fileId: F1, state: "parsed" }] },
    }),
    [`GET /v1/import/batches/${BATCH}/readiness`]: () => ({
      status: 200,
      body: { ready: true, refusals: [] },
    }),
    [`GET /v1/import/batches/${BATCH}/files/${F1}/categories`]: () => ({
      status: 200,
      body: { applicable, categories: [], mode: "carry" },
    }),
  });
}

function Probe({ at, files }: { at: WizardStep; files?: string[] }) {
  const t = useT();
  const { row, steps, blocked } = useWizardRow(t, BATCH, at, files);
  return (
    <>
      <Stepper size="page" steps={steps} onSelect={() => undefined} label="row" />
      <button type="button" disabled={blocked}>
        apply
      </button>
      <output data-testid="ids">
        {row
          .filter((r) => !r.skipped)
          .map((r) => r.id)
          .join(",")}
      </output>
    </>
  );
}

const show = (
  applicable: boolean,
  at: WizardStep,
  files?: string[],
  accounts?: string[],
  accountsDelayMs = 0,
) =>
  render(
    <I18nProvider initialLocale="en">
      <AuthApiProvider value={server(applicable, accounts, accountsDelayMs).client}>
        <Probe at={at} {...(files ? { files } : {})} />
      </AuthApiProvider>
    </I18nProvider>,
  );
const rowIds = (n: number) => waitFor(() => expect(screen.getByTestId("ids").textContent).toHaveLength(n));
const categoriesStep = () => screen.getByRole("button", { name: /Categories/ });
const applyDisabled = () => (screen.getByRole("button", { name: "apply" }) as HTMLButtonElement).disabled;
const NO_CAT = "files,accounts,review,result".length;
const WITH_CAT = "files,accounts,categories,review,result".length;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  window.localStorage.clear();
});
afterEach(cleanup);

describe("IMP-08@main-flows AC26 (#1793): the «!» on a step the row gained", () => {
  it("IMP-08@main-flows AC26: the row gained «Категорії» after a return — the step has «!» («є нове») and «Застосувати» is unavailable until the step is opened", async () => {
    show(false, "accounts");
    await rowIds(NO_CAT);
    cleanup();
    show(true, "review");
    await rowIds(WITH_CAT);
    await waitFor(() => expect(categoriesStep().getAttribute("data-state")).toBe("error"));
    expect(categoriesStep().textContent).toContain("has something new");
    expect(applyDisabled()).toBe(true);
    cleanup();
    show(true, "categories");
    await rowIds(WITH_CAT);
    cleanup();
    show(true, "review");
    await rowIds(WITH_CAT);
    await waitFor(() => expect(applyDisabled()).toBe(false));
    expect(categoriesStep().getAttribute("data-state")).toBe("done");
  });

  it("IMP-08@main-flows AC25: a row that had «Категорії» from the first pass is never marked, and a file added while «Файли» is still open does not mark it", async () => {
    show(true, "files", [F1]);
    await rowIds(WITH_CAT);
    expect(applyDisabled()).toBe(false);
    cleanup();
    show(true, "accounts");
    await rowIds(WITH_CAT);
    expect(categoriesStep().getAttribute("data-state")).not.toBe("error");
    expect(applyDisabled()).toBe(false);
  });

  it("IMP-08@main-flows AC26: the user's parse drops the column again — the row loses the step and the mark with it", async () => {
    show(false, "accounts");
    await rowIds(NO_CAT);
    cleanup();
    show(true, "review");
    await waitFor(() => expect(applyDisabled()).toBe(true));
    cleanup();
    show(false, "review");
    await rowIds(NO_CAT);
    await waitFor(() => expect(applyDisabled()).toBe(false));
  });
});

describe("IMP-09@main-flows AC1: «Рахунки» after a re-read that brought an account", () => {
  const accountsStep = () => screen.getByRole("button", { name: /Accounts/ });
  it("IMP-09@main-flows AC1: after the editor's save the batch has an account «Рахунки» has not shown — that step has «!» («є нове») and «Застосувати» is unavailable until it is opened", async () => {
    show(false, "accounts", undefined, ["a0"]);
    await rowIds(NO_CAT);
    await waitFor(() =>
      expect(window.localStorage.getItem(`ws.import.row.${BATCH}`)).toContain('"accounts":["'),
    );
    cleanup();
    show(false, "review", undefined, ["a0", "a1"]);
    await waitFor(() => expect(accountsStep().textContent).toMatch(/new/i));
    expect(applyDisabled()).toBe(true);
    cleanup();
    show(false, "accounts", undefined, ["a0", "a1"]);
    await rowIds(NO_CAT);
    cleanup();
    show(false, "review", undefined, ["a0", "a1"]);
    await rowIds(NO_CAT);
    await waitFor(() => expect(applyDisabled()).toBe(false));
  });

  it("IMP-09@main-flows AC1: the account list answers after the categories — the account rows «Рахунки» showed stay remembered, so the new one still marks the step «!» and «Застосувати» waits", async () => {
    show(false, "accounts", undefined, ["a0"]);
    await rowIds(NO_CAT);
    await waitFor(() =>
      expect(window.localStorage.getItem(`ws.import.row.${BATCH}`)).toContain('"accounts":["'),
    );
    cleanup();
    show(false, "review", undefined, ["a0", "a1"], 300);
    await rowIds(NO_CAT);
    await waitFor(() => expect(accountsStep().textContent).toMatch(/new/i), { timeout: 2000 });
    expect(applyDisabled()).toBe(true);
  });
});
