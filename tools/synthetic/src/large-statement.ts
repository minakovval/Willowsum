/**
 * A large synthetic statement table for the ceilings' measurement (IMP-19@main-flows FR 2, plan row G9): a CSV of `rows`
 * transactions (a header and `rows` records) with `columns` columns, deterministic by `seed`. Amounts are built digit by
 * digit (never a float); the texts are invented. `padding` lengthens the description to reach a byte size without more
 * rows. Never real data.
 */
import { Rng } from "./random.ts";

export interface LargeStatementOptions {
  readonly rows: number;
  readonly seed?: string;
  /** Columns: at least 4 (date, amount, balance, description); more are filled with short invented codes. */
  readonly columns?: number;
  /** Characters appended to every description. */
  readonly padding?: number;
}

const SHOPS = ["Кав'ярня", "Супермаркет", "Аптека", "Таксі", "Пекарня", "Книгарня", "Заправка", "Кіно"];

/** The table as chunks of text (a header first), so a file of 100 MiB is never held as one string. */
export function* largeStatementChunks(options: LargeStatementOptions, chunkRows = 5_000): Generator<string> {
  const rng = new Rng(options.seed ?? "willowsum-large");
  const columns = Math.max(4, options.columns ?? 4);
  const pad = "x".repeat(options.padding ?? 0);
  const extra = Array.from({ length: columns - 4 }, (_, i) => `Поле ${i + 1}`);
  yield `${["Дата", "Сума", "Залишок", "Опис", ...extra].join(";")}\n`;
  let out = "";
  for (let i = 0; i < options.rows; i++) {
    const day = (i % 28) + 1;
    const month = (Math.floor(i / 28) % 12) + 1;
    const year = 2000 + (Math.floor(i / 336) % 26);
    const date = `${String(day).padStart(2, "0")}.${String(month).padStart(2, "0")}.${year}`;
    const cells = [
      date,
      rng.amount(4, 2, 80).replace(".", ","),
      rng.amount(6, 2).replace(".", ","),
      `${rng.pick(SHOPS)} №${rng.int(1, 999)}${pad}`,
      ...extra.map(() => `K${rng.int(0, 99_999)}`),
    ];
    out += `${cells.join(";")}\n`;
    if ((i + 1) % chunkRows === 0) {
      yield out;
      out = "";
    }
  }
  if (out) yield out;
}

/** The whole file as bytes (for a file the process may hold: tests of some thousand rows, the measurement's 100 MiB). */
export function largeStatementCsv(options: LargeStatementOptions): Buffer {
  return Buffer.from([...largeStatementChunks(options)].join(""), "utf8");
}
