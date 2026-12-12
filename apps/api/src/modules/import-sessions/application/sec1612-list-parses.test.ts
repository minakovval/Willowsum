import { describe, expect, it } from "vitest";
import { parseViewOf, stateOfParses, type ParseBatchesTx } from "./parse.ts";

/**
 * Security review of #1612 (IMP-19@main-flows FR 2): the batch's list of parses that the screen polls every second
 * (the parse view) and the batch's end (`stateOfParses`) never ask the store for a file's sealed rows.
 */
function recordingTx() {
  const asked: unknown[][] = [];
  const tx = new Proxy({} as ParseBatchesTx, {
    get(_t, name) {
      if (name === "then") return undefined;
      return async (...args: unknown[]) => {
        if (name === "parses") {
          asked.push(args);
          return [];
        }
        if (name === "findBatch") return { id: args[0], state: "processing" };
        return [];
      };
    },
  });
  return { asked, tx };
}

describe("Security review of #1612: a list of a batch's parses reads no sealed rows", () => {
  it("IMP-19@main-flows FR 2: the parse view and the batch's state ask for the parses with no file's rows", async () => {
    const view = recordingTx();
    await parseViewOf(view.tx, "b");
    const state = recordingTx();
    await stateOfParses(state.tx, "b");
    expect([...view.asked, ...state.asked]).toEqual([["b"], ["b"]]);
  });
});
