import { describe, expect, it, vi } from "vitest";

import { parseBudget } from "../../file-parsers/index.ts";
import { budgeted } from "./parse-budget.ts";
import type { ParsePorts } from "./parse.ts";

const ports = () => ({
  parse: vi.fn<ParsePorts["parse"]>(),
  readEngine: vi.fn<NonNullable<ParsePorts["readEngine"]>>(),
  readBoth: vi.fn<NonNullable<ParsePorts["readBoth"]>>(),
});
const bytes = new Uint8Array();
/** What the fakes are called with: nothing of it is read. */
const rest = ["h", bytes, {}, {}, undefined] as unknown as Parameters<ParsePorts["parse"]>;
const input = {} as Parameters<NonNullable<ParsePorts["readEngine"]>>[1];

describe("ARC-06@poc FR 4: one job or request reads from one budget", () => {
  it("IMP-19@main-flows FR 2: every read of a statement, of every file, is given the same budget", async () => {
    const own = ports();
    const budget = parseBudget();
    const given = budgeted(own, budget);
    await given.parse(...rest);
    await given.parse(...rest);
    await given.readEngine(bytes, input, {});
    await given.readBoth("h", bytes, {}, input, {});
    expect(own.parse.mock.calls.map((call) => call[5])).toEqual([budget, budget]);
    expect(own.readEngine.mock.calls[0]![3]).toBe(budget);
    expect(own.readBoth.mock.calls[0]![5]).toBe(budget);
  });

  it("ARC-06@poc FR 4: the next job or request starts with a budget of its own", async () => {
    const own = ports();
    await budgeted(own).parse(...rest);
    await budgeted(own).parse(...rest);
    const [first, second] = own.parse.mock.calls.map((call) => call[5]);
    expect(first!.leftMs()).toBe(600_000);
    expect(second).not.toBe(first);
  });

  it("ARC-06@poc FR 4: a space without the new engine's reads stays without them", () => {
    const given = budgeted({ parse: ports().parse } as Pick<ParsePorts, "parse" | "readEngine" | "readBoth">);
    expect(given.readEngine).toBeUndefined();
    expect(given.readBoth).toBeUndefined();
  });
});
