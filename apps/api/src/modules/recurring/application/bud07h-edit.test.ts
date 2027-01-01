import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it, vi } from "vitest";
import { editPayment, type PaymentFields } from "../domain/index.ts";
import { trackSpace, updatePayment } from "./index.ts";
import type { RecurringTx, StoredPayment } from "./payments.ts";
import type { TrackingDeps } from "./tracking.ts";

/** BUD-07@poc FR 23: what «Зберегти» of «Змінити платіж» writes. Synthetic data. */

const CALLER = { householdId: "h1", accountId: "u1" };
const gym: StoredPayment = {
  id: "p1",
  name: "Спортзал",
  type: "expense",
  frequency: "month",
  expected: Money.of("40.00", "EUR"),
  anchorDate: "2026-11-20",
  categoryId: null,
  accountId: null,
  endDate: null,
  subscription: false,
  variable: false,
  merchantId: null,
  source: "manual",
  createdOn: "2026-11-01",
  version: 3,
  current: null,
  keptOn: null,
};
const fields: PaymentFields = {
  name: gym.name,
  expected: gym.expected,
  frequency: gym.frequency,
  anchorDate: gym.anchorDate,
  categoryId: null,
  accountId: null,
  endDate: null,
  type: gym.type,
  subscription: false,
  variable: false,
};

function setup(history: Awaited<ReturnType<TrackingDeps["history"]["matching"]>> = [], row = gym) {
  const tx = {
    lockPayment: vi.fn(async (_h: string, id: string) => (id === gym.id ? row : null)),
    payments: async () => [row],
    marks: async () => [],
    holds: async () => [],
    setCurrentAmount: vi.fn(async () => true),
    updatePayment: vi.fn<RecurringTx["updatePayment"]>(async (_h, p) => ({ ...p, version: p.version + 1 })),
    enqueueHandOff: vi.fn(async () => {}),
  };
  let id = 0;
  const deps: TrackingDeps = {
    history: { matching: async () => history },
    merchants: {
      shownMerchants: async (_h, ids) => new Map(ids.map((i) => [i, { id: i, name: "Синтетичний зал" }])),
    },
    categories: { categoriesOf: async () => new Map() },
    convert: async (amounts) => amounts.map(() => null),
    today: async () => "2026-11-16",
    newId: () => `id${(id += 1)}`,
  };
  const save = (version: number, changed: Partial<PaymentFields>, paymentId = gym.id) =>
    updatePayment(deps, tx as unknown as RecurringTx, CALLER, paymentId, {
      version,
      fields: { ...fields, ...changed },
      amountSent: "expected" in changed,
    });
  return { tx, save };
}

describe("BUD-07@poc FR 23: saving the page «Змінити платіж»", () => {
  it("BUD-07@poc FR 23: an unknown payment and an old version write nothing", async () => {
    const { tx, save } = setup();
    expect(await save(3, { name: "Зал" }, "p2")).toEqual({ kind: "not-found" });
    expect(await save(2, { name: "Зал" })).toEqual({ kind: "conflict", version: 3 });
    expect(tx.updatePayment).not.toHaveBeenCalled();
    expect(tx.enqueueHandOff).not.toHaveBeenCalled();
  });

  it("BUD-07@poc FR 23: nothing changed — no write, no audit entry, the version stays", async () => {
    const { tx, save } = setup();
    const done = await save(3, { expected: Money.of("40", "EUR") });
    expect(done).toMatchObject({ kind: "done", result: { version: 3 }, handOffs: [] });
    expect(tx.updatePayment).not.toHaveBeenCalled();
    expect(tx.enqueueHandOff).not.toHaveBeenCalled();
  });

  it("BUD-07@poc FR 23: the user's audit entry has the changed fields alone, before and after", async () => {
    const { tx, save } = setup();
    const done = await save(3, { expected: Money.of("45", "EUR"), name: "Зал" });
    expect(done).toMatchObject({ kind: "done", result: { version: 4 } });
    expect(tx.enqueueHandOff).toHaveBeenCalledTimes(1);
    expect(tx.enqueueHandOff).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: "recurring.payment",
        entityId: "p1",
        actorAccountId: "u1",
        action: "update",
        changes: [
          { field: "name", before: "Спортзал", after: "Зал" },
          { field: "amount", before: "40", after: "45" },
        ],
      }),
    );
  });

  it("BUD-07@poc FR 23, FR 11: an amount not sent stays the one learnt meanwhile, not the one read before the lock", async () => {
    // The charge of 20 October was paid with 44: the charges make 44 the expected amount.
    const paid = {
      id: "t1",
      accountId: "a1",
      date: "2026-10-20",
      amount: "-44.00",
      currency: "EUR",
      counterparty: "m1",
    };
    const row = { ...gym, merchantId: "m1", anchorDate: "2026-09-20", createdOn: "2026-10-01" };
    const { tx, save } = setup([paid], row);
    tx.lockPayment.mockResolvedValueOnce({ ...row, current: Money.of("44", "EUR") });
    await save(3, { frequency: "week" });
    expect(tx.updatePayment.mock.calls[0]![1].expected.equals(Money.of("44", "EUR"))).toBe(true);
  });

  it("BUD-07@poc FR 23, FR 11: an amount not sent is the one the charges give now, written by the system first", async () => {
    const paid = {
      id: "t1",
      accountId: "a1",
      date: "2026-10-20",
      amount: "-44.00",
      currency: "EUR",
      counterparty: "m1",
    };
    const row = { ...gym, merchantId: "m1", anchorDate: "2026-09-20", createdOn: "2026-10-01" };
    const { tx, save } = setup([paid], row);
    const done = await save(3, { name: "Зал", anchorDate: "2026-09-20" });
    expect(tx.setCurrentAmount).toHaveBeenCalledTimes(1);
    expect(tx.updatePayment.mock.calls[0]![2]).toBeNull();
    expect(tx.updatePayment.mock.calls[0]![1].current?.equals(Money.of("44", "EUR"))).toBe(true);
    expect(done).toMatchObject({
      handOffs: [
        { actorAccountId: null, changes: [{ field: "expectedAmount", before: "40", after: "44" }] },
        { actorAccountId: "u1", changes: [{ field: "name", before: "Спортзал", after: "Зал" }] },
      ],
    });
  });
});

