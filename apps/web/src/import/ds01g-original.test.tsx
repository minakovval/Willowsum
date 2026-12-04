import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import { renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { maskTail } from "./FilesStep.tsx";
import { markedRowOf } from "./OriginalPane.tsx";
import { POLLING } from "./useImportStep.ts";

/**
 * DS-01@PoC FR 17, AC10 (row 21 ґ of wave 3; S-170 «Рахунок і файли», canvas PocMoneyImport1 and its «Тексти»; the
 * pane is S-171's): beside the question «Оберіть рахунок» the original of the file as it is, and the row the account was
 * read from marked in the original and in what was recognised. Synthetic files and accounts only.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "import.css"), "utf8");
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const SAVINGS = "00000000-0000-4000-8000-000000000002";
const CURRENT = "00000000-0000-4000-8000-000000000001";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";

const account = (id: string, name: string, last4: string) => ({
  id,
  kind: "current",
  group: "cash",
  name,
  institution: null,
  number: { last4, masked: `••${last4}` },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-02",
  favourite: false,
  inProfileCurrency: null,
  currencies: [],
  creditCard: null,
  loan: null,
});
const batch = (state = "parsed") => ({
  id: BATCH,
  name: null,
  state,
  version: 1,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  files: { accepted: 2, rejected: 0 },
});
const file = (id: string, fileName: string) => ({
  id,
  position: 1,
  fileName,
  status: "accepted",
  format: "xlsx",
  sizeBytes: 88_000,
  rejectionCode: null,
  createdAt: "2026-11-02T10:00:00Z",
  rejection: null,
});
const parsed = (fileId: string, accountId: string | null, detected: unknown) => ({
  fileId,
  position: 1,
  state: "parsed",
  refusal: null,
  recipe: null,
  accountId,
  engineVersion: "1",
  rowCount: 6,
  checks: null,
  history: null,
  previousFileId: null,
  detected,
});

const ORIGINAL = (id: string) => `GET /v1/import/batches/{b}/files/${id}/review/original`;
const original = {
  page: 1,
  pages: 1,
  lines: 4,
  headerRow: 2,
  columns: 3,
  width: 3,
  rows: [
    { row: 1, cells: ["Виписка за жовтень", "", ""] },
    { row: 2, cells: ["Дата", "Опис", "Сума"] },
    { row: 3, cells: ["Рахунок", "UA••••••••••••••••••••1180", "EUR"] },
    { row: 4, cells: ["02.10.2026", "SILPO 0457", "-42.80"] },
  ],
};

function mount(over: Record<string, Reply | (() => Reply)> = {}) {
  let chosen = false;
  const sent: string[] = [];
  const handlers: Record<string, Reply | (() => Reply)> = {
    "GET /v1/accounts": {
      status: 200,
      body: {
        items: [account(CURRENT, "Поточний", "4417"), account(SAVINGS, "Ощадний", "1180")],
        nextCursor: null,
      },
    },
    "GET /v1/import/batches/{b}": {
      status: 200,
      body: { ...batch(), fileList: [file(F1, "export (3).xlsx"), file(F2, "mono-oct.csv")] },
    },
    "GET /v1/import/batches/{b}/parse": () => ({
      status: 200,
      body: {
        batch: batch(),
        progress: { pending: 0, parsed: 2, failed: 0 },
        files: [
          parsed(F1, chosen ? SAVINGS : null, {
            bank: "Ощадбанк",
            currency: "EUR",
            mask: "…1180",
            accountMatch: "none",
          }),
          parsed(F2, CURRENT, { bank: "monobank", currency: "UAH", mask: "…4417", accountMatch: "picked" }),
        ],
      },
    }),
    "GET /v1/import/batches/{b}/readiness": () => ({
      status: 200,
      body: chosen
        ? { ready: true, refusals: [], codes: [], files: [] }
        : {
            ready: false,
            codes: ["confirm-account"],
            files: [],
            refusals: [
              {
                code: "confirm-account",
                message: { uk: "Підтвердіть рахунок", en: "Confirm the account" },
                files: [{ fileId: F1, missing: false, reasons: [], suggestedAccountId: SAVINGS }],
              },
            ],
          },
    }),
    "POST /v1/import/batches/{b}/parse": () => {
      chosen = true;
      return { status: 200, body: batch("processing") };
    },
    [ORIGINAL(F1)]: { status: 200, body: original },
    ...over,
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = new URL(request.url).pathname.replace(BATCH, "{b}");
    sent.push(`${request.method} ${path}`);
    const handler = handlers[`${request.method} ${path}`];
    const reply = typeof handler === "function" ? handler() : handler;
    if (reply === undefined) return new Response(null, { status: 599 });
    if (reply === "network") throw new TypeError("Failed to fetch");
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  };
  renderAt(`#/import/${BATCH}`, createAuthClient(fetchImpl as typeof fetch));
  return { sent };
}

const rowOf = async (name: string) => (await screen.findByText(name)).closest("li")!;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 5;
});

describe("DS-01@PoC FR 17, AC10: the original of the file next to the question about the account", () => {
  it("DS-01@PoC AC10: the question «Оберіть рахунок» has the original of that file beside it, and only that file's question", async () => {
    const { sent } = mount();
    const question = await rowOf("export (3).xlsx");
    await within(question).findByRole("combobox", { name: "Рахунок для файлу export (3).xlsx" });
    const grid = await within(question).findByRole("table");
    expect(within(grid).getByText("SILPO 0457")).toBeTruthy();
    // The file whose account is known has no question, so no original beside it.
    expect(within(await rowOf("mono-oct.csv")).queryByRole("table")).toBeNull();
    expect(sent.filter((s) => s.includes("/review/original"))).toEqual([ORIGINAL(F1)]);
  });

  it("DS-01@PoC AC10: the row the account was read from is marked in the original (with words, not colour alone) and in what was recognised", async () => {
    mount();
    const question = await rowOf("export (3).xlsx");
    const grid = await within(question).findByRole("table");
    const marked = grid.querySelectorAll("tr[data-mark]");
    expect(marked).toHaveLength(1);
    expect(marked[0]!.textContent).toContain("UA••••••••••••••••••••1180");
    // A word for a screen reader, since the tint and the bar are not the only sign.
    expect(within(marked[0] as HTMLElement).getByText("Рядок, з якого визначено рахунок:")).toBeTruthy();
    const side = within(question).getByText(/У файлі розпізнано/);
    expect(side.textContent).toBe("У файлі розпізнано: Ощадбанк · EUR · ··1180");
    expect(side.hasAttribute("data-mark")).toBe(true);
    // Both sides name the same characters: the recognised «··1180» is the tail of the marked cell.
    expect(marked[0]!.textContent).toContain("1180");
  });

  it("DS-01@PoC AC10: the tint and the bar of both marks come from tokens, with the same look on both sides", () => {
    expect(css).toMatch(
      /\.imp-orig-grid tr\[data-mark\] th \{[^}]*box-shadow: inset 3px 0 0 var\(--ws-link\)/,
    );
    expect(css).toMatch(
      /\.imp-recognised\[data-mark\] \{[^}]*background: var\(--ws-tint-info\)[^}]*inset 3px 0 0 var\(--ws-link\)/,
    );
    expect(css).toMatch(
      /\.imp-ask \{[^}]*grid-column: 1 \/ -1[^}]*grid-template-columns: minmax\(0, 250px\) minmax\(0, 1fr\)/,
    );
  });

  it("DS-01@PoC FR 17: a file that names no account still shows its original, with nothing marked and a plain sentence", async () => {
    mount({
      "GET /v1/import/batches/{b}/parse": () => ({
        status: 200,
        body: {
          batch: batch(),
          progress: { pending: 0, parsed: 2, failed: 0 },
          files: [parsed(F1, null, { accountMatch: "none" }), parsed(F2, CURRENT, null)],
        },
      }),
    });
    const question = await rowOf("export (3).xlsx");
    const grid = await within(question).findByRole("table");
    expect(grid.querySelectorAll("tr[data-mark]")).toHaveLength(0);
    expect(within(question).getByText("У файлі не знайдено ні номера картки, ні IBAN.")).toBeTruthy();
  });

  it("DS-01@PoC FR 17: when the original cannot be read the question still works — the error offers «Спробувати ще раз» and the account can be chosen", async () => {
    let fail = true;
    mount({
      [ORIGINAL(F1)]: () => (fail ? { status: 500, body: {} } : { status: 200, body: original }),
    });
    const question = await rowOf("export (3).xlsx");
    await within(question).findByText("Не вдалося показати оригінал файлу.");
    fail = false;
    fireEvent.click(within(question).getByRole("button", { name: "Спробувати ще раз" }));
    await within(question).findByRole("table");
    fireEvent.change(within(question).getByRole("combobox", { name: "Рахунок для файлу export (3).xlsx" }), {
      target: { value: SAVINGS },
    });
    // The account is chosen: the file is answered and the original leaves with the question.
    await waitFor(() =>
      expect(within(screen.getByText("export (3).xlsx").closest("li")!).queryByRole("table")).toBeNull(),
    );
    expect(within(await rowOf("export (3).xlsx")).getByText("Ощадний ··1180")).toBeTruthy();
  });

  it("DS-01@PoC FR 17: the marked row is the first row holding the tail, found without case; the tail is the last 4 characters of the mask", () => {
    const rows = [
      { row: 7, cells: ["a", "b"] },
      { row: 8, cells: ["iban", "ua99…ABcd"] },
      { row: 9, cells: ["x", "ua99…ABcd"] },
    ];
    expect(markedRowOf(rows, "abCD")).toBe(8);
    expect(markedRowOf(rows, "0000")).toBeNull();
    expect(markedRowOf(rows, " ")).toBeNull();
    expect(maskTail("…1180")).toBe("1180");
    expect(maskTail("••12")).toBe("12");
    expect(maskTail(undefined)).toBeNull();
  });
});
