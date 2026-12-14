import { describe, expect, it } from "vitest";
import { deriveSuggestions, totalsOf, type DerivationRow } from "../domain/index.ts";
import type { HistoryRowsSource } from "./derivations.ts";
import type { RuleInputRow } from "./rules.ts";
import {
  SPACE_HISTORY_PAGE,
  spaceLearningRows,
  withSpaceLearningSet,
  type SpaceHistoryPorts,
} from "./space-history.ts";

/** BUD-21@main-flows (G7 part 2): the learning set is the whole space's history (FR 4, FR 5); the rule's total (FR 7). */
const HH = "00000000-0000-4000-8000-0000000000aa";
const TECH = "00000000-0000-4000-8000-000000000002";
const HOBBY = "00000000-0000-4000-8000-000000000006";
const SPORT = "00000000-0000-4000-8000-000000000005";
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function derivationRow(n: number, amount: string, currency: string | null, category = TECH): DerivationRow {
  return {
    row: n,
    date: `2024-01-${String(n).padStart(2, "0")}`,
    amount,
    currency,
    merchant: "Rozetka",
    description: null,
    accountId: null,
    categoryId: category,
    tags: [],
  };
}

describe("BUD-21@main-flows FR 7: загальна сума транзакцій правила", () => {
  it("BUD-21@main-flows FR 7: the total is a Decimal sum per currency, never a float, in currency order", () => {
    const rows = [
      derivationRow(1, "-0.10", "UAH"),
      derivationRow(2, "-0.20", "UAH"),
      derivationRow(3, "-12.5", "USD"),
      derivationRow(4, "7", "USD"),
      derivationRow(5, "-100", "EUR"),
    ];
    const [suggestion] = deriveSuggestions(rows, null);
    expect(suggestion!.totals).toEqual([
      { currency: "EUR", amount: "100.00" },
      { currency: "UAH", amount: "0.30" },
      { currency: "USD", amount: "19.50" },
    ]);
  });

  it("BUD-21@main-flows FR 7: a row without a known currency is in no total; a rule with none has an empty list", () => {
    const suggestions = deriveSuggestions(
      [1, 2, 3].map((n) => derivationRow(n, "-10", n === 1 ? null : "UAH")),
      null,
    );
    expect(suggestions[0]!.totals).toEqual([{ currency: "UAH", amount: "20.00" }]);
    expect(totalsOf([])).toEqual([]);
  });

  it("BUD-21@main-flows FR 7: the total counts the transactions the rule matches from the habit change on", () => {
    // 3 early rows of the old category (100 each), then 5 of the new one (10 each): N, the share and the total are of the latter.
    const early = [1, 2, 3].map((n) => derivationRow(n, "-100", "UAH", SPORT));
    const late = [4, 5, 6, 7, 8].map((n) => derivationRow(n, "-10", "UAH", HOBBY));
    const [suggestion] = deriveSuggestions([...early, ...late], null);
    expect(suggestion).toMatchObject({ categoryId: HOBBY, matched: 5 });
    expect(suggestion!.totals).toEqual([{ currency: "UAH", amount: "50.00" }]);
  });
});

function input(n: number, date: string, over: Partial<RuleInputRow> = {}): RuleInputRow {
  return {
    id: id(n),
    accountId: "20000000-0000-4000-8000-000000000001",
    date,
    amount: "-100.00",
    currency: "UAH",
    counterparty: "Atlas Gym",
    eligible: true,
    bankDescription: null,
    mcc: null,
    ...over,
  };
}

/** Ports over a fixed list: ids with their category, keyset-paged like the table. */
function ports(
  list: readonly { readonly input: RuleInputRow; readonly categoryId: string }[],
): SpaceHistoryPorts & {
  pages: number;
} {
  const sorted = [...list].sort((a, b) => (a.input.id < b.input.id ? -1 : 1));
  const state = { pages: 0 };
  return {
    get pages() {
      return state.pages;
    },
    async fileCategorised(householdId, after, limit) {
      expect(householdId).toBe(HH);
      state.pages += 1;
      return sorted
        .filter((e) => after === null || e.input.id > after)
        .slice(0, limit)
        .map((e) => ({ transactionId: e.input.id, categoryId: e.categoryId }));
    },
    async inputs(_householdId, ids) {
      return new Map(sorted.filter((e) => ids.includes(e.input.id)).map((e) => [e.input.id, e.input]));
    },
  };
}

