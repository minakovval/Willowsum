import { cleanup, screen, waitFor } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, renderAt, resetAuthState, type Call } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { namedFromFile } from "./accountsModel.ts";
import type { AccountRow } from "./accountsApi.ts";
import type { BatchDetail, FileParse } from "./api.ts";
import { ownSkipped, reviewFiles } from "./reviewModel.ts";
import type { DecisionInput } from "./reviewApi.ts";

/**
 * IMP-08@main-flows FR 7, FR 8, AC30 — acceptance scenario 1 of release main-flows («Новий користувач, таблиця з
 * розбором»): a table with categories and no account column has one account of its own (key «own»). «Файли» asks
 * nothing of it; «Рахунки» shows it as one row with «Створити рахунок» named from the file, or «Це мій наявний» when one
 * open account fits. Synthetic batches only; every request of the page is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const MINE = "00000000-0000-4000-8000-000000000001";
const at = `#${importPath(BATCH, "accounts")}`;

const batch = {
  id: BATCH,
  name: null,
  state: "needs-review",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
  fileList: [
    {
      id: F1,
      fileName: "rozbir-2024.csv",
      position: 1,
      status: "accepted",
      format: "csv",
      sizeBytes: 516_200,
      rejectionCode: null,
      createdAt: "2026-11-02T10:00:00Z",
      rejection: null,
    },
  ],
};

/** The row the server lists for a file's only account (`accountRows`, key null): no name when the file names no card. */
const own = (over: Record<string, unknown> = {}) => ({
  parts: [{ fileId: F1, key: null }],
  name: null,
  source: "statement",
  currency: null,
  currencies: [],
  period: { from: "2024-11-01", to: "2025-12-31" },
  rowCount: null,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  balances: [],
  addCurrencies: [],
  suggestedBalance: null,
  mergedRows: 0,
  mergedFrom: [],
  reissuedOf: [],
  balanceMissing: false,
  balanceAbsent: false,
  previousAccountId: null,
  ...over,
});

const current = {
  id: MINE,
  kind: "current",
  group: "cash",
  name: "Поточний",
  institution: null,
  number: { last4: "4417", masked: "••4417" },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-02",
  favourite: false,
  inProfileCurrency: null,
  currencies: [],
  creditCard: null,
  loan: null,
};

function api(row: unknown, accounts: unknown[]) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: [row] } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: accounts, nextCursor: null } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({ status: 200, body: { files: [] } }),
    "GET /v1/me/permissions": () => ({ status: 200, body: { permissions: ["accounts.create"] } }),
  });
}
const decisions = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
const decision = () => screen.getByRole("combobox", { name: /^Що зробити з рахунком/ }) as HTMLSelectElement;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

