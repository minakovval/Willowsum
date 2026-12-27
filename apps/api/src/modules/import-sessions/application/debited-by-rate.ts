// ENG-06@engine FR 9, IMP-06@engine FR 3: the sum debited from the account that a file does not print is calculated at
// the app's rate. A calculated sum is no answer of the person: it is never stored and is calculated at every read.
import { Money, convert, type ExchangeRate } from "@willowsum/domain-kernel";

import type { EngineAnswers, EngineReading, EngineTableAnswers } from "../../file-parsers/index.ts";

type Debited = NonNullable<EngineTableAnswers["debited"]>;

/**
 * The daily rates (fx-rates' `rates`, wired outside): per request the rate of the date or of the nearest earlier one,
 * null where there is none.
 */
export type DailyRates = (
  requests: readonly { readonly from: string; readonly to: string; readonly date: string }[],
) => Promise<readonly (ExchangeRate | null)[]>;

/** The answers with a calculated sum for each row that has a rate; null — there is none to give. */
async function calculated(
  rates: DailyRates,
  reading: EngineReading,
  answers: EngineAnswers,
): Promise<EngineAnswers | null> {
  const rows = reading.tables.flatMap(({ firstRecord, byRate = [] }) => {
    const table = String(firstRecord);
    const typed = new Set(answers.tables?.[table]?.debited?.map(({ record }) => record));
    // A sum the person typed wins; a row without a date has no day to take a rate of.
    return byRate.flatMap(({ date, ...row }) =>
      date === null || typed.has(row.record) ? [] : [{ ...row, date, table }],
    );
  });
  if (rows.length === 0) return null;
  // A rate service that fails leaves the rows without a sum, as a day without a rate does: the file is read.
  const found = await rates(
    rows.map(({ currency, into, date }) => ({ from: currency, to: into, date })),
  ).catch(() => []);
  const given = new Map<string, Debited[number][]>();
  rows.forEach(({ table, record, date, amount, currency }, at) => {
    const rate = found[at];
    if (!rate) return;
    // The product's rounding to the currency's minor units, as `Money` shows any sum.
    const value = convert(Money.of(amount, currency), rate, date).to.toDisplayDecimal();
    if (value.isZero()) return;
    given.set(table, [...(given.get(table) ?? []), { record, value: value.toFixed(), rateDate: rate.date }]);
  });
  if (given.size === 0) return null;
  const tables: Record<string, EngineTableAnswers> = { ...answers.tables };
  for (const [table, debited] of given) {
    tables[table] = { ...tables[table], debited: [...(tables[table]?.debited ?? []), ...debited] };
  }
  return { ...answers, tables };
}

/**
 * The reading with the rows converted at the app's rates: at most one more read, and only where there is a row to
 * convert. A read that refuses a calculated sum gives the first reading, the person's answers untouched.
 */
export async function readAtRates(
  rates: DailyRates | undefined,
  first: EngineReading,
  answers: EngineAnswers,
  read: (answers: EngineAnswers) => Promise<EngineReading>,
): Promise<EngineReading> {
  if (!rates || first.refused !== null) return first;
  const more = await calculated(rates, first, answers);
  if (!more) return first;
  const second = await read(more);
  if (second.rejected.length > first.rejected.length) return first;
  // A calculated sum proves nothing: where the file's figures would add up, or not, only with it in them, the status
  // stays that of the file without it — never «Перевірено», never «Не сходиться» by our rate against the bank's.
  const judged = second.status.groups.some(({ status }) => status !== "unverified");
  return judged ? { ...second, status: first.status } : second;
}