/**
 * FR 23 «Уже сплачені лишаться як були» — of every payment: a change of one does not take the transaction that paid
 * another's charge. Gym B (category c1) is paid on the 10th; payment A is changed on 10 December to take after it.
 */
describe("BUD-07@poc FR 23: a changed payment takes transactions after the others", () => {
  const DAY = "2026-12-10";
  const history = ["2026-09-10", "2026-10-10", "2026-11-10", DAY].map((date) => ({
    id: `t-${date}`,
    accountId: "a1",
    date,
    amount: "-40.00",
    currency: "EUR",
    counterparty: null,
  }));
  const deps: TrackingDeps = {
    history: { matching: async () => history },
    merchants: { shownMerchants: async () => new Map() },
    categories: { categoriesOf: async (_h, ids) => new Map(ids.map((i) => [i, "c1"])) },
    convert: async (amounts) =>
      amounts.map(({ amount }) => ({ value: Money.of(amount.toDecimalString(), "EUR"), approximate: true })),
    today: async () => DAY,
    newId: () => "id",
  };
  const make = (id: string, createdOn: string, more: Partial<StoredPayment> = {}): StoredPayment => ({
    ...gym,
    id,
    createdOn,
    anchorDate: "2026-09-10",
    categoryId: "c1",
    ...more,
  });
  const changed = (p: StoredPayment, to: Partial<PaymentFields>, day = DAY): StoredPayment => ({
    ...p,
    ...editPayment(p, { ...p, ...to }, [], day).payment,
  });
  const chargesOf = async (payments: StoredPayment[], id: string) =>
    (await trackSpace(deps, "h1", payments, [])).byPayment
      .get(id)!
      .charges.map((c) => [c.dueOn, c.status, c.transactionId]);

  const differs: [string, Partial<StoredPayment>][] = [
    ["category", { categoryId: "c2" }],
    ["currency", { expected: Money.of("400", "USD") }],
    ["type", { type: "income", categoryId: "c1" }],
  ];
  for (const [what, terms] of differs)
    for (const [order, a, b] of [
      ["older", "2026-09-01", "2026-10-01"],
      ["newer", "2026-10-01", "2026-09-01"],
    ] as const)
      it(`BUD-07@poc FR 23: ${what} of an ${order} payment becomes another's: that one's charges stay`, async () => {
        const A = make("a", a, terms);
        const B = make("b", b);
        const before = await chargesOf([A, B], "b");
        expect(before.filter((c) => c[1] === "paid")).not.toHaveLength(0);
        const patched = changed(A, { categoryId: "c1", type: "expense", expected: Money.of("40", "EUR") });
        expect(await chargesOf([patched, B], "b")).toEqual(before);
      });

  it("BUD-07@poc FR 23: both changed, the one changed earlier keeps its transactions", async () => {
    const A = make("a", "2026-09-01", { categoryId: "c2" });
    const B = changed(make("b", "2026-10-01"), { variable: true }, "2026-11-01");
    const before = await chargesOf([A, B], "b");
    expect(before).toContainEqual([DAY, "paid", `t-${DAY}`]);
    expect(await chargesOf([changed(A, { categoryId: "c1" }), B], "b")).toEqual(before);
  });

  it("BUD-07@poc FR 23: a second change does not take what paid another's charge after the first one", async () => {
    // A joined category c1 on 1 November, so B took the transaction of 10 November; then A's amount changes.
    const B = make("b", "2026-10-01");
    const once = changed(make("a", "2026-09-01", { categoryId: "c2" }), { categoryId: "c1" }, "2026-11-01");
    const before = await chargesOf([once, B], "b");
    expect(before).toContainEqual(["2026-11-10", "paid", "t-2026-11-10"]);
    const twice = changed(once, { expected: Money.of("45", "EUR") }, "2026-12-01");
    expect(await chargesOf([twice, B], "b")).toEqual(before);
  });
});
