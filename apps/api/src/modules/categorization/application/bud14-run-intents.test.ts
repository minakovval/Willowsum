import { describe, expect, it } from "vitest";
import type { RulesTx } from "./rules.ts";
import {
  runPart,
  type RunCounts,
  type RunDeps,
  type RunItem,
  type RunRow,
  type RunsTx,
  type TagIntent,
} from "./runs.ts";
import type { CategorizationTx } from "./transaction-categories.ts";

/**
 * BUD-14@poc FR 7, EC5 (#504): the parts of a run and of its «Відмінити» with the intents of the tags, on in-memory
 * ports (the database paths are in test/bud14-rule-tags-rollback.it.test.ts). Every id and tag is synthetic.
 */
const HOUSEHOLD = "20000000-0000-4000-8000-000000000504";
const RULE = "30000000-0000-4000-8000-000000000001";
const CATEGORY = "40000000-0000-4000-8000-000000000001";
const tx = (i: number) => `50000000-0000-4000-8000-00000000000${i}`;

type Stored = RunItem & { undo: "none" | "pending" | "restored" | "not_restored" };

function fakeRuns(run: RunRow, items: Stored[]) {
  const keys: string[] = [];
  const state = { run };
  const port: RunsTx = {
    insertRun: async () => true,
    run: async () => state.run,
    lockRun: async () => state.run,
    runs: async () => [state.run],
    counts: async (): Promise<RunCounts> => ({
      processed: items.filter((i) => i.result !== "pending").length,
      changed: items.filter((i) => i.result === "changed").length,
      manual: 0,
      file: 0,
      unchanged: items.filter((i) => i.result === "unchanged").length,
      unavailable: items.filter((i) => i.result === "unavailable").length,
      undoPending: items.filter((i) => i.undo === "pending").length,
      restored: items.filter((i) => i.undo === "restored").length,
      notRestored: items.filter((i) => i.undo === "not_restored").length,
      intents: items.filter((i) => (i.tagsIntent ?? null) !== null).length,
      undoIntents: items.filter((i) => i.undo === "pending" && (i.undoIntent ?? null) !== null).length,
    }),
    pending: async (_h, _id, limit) => items.filter((i) => i.result === "pending").slice(0, limit),
    undoPending: async (_h, _id, limit) => items.filter((i) => i.undo === "pending").slice(0, limit),
    saveItem: async (_h, _id, item) => {
      const at = items.findIndex((i) => i.ordinal === item.ordinal);
      items[at] = { ...items[at]!, ...item };
    },
    saveIntents: async (_h, _id, intents: readonly TagIntent[]) => {
      for (const { ordinal, tags } of intents) {
        const at = items.findIndex((i) => i.ordinal === ordinal && i.result === "pending" && !i.tagsIntent);
        if (at >= 0) items[at] = { ...items[at]!, tagsIntent: tags };
      }
    },
    saveUndoIntents: async (_h, _id, intents: readonly TagIntent[]) => {
      for (const { ordinal, tags } of intents) {
        const at = items.findIndex((i) => i.ordinal === ordinal && i.undo === "pending" && !i.undoIntent);
        if (at >= 0) items[at] = { ...items[at]!, undoIntent: tags };
      }
    },
    dropPending: async () => {
      for (const [at, i] of items.entries())
        if (i.result === "pending") items[at] = { ...i, result: "unavailable" };
    },
    saveUndo: async (_h, _id, ordinal, restored) => {
      const at = items.findIndex((i) => i.ordinal === ordinal);
      items[at] = { ...items[at]!, undo: restored ? "restored" : "not_restored" };
    },
    startUndo: async () => true,
    finish: async (_h, _id, status) => {
      state.run = { ...state.run, status };
    },
    enqueuePart: async (_h, _id, status, step) => {
      keys.push(`${status}:${step}`);
    },
  };
  return { port, keys, state };
}

/** Tags of module transactions by transaction; `restoreTags` as `restoreRuleTags` decides (by key and order). */
function fakeTags(tags: Map<string, string[]>) {
  const key = (n: string) => n.toLowerCase();
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((n, i) => key(n) === key(b[i]!));
  const calls: { id: string; again: boolean }[] = [];
  const port = {
    tagKey: key,
    tagsOf: async (_h: string, ids: readonly string[]) =>
      new Map(ids.filter((id) => tags.has(id)).map((id) => [id, [...tags.get(id)!]])),
    addTags: async () => ({ kind: "unchanged" as const }),
    restoreTags: async (
      _h: string,
      id: string,
      expected: readonly string[],
      next: readonly string[],
      _actor: string,
      again = false,
    ) => {
      calls.push({ id, again });
      const now = tags.get(id) ?? [];
      if (again && same(now, next)) return "restored" as const;
      if (!same(now, expected)) return "changed" as const;
      tags.set(id, [...next]);
      return "restored" as const;
    },
  };
  return { port, calls };
}

