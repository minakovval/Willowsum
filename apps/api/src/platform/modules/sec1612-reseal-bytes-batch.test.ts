import { describe, expect, it } from "vitest";
import { sealedColumnsPart, type ResealQueries } from "./reseal.ts";

const SPACE = "00000000-0000-4000-8000-000000000001";

/** A table of `n` sealed byte rows of one space; records the limit of every select (one select per transaction). */
function table(n: number) {
  const rows = Array.from({ length: n }, (_, i) => ({ id: i + 1, rows_sealed: Buffer.from([i]) }));
  const limits: number[] = [];
  const q: ResealQueries = {
    async query(text: string, values?: readonly unknown[]) {
      const v = values ?? [];
      if (text.startsWith("SELECT")) {
        const after = (v[1] as number | null) ?? 0;
        const limit = v[2] as number;
        limits.push(limit);
        const found = rows.filter((r) => r.id > after).slice(0, limit);
        return { rows: found, rowCount: found.length } as never;
      }
      return { rows: [], rowCount: 1 } as never;
    },
  };
  return { limits, db: { inHousehold: <T>(_h: string, work: (q: ResealQueries) => Promise<T>) => work(q) } };
}

describe("Security review of #1612 (IMP-19@main-flows FR 2, NFR-01@PoC FR 3): rotation reseals large byte payloads", () => {
  it("NFR-01@PoC FR 3: a sealed parse (up to 256 MiB since IMP-19) is read, opened and sealed again one per transaction, whatever the batch size", async () => {
    const { limits, db } = table(5);
    const part = sealedColumnsPart("import-sessions", db, [
      {
        keys: ["id"],
        column: "rows_sealed",
        select:
          "SELECT id, rows_sealed FROM t WHERE household_id = $1 AND id > COALESCE($2, 0) LIMIT $3 FOR UPDATE",
        update: "UPDATE t SET rows_sealed = $3 WHERE household_id = $1 AND id = $2",
        count: "SELECT count(*) AS n FROM t WHERE household_id = $1",
        sealedFor: { kind: "bytes", purpose: (row) => `parse:${String(row.id)}` },
      },
    ]);
    const changed = await part.reseal(SPACE, { field: () => null, bytes: (_p, s) => Buffer.from(s) }, 100);
    expect(changed).toBe(5);
    expect(limits.length).toBeGreaterThanOrEqual(5);
    expect(new Set(limits)).toEqual(new Set([1]));
  });
});
