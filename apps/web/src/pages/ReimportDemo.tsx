import { useMemo, useState } from "react";
import { ReimportCompare } from "../import/reimport/ReimportCompare.tsx";
import type { BooksTransaction, Comparison, SheetRowInput } from "../import/reimport/reimportApi.ts";
import {
  countOf,
  defaultChoices,
  shownRows,
  statusOf,
  type Choice,
} from "../import/reimport/reimportModel.ts";

/**
 * IMP-04@main-flows FR 3, FR 4 in the gallery (G19 part 2): the comparison of a re-imported table on synthetic data,
 * with long names, a changed amount, a category changed by the user, a row gone from the table, new rows. The
 * screen itself (`ReimportScreen`) reads the same shapes from the API.
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });
const sheet = (
  row: number,
  date: string,
  amount: string,
  description: string,
  category: string,
): SheetRowInput => ({ row, date, amount: eur(amount), description, category });

const ROWS: readonly SheetRowInput[] = [
  sheet(1, "2025-11-03", "-65.00", "Кава", "Їжа"),
  sheet(3, "2025-11-25", "-321.90", "Аптека «Доброго дня» на проспекті Синтетичному, 14", "Здоров'я"),
  sheet(4, "2025-11-18", "-2499.00", "Розетка: замовлення на побутову техніку для кухні", "Дім › Побут"),
  sheet(5, "2025-11-07", "-185.00", "Кафе Львівська кав'ярня на розі", "Їжа"),
  sheet(6, "2025-11-30", "-40.00", "Нова кава", "Їжа"),
];
const fp = (n: number) => `s1:aaaaaaaaaa:2025113${n}:bbbbbbbbbb:cccccccccc:dddddddddd:1`;
const PLAN: Comparison = {
  rows: [
    { row: 1, fingerprint: fp(1), kind: "unchanged", of: id(20) },
    {
      row: 3,
      fingerprint: fp(3),
      kind: "changed",
      of: id(10),
      field: "amount",
      take: "bank",
      yourChange: false,
    },
    {
      row: 4,
      fingerprint: fp(4),
      kind: "changed",
      of: id(11),
      field: "category",
      take: "as-is",
      yourChange: true,
    },
    {
      row: 5,
      fingerprint: fp(5),
      kind: "changed",
      of: id(12),
      field: "amount",
      take: "sheet",
      yourChange: false,
    },
    { row: 6, fingerprint: fp(6), kind: "new" },
  ],
  missing: [{ transactionId: id(13), decision: "keep" }],
  counts: { all: 6, changed: 3, new: 1, missing: 1, unchanged: 1 },
};
const tx = (n: number, amount: string, date: string, counterparty: string): BooksTransaction =>
  ({
    id: id(n),
    accountId: id(1),
    amount: eur(amount),
    date,
    counterparty,
    description: null,
  }) as BooksTransaction;
const BOOKS = new Map<string, BooksTransaction>([
  [id(10), tx(10, "-312.90", "2025-11-25", "Аптека «Доброго дня» на проспекті Синтетичному, 14")],
  [id(11), tx(11, "-2499.00", "2025-11-18", "Розетка: замовлення на побутову техніку для кухні")],
  [id(12), tx(12, "-180.00", "2025-11-07", "Кафе Львівська кав'ярня на розі")],
  [id(13), tx(13, "-8.99", "2025-11-04", "Підписка на потокове відео")],
]);

export function ReimportDemo() {
  const shown = useMemo(() => shownRows(PLAN, ROWS), []);
  const [picked, setPicked] = useState<ReadonlyMap<string, Choice>>(new Map());
  const choices = useMemo(() => new Map([...defaultChoices(shown), ...picked]), [shown, picked]);
  return (
    <div data-case="reimport">
      <ReimportCompare
        shown={shown}
        counts={{
          all: PLAN.counts.all,
          changed: countOf(shown, "changed"),
          new: countOf(shown, "new"),
          missing: countOf(shown, "missing"),
          unchanged: countOf(shown, "unchanged"),
        }}
        books={BOOKS}
        choices={choices}
        status={statusOf(shown, choices, 1)}
        onChoose={(rowId, c) => setPicked((p) => new Map(p).set(rowId, c))}
        onApply={() => undefined}
      />
    </div>
  );
}