describe("BUD-21@main-flows FR 5: навчальний масив — вся історія простору", () => {
  it("BUD-21@main-flows FR 5: every transaction «з файлу» of the whole period is a row, by date then id, no window", () => {
    const list = [
      { input: input(3, "2025-11-30"), categoryId: HOBBY },
      { input: input(1, "2023-01-01"), categoryId: SPORT },
      { input: input(2, "2023-01-01"), categoryId: SPORT },
    ];
    return spaceLearningRows(ports(list), HH).then((rows) => {
      expect(rows.map((r) => [r.row, r.date, r.categoryId])).toEqual([
        [1, "2023-01-01", SPORT],
        [2, "2023-01-01", SPORT],
        [3, "2025-11-30", HOBBY],
      ]);
      expect(rows[0]).toMatchObject({ transfer: false, shown: null, tags: [], currency: "UAH" });
    });
  });

  it("BUD-21@main-flows FR 5: more than a page is read to the end, none twice", async () => {
    const total = SPACE_HISTORY_PAGE * 2 + 3;
    const list = Array.from({ length: total }, (_, i) => ({
      input: input(i + 1, `2024-01-${String((i % 28) + 1).padStart(2, "0")}`),
      categoryId: TECH,
    }));
    const p = ports(list);
    const rows = await spaceLearningRows(p, HH);
    expect(rows).toHaveLength(total);
    expect(p.pages).toBe(3);
    expect(rows.map((r) => r.row)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
  });

  it("BUD-21@main-flows FR 5: a hidden, split or transfer transaction (not eligible) and a gone one are left out", async () => {
    const list = [
      { input: input(1, "2024-01-01"), categoryId: TECH },
      { input: input(2, "2024-01-02", { eligible: false }), categoryId: TECH },
    ];
    const p = ports(list);
    const gone = {
      ...p,
      fileCategorised: async (...a: Parameters<typeof p.fileCategorised>) => [
        ...(await p.fileCategorised(...a)),
        ...(a[1] === null ? [{ transactionId: id(99), categoryId: TECH }] : []),
      ],
    };
    const rows = await spaceLearningRows(gone, HH);
    expect(rows).toHaveLength(1);
  });

  it("BUD-21@main-flows FR 4: the newest category of a merchant on the whole set — 20 rows of 2023-24, 12 later", async () => {
    const early = Array.from({ length: 20 }, (_, i) => ({
      input: input(i + 1, `2023-02-${String((i % 28) + 1).padStart(2, "0")}`),
      categoryId: SPORT,
    }));
    const late = Array.from({ length: 12 }, (_, i) => ({
      input: input(100 + i, `2025-03-${String((i % 28) + 1).padStart(2, "0")}`),
      categoryId: HOBBY,
    }));
    const rows = await spaceLearningRows(ports([...early, ...late]), HH);
    const derived = deriveSuggestions(
      rows.map((r) => ({
        row: r.row,
        date: r.date,
        amount: r.amount,
        currency: r.currency,
        merchant: "Atlas Gym",
        description: null,
        accountId: null,
        categoryId: r.categoryId!,
        tags: [],
      })),
      null,
    );
    expect(derived.map((s) => [s.kind, s.categoryId, s.matched])).toEqual([["confident", HOBBY, 12]]);
    expect(derived[0]!.totals).toEqual([{ currency: "UAH", amount: "1200.00" }]);
  });
});

describe("BUD-21@main-flows FR 5: the source of a run", () => {
  const file = [{ row: 1 }] as never;
  const base = (stored: boolean): HistoryRowsSource => ({
    existing: async (_h, ids) => new Set(stored ? ids : []),
    rows: async () => (stored ? file : null),
  });
  const list = [{ input: input(1, "2024-01-01"), categoryId: TECH }];

  it("BUD-21@main-flows FR 5: the run reads the space's transactions, not the file's rows", async () => {
    const rows = await withSpaceLearningSet(base(true), ports(list)).rows(HH, id(7));
    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({ date: "2024-01-01", categoryId: TECH });
  });

  it("BUD-21@main-flows FR 5: a batch that is gone has no rows, as before", async () => {
    expect(await withSpaceLearningSet(base(false), ports(list)).rows(HH, id(7))).toBeNull();
  });

  it("BUD-21@main-flows FR 5: a space without such transactions keeps the file's own rows (the earlier flow)", async () => {
    expect(await withSpaceLearningSet(base(true), ports([])).rows(HH, id(7))).toBe(file);
  });
});

describe("BUD-21@main-flows FR 5: перекази з таблиці й теги", () => {
  const transferIn = (n: number, date: string, over: Partial<RuleInputRow> = {}) =>
    input(n, date, { eligible: false, tableTransfer: true, ...over });

  /** Ports with the file-categorised rows and, apart, the table's transfer rows. */
  function withTransfers(
    list: readonly { readonly input: RuleInputRow; readonly categoryId: string }[],
    transfers: readonly RuleInputRow[],
  ): SpaceHistoryPorts {
    const base = ports([...list, ...transfers.map((t) => ({ input: t, categoryId: TECH }))]);
    const fileOnly = new Set(list.map((e) => e.input.id));
    return {
      inputs: base.inputs,
      async fileCategorised(h, after, limit) {
        return (await base.fileCategorised(h, null, 10 ** 6))
          .filter((r) => fileOnly.has(r.transactionId) || transfers.some((t) => t.id === r.transactionId))
          .filter((r) => after === null || r.transactionId > after)
          .slice(0, limit);
      },
      async tableTransfers(h, after, limit) {
        expect(h).toBe(HH);
        return transfers
          .map((t) => t.id)
          .sort()
          .filter((i) => after === null || i > after)
          .slice(0, limit);
      },
    };
  }

  it("BUD-21@main-flows FR 5: a table transfer row is a transfer row of the set, with no category, even if not eligible as a plain row", async () => {
    const rows = await spaceLearningRows(
      withTransfers(
        [{ input: input(1, "2024-01-01"), categoryId: TECH }],
        [transferIn(2, "2024-01-02", { currency: "USD", amount: "-5.00" })],
      ),
      HH,
    );
    expect(rows.map((r) => [r.row, r.transfer, r.categoryId, r.currency])).toEqual([
      [1, false, TECH, "UAH"],
      [2, true, null, "USD"],
    ]);
  });

  it("BUD-21@main-flows FR 5: a row not marked as a table transfer, or gone, is not added by the transfer read", async () => {
    const plain = input(3, "2024-01-03");
    const p = withTransfers([], [plain]);
    const rows = await spaceLearningRows(
      { ...p, tableTransfers: async () => [plain.id, id(98)], fileCategorised: async () => [] },
      HH,
    );
    expect(rows).toEqual([]);
  });

  it("BUD-21@main-flows FR 5: a transfer that also carries a category is one transfer row", async () => {
    const t = transferIn(4, "2024-01-04");
    const rows = await spaceLearningRows(
      withTransfers([{ input: { ...t, eligible: true }, categoryId: TECH }], [t]),
      HH,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ transfer: true, categoryId: null });
  });

  it("BUD-21@main-flows FR 5: more table transfers than a page are read to the end", async () => {
    const total = SPACE_HISTORY_PAGE + 2;
    const transfers = Array.from({ length: total }, (_, i) => transferIn(i + 1, "2024-02-01"));
    expect(await spaceLearningRows(withTransfers([], transfers), HH)).toHaveLength(total);
  });

  it("BUD-21@main-flows FR 5: the tags of a row come from its transaction; none — an empty list", async () => {
    const rows = await spaceLearningRows(
      ports([
        { input: input(1, "2024-01-01", { tags: ["Відпустка", "Подорож"] }), categoryId: TECH },
        { input: input(2, "2024-01-02"), categoryId: TECH },
      ]),
      HH,
    );
    expect(rows.map((r) => r.tags)).toEqual([["Відпустка", "Подорож"], []]);
  });

  it("BUD-21@main-flows FR 5: transfer rows derive a rule «Переказ», never a spending category; tags shared by 90 % come along", async () => {
    const TRANSFER = "00000000-0000-4000-8000-0000000000f1";
    const transfers = [1, 2, 3, 4, 5].map((n) =>
      transferIn(n, `2024-03-0${n}`, { counterparty: "Mono Savings" }),
    );
    const rows = await spaceLearningRows(withTransfers([], transfers), HH);
    const derived = deriveSuggestions(
      rows.map((r) => ({
        row: r.row,
        date: r.date,
        amount: r.amount,
        currency: r.currency,
        merchant: r.counterparty,
        description: null,
        accountId: null,
        categoryId: r.transfer ? TRANSFER : r.categoryId!,
        tags: ["Накопичення"],
      })),
      TRANSFER,
    );
    expect(derived.map((s) => [s.kind, s.categoryId, s.matched, s.tags])).toEqual([
      ["confident", TRANSFER, 5, ["Накопичення"]],
    ]);
    expect(derived[0]!.totals).toEqual([{ currency: "UAH", amount: "500.00" }]);
  });
});
