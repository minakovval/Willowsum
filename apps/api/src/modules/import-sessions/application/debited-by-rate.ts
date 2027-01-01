// ENG-06@engine FR 9, IMP-06@engine FR 3: the sum debited from the account that a file does not print is calculated at
// the app's rate. A calculated sum is no answer of the person: it is never stored and is calculated at every read.
import { Money, convert, type ExchangeRate } from "@willowsum/domain-kernel";

import {
  ANSWER_LIST_MAX,
  type EngineAnswers,
  type EngineReading,
  type EngineTableAnswers,
} from "../../file-parsers/index.ts";
import { timedOut } from "./parse-budget.ts";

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
    const open = byRate.flatMap(({ date, ...row }) =>
      date === null || typed.has(row.record) ? [] : [{ ...row, date, table }],
    );
    // An answer with a longer list would be refused whole: no rate is asked for it.
    return typed.size + open.length > ANSWER_LIST_MAX ? [] : open;
  });
  if (rows.length === 0) return null;
  const keyOf = ({ currency, into, date }: (typeof rows)[number]) => `${currency} ${into} ${date}`;
  const asked = new Map(
    rows.map((row) => [keyOf(row), { from: row.currency, to: row.into, date: row.date }]),
  );
  // A rate service that fails leaves the rows without a sum, as a day without a rate does: the file is read.
  const found = await rates([...asked.values()]).catch(() => []);
  const rateOf = new Map([...asked.keys()].map((key, at) => [key, found[at]]));
  const given = new Map<string, Debited[number][]>();
  for (const row of rows) {
    const { table, record, date, amount, currency } = row;
    const rate = rateOf.get(keyOf(row));
    if (!rate) continue;
    // The product's rounding to the currency's minor units, as `Money` shows any sum.
    const value = convert(Money.of(amount, currency), rate, date).to.toDisplayDecimal();
    if (value.isZero()) continue;
    const list = given.get(table) ?? [];
    list.push({ record, value: value.toFixed(), rateDate: rate.date });
    given.set(table, list);
  }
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
  let second: EngineReading;
  try {
    second = await read(more);
  } catch (error) {
    // No time for another reading: the sums are not calculated and stay asked.
    if (timedOut(error)) return first;
    throw error;
  }
  if (second.rejected.length > first.rejected.length) return first;
  // A calculated sum proves nothing: where the file's figures would add up, or not, only with it in them, the status
  // stays that of the file without it — never «Перевірено», never «Не сходиться» by our rate against the bank's.
  const judged = second.status.groups.some(({ status }) => status !== "unverified");
  return judged ? { ...second, status: first.status } : second;
}