describe("IMP-08@main-flows FR 8 — a file's only account on «Рахунки»", () => {
  for (const [space, accounts] of [
    ["an empty space", []],
    ["a space with an account that does not fit", [current]],
  ] as const)
    it(`IMP-08@main-flows FR 8, AC30, FR 7: a table with no account column in ${space} is one row with «Створити рахунок» named from the file, saved at once — no account is chosen first`, async () => {
      const { client, calls } = api(own(), [...accounts]);
      renderAt(at, client);
      await screen.findByText("rozbir-2024");
      expect(screen.getAllByRole("combobox", { name: /^Що зробити з рахунком/ })).toHaveLength(1);
      expect(decision().value).toBe("create");
      await waitFor(() => expect(decisions(calls)).toHaveLength(1));
      expect(decisions(calls)[0]).toMatchObject({
        kind: "file-account",
        fileId: F1,
        account: "own",
        action: "create",
        name: "rozbir-2024",
        currency: "EUR",
      });
      expect(screen.queryByText("Без назви")).toBeNull();
    });

  it("IMP-08@main-flows FR 7, IMP-04@main-flows FR 3: the same table imported before — its row is «Це мій наявний» with the open account its rows went to", async () => {
    const { client, calls } = api(own({ previousAccountId: MINE }), [current]);
    renderAt(at, client);
    await screen.findByText("rozbir-2024");
    expect(decision().value).toBe("existing");
    await waitFor(() => expect(decisions(calls)).toHaveLength(1));
    expect(decisions(calls)[0]).toMatchObject({ account: "own", action: "existing", accountId: MINE });
  });

  it("IMP-08@main-flows FR 7: the own row's name — the card mask the server sends is kept, else the bank the file names, else the file's name without its extension; a row of a list keeps its own", () => {
    const names = new Map([[F1, "rozbir-2024.csv"]]);
    const name = (r: unknown, banks = new Map<string, string>()) =>
      namedFromFile([r as AccountRow], names, banks)[0]!.name;
    expect(name(own())).toBe("rozbir-2024");
    expect(name(own(), new Map([[F1, "Monobank"]]))).toBe("Monobank");
    expect(name(own({ name: "…4417" }), new Map([[F1, "Monobank"]]))).toBe("…4417");
    expect(name({ ...own(), parts: [{ fileId: F1, key: "a0" }] })).toBeNull();
    expect(namedFromFile([own() as unknown as AccountRow], new Map(), new Map())[0]!.name).toBeNull();
  });

  it("ENG-05@engine AC15: a name taken from the file keeps only the last 4 digits of a long number", () => {
    const number = ["2600", "1234", "5678", "90"].join("");
    const card = ["4111", "1111", "2222", "3334"];
    const named = (fileName: string) =>
      namedFromFile([own() as unknown as AccountRow], new Map([[F1, fileName]]), new Map())[0]!.name;
    expect(named(`vypyska ${number}.csv`)).toBe("vypyska …7890");
    expect(named(`vypyska_${card.join("_")}.csv`)).toBe("vypyska_…3334");
    expect(named(`vypyska ${card.join(" ")} 2026-03-01.csv`)).toBe("vypyska …3334 2026-03-01");
    expect(named(`vypyska UA21${number}.csv`)).toBe("vypyska UA…7890");
    // A year or a month inside a number does not cut it into short parts.
    expect(named(`vypyska ${card[0]}.2025.01.${card[3]}.csv`)).toBe("vypyska …3334");
    expect(named(`vypyska ${number} 2025.csv`)).toBe("vypyska …7890 2025");
  });

  it("ENG-05@engine AC15: a card's groups that read as years are not kept as years", () => {
    const named = (fileName: string) =>
      namedFromFile([own() as unknown as AccountRow], new Map([[F1, fileName]]), new Map())[0]!.name;
    const group = "1".repeat(4);
    const card = ["4111", group, group, "2034"];
    expect(named(`vypyska ${card.join(" ")}.csv`)).toBe("vypyska …2034");
    expect(named(`vypyska ${["4111", "2012", "2013", "2014"].join("-")}.csv`)).toBe("vypyska …2014");
    expect(named(`vypyska ${["4111", group, "2011", "2034"].join("_")}.csv`)).toBe("vypyska …2034");
    expect(named(`vypyska ${["4111", group, group, group].join(" - ")}.csv`)).toBe("vypyska …1111");
    // Any other sign between the groups, also one that is not seen.
    for (const sign of ["\u2014", "\u2011", "\u2212", ",", "+", "\u2022", ") (", "\u200b", "\u00ad"])
      expect(named(`vypyska ${card.join(sign)}.csv`)).toBe("vypyska …2034");
  });

  it("ENG-05@engine AC15: dates, years, times and short numbers of a file's name stay", () => {
    for (const stem of [
      "rozbir-2024",
      "vypyska 2023 2024",
      "vypyska 2025-01-01_2025-03-31",
      "vypyska 01.01.2025 - 31.03.2025",
      "vypyska_20250101_20250331",
      "vypyska 20250101120000",
      "vypyska 2025-01",
      "vypyska 1234567 2025",
    ])
      expect(
        namedFromFile([own() as unknown as AccountRow], new Map([[F1, `${stem}.csv`]]), new Map())[0]!.name,
      ).toBe(stem);
  });

  it("IMP-08@main-flows FR 3, FR 8: «Перевірка» reviews a parsed file with no bound account — «Рахунки» decided where it goes", () => {
    const list = {
      fileList: [
        { id: F1, fileName: "rozbir-2024.csv", status: "accepted" },
        { id: "f2", fileName: "refused.csv", status: "refused" },
      ],
    } as unknown as BatchDetail;
    const parse = (accountId: string | null) =>
      new Map([[F1, { state: "parsed", accountId, rowCount: 3817, checks: null } as unknown as FileParse]]);
    const skipped = (account = "own") =>
      ownSkipped([{ kind: "file-account", fileId: F1, account, action: "skip" } as DecisionInput]);
    const names = (accountId: string | null, set?: ReadonlySet<string>) =>
      reviewFiles(list, parse(accountId), set).map((f) => f.name);
    expect(names(MINE)).toEqual(["rozbir-2024.csv"]);
    // IMP-08@main-flows FR 12: not decided yet, or several accounts — reviewed too, so no question is lost.
    expect(names(null)).toEqual(["rozbir-2024.csv"]);
    expect(names(null, skipped("a0"))).toEqual(["rozbir-2024.csv"]);
    expect(names(null, skipped())).toEqual([]);
  });
});
