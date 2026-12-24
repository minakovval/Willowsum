import { Decimal } from "@willowsum/domain-kernel";

/**
 * A SYNTHETIC statement (invented shops and amounts) of a hryvnia card: the column «SUM in EUR» is a converted amount of
 * no role. Rows 3 and 4 have no amount, row 5 an unreadable one, row 6 no amount and no filler.
 */
const ROWS: readonly (readonly [
  date: string,
  amount: string,
  operation: string,
  eur: string,
  note: string,
])[] = [
  ["15.03.2026", "-600.00", "UAH", "-14.00", "Кава"],
  ["16.03.2026", "", "UAH", "-5.00", "Книга"],
  ["17.03.2026", "", "EUR", "7.00", "Повернення"],
  ["18.03.2026", "abc", "UAH", "-3.00", "Таксі"],
  ["19.03.2026", "", "UAH", "—", "Кіно"],
  ["20.03.2026", "-200.00", "UAH", "-4.67", "Обід"],
  ...Array.from({ length: 12 }, (_, i) => {
    const amount = 100 + ((i * 37) % 11) * 13;
    const eur = `-${(amount / 42.8).toFixed(2)}`;
    return [`0${1 + (i % 9)}.04.2026`, `-${amount}.00`, "UAH", eur, `Крамниця ${i}`] as const;
  }),
];

export function fillStatement(): Uint8Array {
  let balance = new Decimal("100000");
  const lines = ROWS.map(([date, amount, operation, eur, note]) => {
    const read = /^-?\d+\.\d\d$/.test(amount);
    if (read) balance = balance.plus(amount);
    const rate = read ? "42.80" : "";
    return [date, amount, amount, operation, eur, rate, balance.toFixed(2), note].join(";");
  });
  const header =
    "Дата;Сума в валюті картки;Operation amount;Валюта операції;SUM in EUR;Курс;Залишок після операції;Опис";
  return new TextEncoder().encode([header, ...lines].join("\r\n") + "\r\n");
}

/** The column «SUM in EUR», from 1. */
export const FILL_COLUMN = 5;
