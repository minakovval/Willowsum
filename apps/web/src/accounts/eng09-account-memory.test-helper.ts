import { fakeApi, type Reply } from "../auth/testing.tsx";
import type { Format } from "./memory/memoryModel.ts";

/** Fixtures of the account memory screen's tests (ENG-09@engine). Synthetic data only. */
export const A = "00000000-0000-4000-8000-000000000001";
export const F = "00000000-0000-4000-8000-0000000000f1";
export const BASE = `/v1/import/accounts/${A}/formats`;
export const card = `#/money/accounts/${A}`;
export const memory = `${card}/memory`;

type FieldOf = Format["fields"][number];
export const field = (
  name: FieldOf["field"],
  value: unknown,
  columns: number[] = [],
  over: Partial<FieldOf> = {},
) => ({ field: name, undistinguished: false, ground: "person", value, columns, ...over }) as FieldOf;

export const FIELDS = [
  field("delimiter", ";", [], { ground: "proof" }),
  field("dateOrder", "dmy", [1]),
  field("direction", { rule: "as-marked" }, [2]),
  field("amount", "single", [2]),
  field("fee", null, [], { undistinguished: true, ground: null }),
];

export const format = (over: Partial<Format> = {}): Format => ({
  id: F,
  number: 1,
  version: 3,
  confirmedAt: "2026-06-02T10:00:00Z",
  columns: [
    { column: 1, name: "datum" },
    { column: 2, name: "bedrag" },
    { column: 3, name: null },
  ],
  fields: FIELDS,
  ...over,
});

export const ok = (body: unknown): Reply => ({ status: 200, body });

export function api(
  over: Parameters<typeof fakeApi>[0] = {},
  { formats = [format()], write = true }: { formats?: Format[]; write?: boolean } = {},
) {
  return fakeApi({
    [`GET /v1/accounts/${A}`]: ok({
      id: A,
      kind: "current",
      group: "cash",
      name: "Картка",
      institution: null,
      number: { last4: "4417", masked: "••4417" },
      note: null,
      status: "active",
      closedOn: null,
      source: "import",
      openedOn: "2025-01-01",
      owners: [],
      currencies: [],
      adjustments: [],
      savings: null,
      deposit: null,
      creditCard: null,
      loan: null,
    }),
    "GET /v1/me/features": ok({ features: ["import.reading-engine"] }),
    "GET /v1/me/permissions": ok({
      permissions: write ? ["household.data.read", "household.data.write"] : ["household.data.read"],
    }),
    [`GET ${BASE}`]: ok({ items: formats }),
    ...over,
  });
}
