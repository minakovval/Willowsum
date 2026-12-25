import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { IncomingRow, KnownTransaction } from "../domain/index.ts";
import { PLAN_EXISTING_MAX, PLAN_PAGE, planImport, PlanTooLargeError, type PlanDeps } from "./index.ts";

/** IMP-04@poc a): the plan reads the account's window page by page through the transactions port. Synthetic data. */
const row = (n: number, date: string): IncomingRow => ({
  row: n,
  date,
  amount: Money.of("-1.00", "EUR"),
  description: "x",
  balance: null,
  status: "posted",
});
const known = (i: number): KnownTransaction => ({
  transactionId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  accountId: "acc",
  amount: Money.of("-1.00", "EUR"),
  date: "2026-05-04",
  description: "x",
  balanceAfter: null,
  status: "posted",
  source: "imported",
  importBatchId: "old",
  hidden: false,
  transfer: false,
  matched: false,
});

function port(total: number) {
  const all = Array.from({ length: total }, (_, i) => known(i));
  const calls: Parameters<PlanDeps["candidates"]["page"]>[1][] = [];
  const deps: PlanDeps = {
    candidates: {
      async page(_h, query) {
        calls.push(query);
        const start = query.after ? all.findIndex((t) => t.transactionId === query.after!.id) + 1 : 0;
        return all.slice(start, start + query.limit);
      },
    },
  };
  return { deps, calls };
}

