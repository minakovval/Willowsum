// The basis of every field of every operation (ENG-06 FR 7, ENG-07 FR 6). Rules are kept once and an operation holds
// only their indexes, one typed array per field: 100 000 operations stay a few megabytes. Plain data, so it can leave
// the parse worker.
import type { RecordLedger } from "../ledger.ts";
import type { SplitRecord } from "../table/records.ts";
import { FactsError, makeRule, type Rule } from "./rule.ts";

/** The fields that change the money or the count, and the description. */
export const OPERATION_FIELDS = [
  "date",
  "amount",
  "direction",
  "currency",
  "account",
  "state",
  "description",
] as const;
export type OperationField = (typeof OPERATION_FIELDS)[number];

export interface OperationFacts {
  /** By operation, in file order: its record of the ledger and its file line. */
  readonly records: Uint32Array;
  readonly lines: Uint32Array;
  readonly rules: readonly Rule[];
  /** By field and operation, an index into `rules`. */
  readonly ruleOf: Readonly<Record<OperationField, Uint32Array>>;
}

export interface OperationFactsBuilder {
  /** Gives the rule to these records, or to every operation; a later call wins. */
  readonly apply: (rule: Rule, records?: Iterable<number>) => void;
  /** Throws while any operation lacks a rule for any field: an open or «no-column» rule is fine, a gap is not. */
  readonly build: () => OperationFacts;
}

const perField = <T>(make: (field: OperationField) => T) =>
  Object.fromEntries(OPERATION_FIELDS.map((field) => [field, make(field)])) as Record<OperationField, T>;

/** The operations are exactly the ledger's records of class `operation`; `split` gives each record its file line. */
export function operationFactsBuilder(
  ledger: Pick<RecordLedger, "records">,
  split: readonly Pick<SplitRecord, "line">[],
): OperationFactsBuilder {
  const operations = ledger.records.filter((record) => record.class === "operation");
  const records = Uint32Array.from(operations, (record) => record.index);
  const lines = new Uint32Array(operations.length);
  const operationOf = new Map<number, number>();
  records.forEach((record, operation) => {
    const line = split[record]?.line;
    if (line === undefined || !Number.isInteger(line) || line < 1) {
      throw new FactsError("LINE_MISSING", record);
    }
    lines[operation] = line;
    operationOf.set(record, operation);
  });
  const rules: Rule[] = [];
  const ids = new Map<string, number>();
  // A slot holds the index of the rule plus one; 0 is «no rule yet».
  const slots = perField(() => new Uint32Array(operations.length));

  const intern = (rule: Rule): number => {
    const copy = makeRule(rule);
    const key = JSON.stringify(copy);
    let id = ids.get(key);
    if (id === undefined) {
      id = rules.push(copy) - 1;
      ids.set(key, id);
    }
    return id;
  };

  return {
    apply(rule, only) {
      const field = OPERATION_FIELDS.find((name) => name === rule.field);
      if (field === undefined) throw new FactsError("RULE_INVALID");
      const slot = intern(rule) + 1;
      if (only === undefined) {
        slots[field].fill(slot);
        return;
      }
      for (const record of only) {
        const operation = operationOf.get(record);
        if (operation === undefined) throw new FactsError("NOT_AN_OPERATION", record);
        slots[field][operation] = slot;
      }
    },
    build() {
      const ruleOf = perField((field) =>
        slots[field].map((slot, operation) => {
          if (slot === 0) throw new FactsError("FIELD_WITHOUT_RULE", records[operation]);
          return slot - 1;
        }),
      );
      return { records, lines, rules: [...rules], ruleOf };
    },
  };
}

/** The rule of one field of one operation: its value, basis and rejected variants. */
export function ruleAt(facts: OperationFacts, operation: number, field: OperationField): Rule {
  const id = facts.ruleOf[field][operation];
  if (id === undefined) throw new FactsError("NO_SUCH_OPERATION", operation);
  return facts.rules[id]!;
}