const baseRun = (status: RunRow["status"]): RunRow => ({
  id: "60000000-0000-4000-8000-000000000001",
  ruleId: RULE,
  actorAccountId: "70000000-0000-4000-8000-000000000001",
  undoActorAccountId: null,
  categoryId: CATEGORY,
  tags: ["крихке"],
  status,
  truncated: false,
  count: 3,
  createdAt: 0,
  endedAt: null,
});

const tagged = (i: number, undo: Stored["undo"]): Stored => ({
  ordinal: i,
  transactionId: tx(i),
  result: "changed",
  categoryChanged: false,
  before: null,
  afterVersion: null,
  tagsChanged: true,
  tagsBefore: [],
  tagsAfter: ["крихке"],
  beforeTagRuleId: null,
  tagsIntent: [],
  undo,
});

function ports() {
  const tagRules: { id: string; rule: string | null }[] = [];
  const audits: unknown[] = [];
  const categorization = {
    lock: async (_h: string, id: string) => ({ transactionId: id, tagRuleId: RULE, version: 1 }),
    setTagRule: async (_h: string, id: string, rule: string | null) => {
      tagRules.push({ id, rule });
    },
  } as unknown as CategorizationTx;
  const rules = {
    lockRules: async () => undefined,
    rules: async () => [] as never[],
    enqueueAudit: async (_h: string, audit: unknown) => {
      audits.push(audit);
    },
  } as unknown as RulesTx;
  return { categorization, rules, tagRules, audits };
}

const input = (runId: string) => ({ householdId: HOUSEHOLD, runId, limit: 100, now: 1, chain: true });

describe("BUD-14@poc FR 7, EC5 (#504): «Відмінити» commits the intent of its tags before a part gives them back", () => {
  it("BUD-14@poc FR 7, EC5 (#504): the first part only writes the undo intents (the tags now) and moves the chain on; the next gives the tags back", async () => {
    const tags = new Map([
      [tx(1), ["крихке"]],
      [tx(2), ["Крихке"]],
      [tx(3), []],
    ]);
    const items = [tagged(1, "pending"), tagged(2, "pending"), tagged(3, "pending")];
    const runs = fakeRuns(baseRun("undoing"), items);
    const port = fakeTags(tags);
    const deps = { tags: port.port } as unknown as RunDeps;
    const { categorization, rules, tagRules, audits } = ports();

    const first = await runPart(categorization, rules, runs.port, deps, input(runs.state.run.id));
    expect(first).toEqual({ done: false, audit: null, processed: 0 });
    expect(port.calls).toEqual([]);
    expect(items.map((i) => i.undoIntent)).toEqual([["крихке"], ["Крихке"], []]);
    expect(runs.keys).toEqual(["undoing:0:3"]);

    const second = await runPart(categorization, rules, runs.port, deps, input(runs.state.run.id));
    expect(second.done).toBe(true);
    expect(second.processed).toBe(3);
    // The third record's tag was taken off by hand before «Відмінити»: its intent had no run tag — not «again».
    expect(port.calls).toEqual([
      { id: tx(1), again: true },
      { id: tx(2), again: true },
      { id: tx(3), again: false },
    ]);
    expect(items.map((i) => i.undo)).toEqual(["restored", "restored", "not_restored"]);
    expect(tagRules).toEqual([
      { id: tx(1), rule: null },
      { id: tx(2), rule: null },
    ]);
    expect(runs.state.run.status).toBe("undone");
    expect(audits).toHaveLength(1);
  });

  it("BUD-14@poc FR 7, EC5 (#504): a retry after a part that gave the tags back and rolled back — «again», counted restored; a record without tags needs no intent", async () => {
    // The tags are already back (the rolled-back attempt); the intent from the earlier part still has the run's tags.
    const tags = new Map([[tx(1), []]]);
    const plain: Stored = { ...tagged(2, "pending"), tagsChanged: false, tagsBefore: null, tagsAfter: null };
    const items = [{ ...tagged(1, "pending"), undoIntent: ["крихке"] }, plain];
    const runs = fakeRuns({ ...baseRun("undoing"), count: 2 }, items);
    const port = fakeTags(tags);
    const { categorization, rules } = ports();

    const part = await runPart(
      categorization,
      rules,
      runs.port,
      { tags: port.port } as unknown as RunDeps,
      input(runs.state.run.id),
    );
    expect(part).toMatchObject({ done: true, processed: 2 });
    expect(port.calls).toEqual([{ id: tx(1), again: true }]);
    expect(items.map((i) => i.undo)).toEqual(["restored", "restored"]);
    expect(items[1]!.undoIntent ?? null).toBeNull();
  });

  it("BUD-14@poc FR 7, EC5 (#504): tags changed by hand to exactly the ones to give back, with the intent already without them — not restored", async () => {
    const tags = new Map([[tx(1), []]]);
    const items = [{ ...tagged(1, "pending"), undoIntent: [] }];
    const runs = fakeRuns({ ...baseRun("undoing"), count: 1 }, items);
    const port = fakeTags(tags);
    const { categorization, rules } = ports();

    await runPart(
      categorization,
      rules,
      runs.port,
      { tags: port.port } as unknown as RunDeps,
      input(runs.state.run.id),
    );
    expect(port.calls).toEqual([{ id: tx(1), again: false }]);
    expect(items[0]!.undo).toBe("not_restored");
  });
});

