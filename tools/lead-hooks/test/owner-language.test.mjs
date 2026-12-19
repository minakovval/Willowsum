// Створено: 2026-11-27 · Оновлено: 2026-12-19
// The lead's Stop hook: messages to the owner in Ukrainian (decision log 2026-11-27-owner-language-hook.md). No network.
// Fixtures: test/fixtures/*.jsonl, synthetic transcripts. Run: node --test tools/lead-hooks
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { CHAT_REASON, REASON, chatTexts, hookOutput, letterCounts, needsUkrainian, prose } from "../owner-language.mjs";

const SCRIPT = fileURLToPath(new URL("../owner-language.mjs", import.meta.url));
const SETTINGS = fileURLToPath(new URL("../../../.claude/settings.json", import.meta.url));
const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}.jsonl`, import.meta.url));
const run = (input) => spawnSync(process.execPath, [SCRIPT], { input, encoding: "utf8", timeout: 10_000 });
const stop = (name, extra = {}) =>
  JSON.stringify({ hook_event_name: "Stop", session_id: "s", transcript_path: fixture(name), stop_hook_active: false, ...extra });

const passes = (input) => {
  const r = run(input);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
};
const blocks = (input) => {
  const r = run(input);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
  assert.deepEqual(JSON.parse(r.stdout), { decision: "block", reason: REASON });
};

describe("owner-language Stop hook", () => {
  it("lets a Ukrainian message to the owner through (earlier English text in the turn does not count)", () => {
    passes(stop("lead-uk"));
  });

  it("blocks an English message to the owner with the Ukrainian reason", () => {
    blocks(stop("lead-en"));
    assert.match(REASON, /українською/);
  });

  it("joins the text blocks of the last message when the transcript splits it over several lines", () => {
    blocks(stop("lead-en-split"));
  });

  it("a Ukrainian message with code, a fenced block, paths, a SHA, a URL, a table and an @-mention passes", () => {
    passes(stop("lead-mixed"));
  });

  it("«Нічого нового для вас.» passes (too short to judge and Cyrillic anyway)", () => {
    passes(stop("lead-nothing-new"));
  });

  it("a turn that ends without text passes", () => {
    passes(stop("lead-no-text"));
  });

  it("the /pr-pipeline command also marks the lead session", () => {
    blocks(stop("lead-command-en"));
  });

  it("project threads are checked: a claude/project-thread-* branch or a project session title, without pr-pipeline", () => {
    const en = "The pull request is merged and the next task is queued; nothing else needs your attention right now.";
    const turn = { type: "assistant", message: { id: "m1", role: "assistant", content: [{ type: "text", text: en }] } };
    const read = (entries) => () => entries.map((e) => JSON.stringify(e)).join("\n");
    const out = (entries) => hookOutput(JSON.stringify({ transcript_path: "x" }), read(entries));
    for (const mark of [
      { gitBranch: "claude/project-thread-pr-12" },
      { type: "custom-title", customTitle: "Willowsum · координатор · 2026-12-20" },
      { type: "custom-title", customTitle: "Willowsum · гілка · PRC-02 · move" },
      { type: "ai-title", aiTitle: "Willowsum · CI і синхронізація" },
    ]) {
      assert.match(out([{ type: "user", message: { role: "user", content: "go" }, ...mark }, turn]), /"decision":"block"/);
    }
    for (const mark of [{ gitBranch: "claude/adoring-cray-feh4dh" }, { gitBranch: "feature/claude/project-thread-x" }, { customTitle: "Інша сесія" }, { customTitle: "Нотатки про Willowsum · гілка" }]) {
      assert.equal(out([{ type: "user", message: { role: "user", content: "go" }, ...mark }, turn]), "");
    }
  });

  describe("project thread with chat tools (home folder, no thread branch, a title of its own)", () => {
    const EN = "The pull request is merged and the next task is queued; nothing else needs your attention right now.";
    const UK = "PR злито, наступне завдання в черзі; від вас зараз нічого не потрібно, я напишу, коли буде результат.";
    const prompt = (text) => ({ type: "user", isMeta: true, gitBranch: "HEAD", message: { role: "user", content: text } });
    const say = (text) => ({ type: "assistant", message: { id: "a" + Math.random(), role: "assistant", content: [{ type: "text", text }] } });
    const call = (name, input) => ({
      type: "assistant",
      message: { id: "c" + Math.random(), role: "assistant", content: [{ type: "tool_use", id: "t", name, input }] },
    });
    const result = { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "{}" }] } };
    const out = (entries) =>
      hookOutput(JSON.stringify({ transcript_path: "x" }), () => entries.map((e) => JSON.stringify(e)).join("\n"));
    const BLOCK = JSON.stringify({ decision: "block", reason: CHAT_REASON });

    it("blocks an English post_message of this turn with the chat reason (edit_message)", () => {
      assert.equal(out([prompt("<wake>…</wake>"), call("mcp__hearthbot__post_message", { text: EN }), result]), BLOCK);
      assert.match(CHAT_REASON, /edit_message/);
    });

    it("a Ukrainian post_message passes, even when the plain reply text (unseen by the owner) is English", () => {
      assert.equal(out([prompt("wake"), say(EN), call("mcp__hearthbot__post_message", { text: UK }), result, say(EN)]), "");
    });

    it("checks edit_message and the owner-facing fields of request_decision, not the note kinds", () => {
      assert.equal(out([prompt("wake"), call("mcp__hearthbot__edit_message", { message_id: "cmsg_1", text: EN })]), BLOCK);
      const card = (see_more) =>
        call("mcp__hearthbot__request_decision", {
          question: "Злити зараз?",
          see_more,
          options: [
            { id: "merge now please", label: "Так", consequence: "Зливаємо одразу", notes: [{ kind: "pro", text: "Швидше" }, { kind: "con", text: "Ризик" }] },
            { value: "wait for the next batch", label: "Ні" },
          ],
          recommended: 0,
        });
      assert.equal(out([prompt("wake"), card(EN)]), BLOCK);
      assert.equal(out([prompt("wake"), card(UK)]), "");
    });

    it("checks the progress checklist the owner sees in the thread", () => {
      assert.equal(out([prompt("wake"), call("mcp__hearthbot__update_progress_checklist", { text: EN })]), BLOCK);
      assert.equal(out([prompt("wake"), call("mcp__hearthbot__update_progress_checklist", { text: UK })]), "");
    });

    it("only this turn counts: an English post before the last prompt does not block", () => {
      const list = [prompt("w1"), call("mcp__hearthbot__post_message", { text: EN }), result, prompt("w2"), call("mcp__hearthbot__post_message", { text: UK })];
      assert.equal(out(list), "");
      assert.deepEqual(chatTexts(list), [UK]);
    });

    it("message_coordinator, no_reply_needed and react are not for the owner; a turn without a post passes", () => {
      const list = [
        prompt("wake"),
        call("mcp__hearthbot__message_coordinator", { text: EN }),
        call("mcp__hearthbot__react", { message_id: "cmsg_1", emoji: "eyes" }),
        call("mcp__hearthbot__no_reply_needed", { reason: "nothing_to_add" }),
        say(EN),
      ];
      assert.equal(out(list), "");
    });

    it("a long run of word characters in a post (no slash) is checked in linear time, well inside the 10 s hook timeout", () => {
      const t = Date.now();
      assert.equal(out([prompt("wake"), call("mcp__hearthbot__post_message", { text: "a".repeat(200_000) })]), BLOCK);
      assert.ok(Date.now() - t < 2000, `took ${Date.now() - t} ms`);
    });

    it("stop_hook_active true passes at once", () => {
      const list = [prompt("wake"), call("mcp__hearthbot__post_message", { text: EN })];
      assert.equal(hookOutput(JSON.stringify({ transcript_path: "x", stop_hook_active: true }), () => list.map((e) => JSON.stringify(e)).join("\n")), "");
    });
  });

  it("a session that never loaded pr-pipeline is not checked", () => {
    passes(stop("other-en"));
  });

  it("stop_hook_active true passes at once (no loop)", () => {
    passes(stop("lead-en", { stop_hook_active: true }));
  });

  it("malformed input passes: empty, not JSON, null, no transcript_path, a missing file", () => {
    for (const input of ["", "not json", "null", "[]", "{}", JSON.stringify({ transcript_path: 7 })]) passes(input);
    passes(JSON.stringify({ transcript_path: fixture("does-not-exist") }));
    assert.equal(hookOutput("{}", () => { throw new Error("boom"); }), "");
    assert.equal(hookOutput(JSON.stringify({ transcript_path: "x" }), () => { throw new Error("boom"); }), "");
  });

  it("broken transcript lines are skipped; the valid lines still decide", () => {
    blocks(stop("lead-broken"));
  });

  it("prose() drops code, URLs, paths, SHAs, ids and mentions", () => {
    const left = prose(
      "`pnpm typecheck` ```js\nconst x = 1;\n``` https://example.com/a/b tools/lead-hooks/owner-language.mjs " +
        "settings.json f344289a0c1d @reviewer session_01Si6vs2 PRC-02 claude/adoring-cray-feh4dh-langhook",
    );
    assert.equal(letterCounts(left).latin, 0, left);
  });

  it("short English text below the threshold passes; long English text blocks", () => {
    assert.equal(needsUkrainian("Merged #741."), false);
    assert.equal(needsUkrainian("Merged #741. The checks are green and the next PR is in review now."), true);
    assert.equal(needsUkrainian("Злито #741. Перевірки зелені, наступний PR на рецензії (review-pr, CI green)."), false);
  });

  it("runs fast: the largest fixture in well under a second", () => {
    const t = Date.now();
    passes(stop("lead-mixed"));
    assert.ok(Date.now() - t < 2000);
  });

  it(".claude/settings.json runs this script as the only Stop hook, timeout 10", () => {
    const settings = JSON.parse(readFileSync(SETTINGS, "utf8"));
    const groups = settings.hooks.Stop;
    assert.equal(groups.length, 1);
    assert.equal(groups[0].matcher, undefined);
    assert.deepEqual(groups[0].hooks, [
      { type: "command", command: 'node "$CLAUDE_PROJECT_DIR/tools/lead-hooks/owner-language.mjs"', timeout: 10 },
    ]);
  });
});
