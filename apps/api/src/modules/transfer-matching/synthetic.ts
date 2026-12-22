// Synthetic confirmed and dismissed refund and hold pairs (ARC-03 FR 6, IMP-03 FR 10, FR 11) for tests and staging; loaded by tools/synthetic. Never
// real data. Each row names opaque (synthetic) ids of a purchase and its refund; half carried the purchase's category
// (the refund had none before), half kept their own (no carry). The module publishes and consumes no events.
import { defineSyntheticTable } from "@willowsum/synthetic";

export const synthetic = [
  defineSyntheticTable({
    table: "transfer_matching.refund_pairs",
    perHousehold: 4,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++) {
        const carried = i % 2 === 0;
        yield {
          household_id: household.id,
          refund_id: rng.uuid(),
          purchase_id: rng.uuid(),
          carried_version: carried ? "2" : null,
          before_category_id: null,
          before_source: carried ? "none" : null,
        };
      }
    },
  }),
  defineSyntheticTable({
    table: "transfer_matching.hold_pairs",
    perHousehold: 3,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++)
        yield { household_id: household.id, hold_id: rng.uuid(), charge_id: rng.uuid() };
    },
  }),
  defineSyntheticTable({
    table: "transfer_matching.pair_dismissals",
    perHousehold: 4,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          kind: i % 2 === 0 ? "refund" : "hold",
          first_id: rng.uuid(),
          second_id: rng.uuid(),
        };
    },
  }),
  defineSyntheticTable({
    table: "transfer_matching.pair_unpairs",
    perHousehold: 2,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++)
        yield { household_id: household.id, purchase_id: rng.uuid(), refund_id: rng.uuid() };
    },
  }),
];