describe("IMP-04@poc FR 1: the plan reads the account's window through transactions' `ImportCandidates`", () => {
  it("IMP-04@poc FR 1: pages of PLAN_PAGE after the last (date, id), in the rows' dates ± 10 days", async () => {
    const { deps, calls } = port(PLAN_PAGE + 5);
    const out = await planImport(deps, "h", {
      batchId: "new",
      accountId: "acc",
      rows: [row(1, "2026-05-04"), row(2, "2026-05-06")],
      sameFileAppliedIn: null,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({ accountId: "acc", from: "2026-04-24", to: "2026-05-16", limit: PLAN_PAGE });
    expect(calls[1]!.after).toEqual({ date: "2026-05-04", id: known(PLAN_PAGE - 1).transactionId });
    // The second row is two days later: not the key, but within 3 days of imported ones — «Можливий дубль».
    expect(out.map((o) => o.kind)).toEqual(["duplicate", "possible-duplicate"]);
  });

  it("IMP-04@poc FR 3: the same file applied — nothing is read", async () => {
    const { deps, calls } = port(3);
    const out = await planImport(deps, "h", {
      batchId: "new",
      accountId: "acc",
      rows: [row(1, "2026-05-04")],
      sameFileAppliedIn: "old",
    });
    expect(calls).toHaveLength(0);
    expect(out[0]!.kind).toBe("already-imported");
  });

  it("IMP-04@poc FR 1: more than PLAN_EXISTING_MAX transactions in the window — refused, nothing planned", async () => {
    const { deps } = port(PLAN_EXISTING_MAX + PLAN_PAGE);
    await expect(
      planImport(deps, "h", {
        batchId: "new",
        accountId: "acc",
        rows: [row(1, "2026-05-04")],
        sameFileAppliedIn: null,
      }),
    ).rejects.toBeInstanceOf(PlanTooLargeError);
  });
});

describe("IMP-05@main-flows FR 12, AC13: the earlier choices of a column reach the plan over every page (#2485)", () => {
  it("IMP-05@main-flows FR 12, AC13: a filled row finds the transaction of a later page", async () => {
    const { deps, calls } = port(PLAN_PAGE + 1);
    const [out] = await planImport(deps, "h", {
      batchId: "new",
      accountId: "acc",
      rows: [{ ...row(1, "2026-05-04"), amount: Money.of("-2.00", "USD"), filled: true }],
      sameFileAppliedIn: null,
      filledBefore: [{ batchId: "old", currency: "EUR" }],
    });
    expect(calls).toHaveLength(2);
    expect(out).toMatchObject({ kind: "duplicate", of: known(0).transactionId });
  });
});

describe("IMP-05@main-flows FR 12 (sec2530): the consented rows of a file applied before", () => {
  const usd = (n: number, over: Partial<IncomingRow> = {}): IncomingRow => ({
    ...row(n, "2026-05-04"),
    amount: Money.of("-5.00", "USD"),
    ...over,
  });
  const run = async (rows: IncomingRow[], existing: KnownTransaction[]) => {
    const asked: [string, unknown][] = [];
    const out = await planImport(
      {
        candidates: {
          page: async (h, q) => {
            asked.push([h, q]);
            return existing;
          },
        },
      },
      "h",
      {
        batchId: "new",
        accountId: "acc",
        rows,
        failed: [{ ...usd(99), description: "x" }],
        sameFileAppliedIn: "old",
        filledBefore: [{ batchId: "old", currency: "EUR" }],
      },
    );
    return { asked, out };
  };

  it("IMP-05@main-flows FR 12 (sec2530): only they are written, the others stay «уже імпортовано», the space and the account are the request's", async () => {
    const { asked, out } = await run(
      [usd(1, { filled: true }), usd(2, { consented: true }), usd(3)],
      [known(1)],
    );
    expect(out.map((o) => [o.row, o.kind])).toEqual([
      [1, "already-imported"],
      [2, "import"],
      [3, "already-imported"],
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject(["h", { accountId: "acc" }]);
  });

  it("IMP-05@main-flows FR 12 (sec2530): consent never writes the same amount and currency twice, and a «Невдала» row of the file reverses nothing", async () => {
    const recorded = { ...known(1), amount: Money.of("-5.00", "USD") };
    expect((await run([usd(1, { consented: true })], [recorded])).out).toMatchObject([
      { row: 1, kind: "duplicate", of: recorded.transactionId },
    ]);
    const processing = { ...recorded, bankStatus: "processing" as const, description: "x" };
    const { out } = await run([usd(1, { consented: true })], [processing]);
    expect(out).toMatchObject([{ row: 1, kind: "replace", replaces: recorded.transactionId }]);
  });
});

describe("IMP-16 FR 7 (sec2530): the rows of a file restored after a rollback and the transactions beside them", () => {
  const from = (fileId: string, n: number, importBatchId = "new"): Partial<KnownTransaction> => ({
    importBatchId,
    importRow: { fileId, row: n },
  });
  const restoredWith = async (over: Partial<KnownTransaction>) => {
    const [out] = await planImport({ candidates: { page: async () => [{ ...known(1), ...over }] } }, "h", {
      batchId: "new",
      accountId: "acc",
      rows: [row(4, "2026-05-04")],
      sameFileAppliedIn: null,
      restoredFile: "file-a",
    });
    return out!;
  };

  it("IMP-16 FR 7 (sec2530): only the batch's own other row of the same file is passed over, posted, «в обробці» or merged", async () => {
    for (const over of [{}, { bankStatus: "processing" as const }, { merged: true }])
      expect((await restoredWith({ ...from("FILE-A", 3, "NEW"), ...over })).kind).toBe("import");
  });

  it("IMP-16 FR 7 (sec2530): the row itself, another file of the batch, another batch and a manual one hold the row as before", async () => {
    for (const over of [
      from("file-a", 4),
      from("file-b", 3),
      from("file-a", 3, "old"),
      { importBatchId: "new" },
    ])
      expect(await restoredWith(over)).toMatchObject({ kind: "duplicate", of: known(1).transactionId });
    expect(await restoredWith({ source: "manual", importBatchId: null })).toMatchObject({
      kind: "duplicate",
      merge: true,
    });
  });
});

describe("IMP-05@main-flows FR 12, AC13: a consented row of a file applied before, beside an equal ordinary row (#2545)", () => {
  it.each([
    [1, 2],
    [2, 1],
  ])(
    "IMP-05@main-flows FR 12, AC13: consented row %i, ordinary row %i — the recorded one is the ordinary row's",
    async (yes, plain) => {
      const { deps } = port(1);
      const out = await planImport(deps, "h", {
        batchId: "new",
        accountId: "acc",
        rows: [{ ...row(yes, "2026-05-04"), consented: true }, row(plain, "2026-05-04")],
        sameFileAppliedIn: "old",
      });
      const of = (n: number) => out.find((o) => o.row === n)!;
      expect(of(yes).kind).not.toMatch(/duplicate$|already-imported/);
      expect(of(plain).kind).toBe("already-imported");
    },
  );
});
