import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { armApply } from "./applyIntent.ts";
import { ReadAgainPanel } from "./ReadAgainPanel.tsx";
import { holdPicks, picksOf } from "./reimport/sheetDecisions.ts";

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const ACC = "00000000-0000-4000-8000-000000000a01";
const TX = "00000000-0000-4000-8000-0000000000c1";
const BASE = `/v1/import/batches/${BATCH}`;
const SHEET = "/v1/import/sheet-decisions";
const ok = (body: unknown): Reply => ({ status: 200, body });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(() => cleanup());

for (const [name, down] of [
  ["500", () => problem(500, "INTERNAL")],
  ["503", () => problem(503, "MODULE_UNAVAILABLE")],
  ["a lost connection", (): Reply => "network"],
] as const)
  it(`ENG-08@engine FR 16: a readiness check that fails (${name}) keeps the person's «Як є» for the retry`, async () => {
    let failing = true;
    // No file of this batch has to be read again.
    const f = fakeApi({
      [`GET ${BASE}`]: () =>
        ok({
          id: BATCH,
          state: "needs-review",
          version: 1,
          files: { accepted: 1, rejected: 0 },
          fileList: [
            {
              id: F1,
              position: 1,
              fileName: "synthetic.csv",
              status: "accepted",
              format: "csv",
              sizeBytes: 9,
            },
          ],
        }),
      [`GET ${BASE}/readiness`]: () =>
        failing ? down() : ok({ ready: true, refusals: [], codes: [], files: [] }),
      [`GET ${BASE}/files/${F1}/comparison`]: () =>
        ok({
          reimport: true,
          missing: [],
          counts: { all: 1, changed: 1, new: 0, missing: 0, unchanged: 0 },
          rows: [
            {
              row: 2,
              accountId: ACC,
              kind: "changed",
              of: TX,
              field: "amount",
              take: "sheet",
              yourChange: false,
              fingerprint: "synthetic-print-1",
              sheet: {
                date: "2026-05-03",
                amount: { amount: "-12.50", currency: "EUR" },
                description: "x",
                category: null,
              },
            },
          ],
        }),
      [`POST ${SHEET}`]: () => ok({ applied: 1 }),
      [`POST ${BASE}/apply`]: () => problem(500, "INTERNAL"),
    });
    holdPicks(BATCH, F1, new Map([["row:2", "as-is"]]));
    armApply(BATCH);
    renderAt(`#${importPath(BATCH, "result")}`, f.client);
    const sent = () => f.calls.filter((c) => c.method === "POST" && c.path === SHEET);
    const retry = await screen.findByRole("button", { name: "Спробувати ще раз" });
    expect(sent()).toEqual([]);
    failing = false;
    fireEvent.click(retry);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]!.body).toEqual({
      decisions: [{ kind: "take", transactionId: TX, fingerprint: "synthetic-print-1", take: "as-is" }],
    });
  });

it("ENG-08@engine FR 16: the picks of a file to read again are dropped, those of another file stay", async () => {
  const F2 = "00000000-0000-4000-8000-0000000000f2";
  const file = (id: string, position: number) => ({
    id,
    position,
    fileName: `synthetic-${position}.csv`,
    status: "accepted",
    format: "csv",
    sizeBytes: 9,
  });
  const f = fakeApi({
    [`GET ${BASE}`]: () =>
      ok({
        id: BATCH,
        state: "needs-review",
        version: 1,
        files: { accepted: 2, rejected: 0 },
        fileList: [file(F1, 1), file(F2, 2)],
      }),
    [`GET ${BASE}/parse`]: () =>
      ok({
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: 2, failed: 0 },
        files: [
          { fileId: F1, position: 1, state: "parsed", readAgain: true },
          { fileId: F2, position: 2, state: "parsed" },
        ],
      }),
  });
  holdPicks(BATCH, F1, new Map([["row:2", "sheet"]]));
  holdPicks(BATCH, F2, new Map([["row:2", "as-is"]]));
  render(
    <I18nProvider initialLocale="uk">
      <AuthApiProvider value={f.client}>
        <ReadAgainPanel batchId={BATCH} onRead={() => {}} />
      </AuthApiProvider>
    </I18nProvider>,
  );
  await screen.findByText("synthetic-1.csv");
  expect(picksOf(BATCH, F1).size).toBe(0);
  expect(picksOf(BATCH, F2).get("row:2")).toBe("as-is");
});
