// Створено: 2026-12-18
// Security review of PR #1916 (A5, АН-6): `rulesRead` and the facts of a log never carry a non-rule path or crash on a
// crafted line. Synthetic logs only.
// Run: node --test tools/token-report/test/sec1916-extras.test.mjs
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activeMinutes, extraErrors, leadFacts, runFacts } from "../extras.mjs";

const j = (o) => JSON.stringify(o);
const read = (file_path) => j({ type: "assistant", message: { id: "m1", usage: { input_tokens: 1 }, content: [{ type: "tool_use", name: "Read", input: { file_path } }] } });
const user = ["al", "ice"].join("");

describe("sec #1916: rulesRead keeps rule files only", () => {
  it("a «..» segment or a .claude/projects path never reaches rulesRead", () => {
    const hostile = [
      `/srv/Willowsum/.claude/../../../home/${user}/Documents/tax.pdf`,
      `/home/willowsum-${user}/.claude/projects/-home-willowsum-${user}-Willowsum/0a1b.jsonl`,
      `/srv/Willowsum/docs/process/..`,
    ];
    for (const p of hostile) assert.deepEqual(runFacts(read(p)).rulesRead, [], p);
  });
  it("journal-check rejects such a path in rulesRead", () => {
    const r = { schema: 2, kind: "pr", rulesRead: [`.claude/../../home/${user}/x.md`] };
    assert.deepEqual(extraErrors(r), ["rulesRead: invalid value"]);
  });
  it("real rule files still pass", () => {
    const ok = ["/srv/Willowsum/AGENTS.md", "/srv/Willowsum/.claude/skills/review-pr/SKILL.md", "/srv/Willowsum/.claude/settings.json", "/srv/Willowsum/docs/process/sp.md"];
    assert.deepEqual(runFacts(ok.map(read).join("\n")).rulesRead, [".claude/settings.json", ".claude/skills/review-pr/SKILL.md", "AGENTS.md", "docs/process/sp.md"]);
  });
});

describe("sec #1916: a crafted log line fails safe", () => {
  const log = ["null", "7", j({ type: "user", timestamp: "2026-12-01T10:00:00Z", message: { content: [{ type: "text", text: { toString: 1 } }] } })].join("\n");
  it("runFacts, leadFacts and activeMinutes skip non-object and odd-typed records", () => {
    assert.equal(runFacts(log).brief, 0);
    assert.equal(leadFacts(log).compactions, 0);
    assert.equal(activeMinutes([log], "2026-12-01"), 1);
  });
});
