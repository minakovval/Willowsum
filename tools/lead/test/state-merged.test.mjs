// Створено: 2026-12-20
// tools/lead/state-merged.mjs: #179 «Злито» list after mq.sh. Offline (fake gh). Run: node --test 'tools/lead/**/*.test.mjs'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addMerged, run } from "../state-merged.mjs";

const pr = (number, title = `PR ${number}`, mergedAt = "2026-12-20T08:15:30Z") => ({ number, title, mergedAt });

describe("addMerged", () => {
  it("sets today's date in the title and creates the heading when absent", () => {
    const r = addMerged("# Стан роботи — 2026-12-19\n\nтекст\n", [pr(12)], { today: "2026-12-20" });
    assert.equal(r.body, "# Стан роботи — 2026-12-20\n\nтекст\n\n## Злито (останнє)\n- #12 PR 12 (2026-12-20 08:15 UTC)\n");
    assert.equal(r.added, 1);
  });
  it("puts new lines first, keeps the next section and skips a PR already listed", () => {
    const body = "# С — 2026-12-20\n## Злито (останнє)\n- #120 old (2026-12-19 10:00 UTC)\n\n## Далі\nx\n";
    const r = addMerged(body, [pr(12), pr(120)], { today: "2026-12-20" });
    assert.equal(r.added, 1, "#12 is not #120");
    assert.equal(r.body, "# С — 2026-12-20\n## Злито (останнє)\n- #12 PR 12 (2026-12-20 08:15 UTC)\n- #120 old (2026-12-19 10:00 UTC)\n\n## Далі\nx\n");
  });
  it("drops the oldest merged lines to stay within the limit, never the new ones", () => {
    const old = Array.from({ length: 20 }, (_, i) => `- #${100 + i} ${"x".repeat(40)} (2026-12-19 10:00 UTC)`).join("\n");
    const body = `# С — 2026-12-20\n## Злито\n${old}\n`;
    const r = addMerged(body, [pr(7)], { today: "2026-12-20", limit: 400 });
    assert.ok(r.length <= 400, String(r.length));
    assert.ok(r.dropped > 0);
    assert.match(r.body, /^- #7 /m);
    assert.match(r.body, /#100 /, "newest old line kept");
    assert.doesNotMatch(r.body, /#119 /, "oldest dropped");
  });
});

describe("run", () => {
  it("refuses anything but PR numbers", async () => {
    assert.equal(await run(["12;rm"], { gh: async () => "{}", err: () => {} }), 2);
  });
  it("skips unmerged PRs and patches #179 with the merged ones", async () => {
    const calls = [];
    const gh = async (args) => {
      calls.push(args);
      if (args[0].endsWith("/pulls/5")) return JSON.stringify({ number: 5, title: "a", merged_at: "2026-12-20T09:00:00Z" });
      if (args[0].endsWith("/pulls/6")) return JSON.stringify({ number: 6, title: "b", merged_at: null });
      if (args[0].endsWith("/issues/179")) return JSON.stringify({ body: "# С — 2026-12-19\n" });
      return "{}";
    };
    const lines = [];
    assert.equal(await run(["5", "6"], { gh, out: (s) => lines.push(s), err: () => {}, now: () => "2026-12-20" }), 0);
    const patch = calls.find((a) => a[0] === "-X");
    assert.ok(patch, "patched");
    assert.match(lines.join("\n"), /added 1/);
  });
});
