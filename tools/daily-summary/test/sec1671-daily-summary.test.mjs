// Security tests from the security review of PR #1671 (PRC-02 daily summary).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BOT_LOGIN, compose, marker, parseSessions, plan } from "../lib.mjs";
import { publish } from "../index.mjs";

const D = "2026-12-10";
const bot = { login: BOT_LOGIN, type: "Bot" };
const stranger = { login: "someone-else", type: "User" };
const prices = { version: "t", models: {} };
const data = (prs, over = {}) => ({ prs: { value: prs }, web: { value: new Map(prs.map((p) => [p.number, true])) }, sessions: { value: [] }, records: { value: [] }, prices, pending: { value: [] }, ...over });

test("sec1671: a comment by another account with the date marker is never chosen for update", () => {
  const forged = { id: 1, user: stranger, body: `${marker(D)}\nforged` };
  assert.deepEqual(plan([forged], D), { action: "create" });
  const own = { id: 2, user: bot, body: `${marker(D)}\nold` };
  assert.deepEqual(plan([forged, own], D), { action: "update", id: 2 });
});

test("sec1671: publish never PATCHes a comment authored by someone else", async () => {
  const calls = [];
  const api = async (path, o = {}) => {
    const m = o.method ?? "GET";
    calls.push(`${m} ${path.split("?")[0]}`);
    return m === "GET" ? [{ id: 66, user: stranger, body: `${marker(D)}\nforged` }] : { id: 99 };
  };
  assert.match(await publish(api, "o/r", D, "new"), /додано коментар 99/);
  assert.ok(!calls.some((c) => c.startsWith("PATCH")));
});

test("sec1671: the marker counts only at the start of the bot's comment, not quoted inside it", () => {
  const quoted = { id: 3, user: bot, body: `${marker("2026-12-09")}\n- [#5](u) title ${marker(D)}\n${marker(D)}\nmore` };
  assert.deepEqual(plan([quoted], D), { action: "create" });
});

test("sec1671: untrusted titles and table cells cannot mention, link, or forge a marker", () => {
  const evil = { number: 5, html_url: "https://example.test/5", merged_at: `${D}T01:00:00Z`, title: `@victim [x](https://evil.test) ${marker("2026-12-11")} ![i](https://evil.test/p.png)` };
  const sessions = parseSessions(["## Сесії", "| Сесія | Період | ≈ USD |", "| --- | --- | --- |", `| @victim <!-- daily-summary 2026-12-11 --> | ${D} 01:00 | 1 |`].join("\n"));
  const pending = { value: [{ line: 4, text: "- @victim [x](https://evil.test) — варіант від агента, потребує погодження" }] };
  const t = compose(D, data([evil], { sessions: { value: sessions }, pending }));
  assert.doesNotMatch(t, /(^|[^\w`])@victim/);
  assert.doesNotMatch(t, /\]\(https:\/\/evil/);
  assert.equal(t.split("<!--").length - 1, 1); // only our own marker on line 1
  assert.ok(t.startsWith(`${marker(D)}\n`));
});
