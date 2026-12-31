import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it, vi } from "vitest";
import type { PaymentFields } from "../domain/index.ts";
import { updatePayment } from "./index.ts";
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

function setup() {
  const tx = {
    lockPayment: vi.fn(async (_h: string, id: string) => (id === gym.id ? gym : null)),
    payments: async () => [gym],
    marks: async () => [],
    holds: async () => [],
    updatePayment: vi.fn(async (_h: string, p: StoredPayment) => ({ ...p, version: p.version + 1 })),
    enqueueHandOff: vi.fn(async () => {}),
  };
  let id = 0;
  const deps: TrackingDeps = {
    history: { matching: async () => [] },
    merchants: { shownMerchants: async () => new Map() },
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
});