describe("BUD-14@poc FR 7, FR 15, EC5 (#504): a part that rolled back after its tags — the run keeps them for «Відмінити»", () => {
  const pending = (i: number, intent: string[] | null): Stored => ({
    ordinal: i,
    transactionId: tx(i),
    result: "pending",
    categoryChanged: false,
    before: null,
    afterVersion: null,
    tagsChanged: false,
    tagsBefore: null,
    tagsAfter: null,
    beforeTagRuleId: null,
    tagsIntent: intent,
    undo: "none",
  });

  it("BUD-14@poc FR 7, FR 15, EC5 (#504): the rule deleted after the rollback — records with the run's tag are «unavailable» with it as changed; the others unchanged", async () => {
    const tags = new Map([
      [tx(1), ["власне", "Крихке"]],
      [tx(2), ["крихке"]],
      [tx(3), []],
    ]);
    // 1: the rolled-back part added the tag; 2: had it before the run (intent); 3: no intent yet.
    const items = [pending(1, ["власне"]), pending(2, ["крихке"]), pending(3, null)];
    const runs = fakeRuns(baseRun("running"), items);
    const port = fakeTags(tags);
    const { categorization, rules, audits } = ports();

    const part = await runPart(
      categorization,
      rules,
      runs.port,
      { tags: port.port } as unknown as RunDeps,
      input(runs.state.run.id),
    );
    expect(part.done).toBe(true);
    expect(items.map((i) => i.result)).toEqual(["unavailable", "unavailable", "unavailable"]);
    expect(items[0]).toMatchObject({
      tagsChanged: true,
      tagsBefore: ["власне"],
      tagsAfter: ["власне", "Крихке"],
      beforeTagRuleId: RULE,
    });
    expect(items[1]!.tagsChanged).toBe(false);
    expect(items[2]!.tagsChanged).toBe(false);
    expect(runs.state.run.status).toBe("completed");
    expect(audits).toHaveLength(1);
  });

  it("BUD-14@poc FR 7, EC5 (#504): records no longer the rule's — skipped with the run's tags left behind; the next records get their intents", async () => {
    const tags = new Map([
      [tx(1), ["крихке"]],
      [tx(2), ["інше"]],
    ]);
    const items = [pending(1, []), pending(2, null)];
    const runs = fakeRuns({ ...baseRun("running"), count: 2 }, items);
    const port = fakeTags(tags);
    const { categorization, rules } = ports();
    const deps = {
      tags: port.port,
      inputs: { inputs: async () => new Map() },
      categories: { category: async () => ({ state: "active", kind: "expense" }) },
    } as unknown as RunDeps;
    const ruled = { ...rules, rules: async () => [{ id: RULE }] } as unknown as RulesTx;

    const part = await runPart(categorization, ruled, runs.port, deps, input(runs.state.run.id));
    expect(part.processed).toBe(2);
    expect(items[0]).toMatchObject({
      result: "unavailable",
      tagsChanged: true,
      tagsBefore: [],
      tagsAfter: ["крихке"],
    });
    expect(items[1]).toMatchObject({ result: "unavailable", tagsChanged: false });
  });
});
