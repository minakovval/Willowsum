// Створено: 2026-12-12
// Security review of #1668: the deeper `cloudInScope` walk must not bring a foreign session into scope through text
// inside its saved events (tool outputs can quote any repository). Synthetic data only; no network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cloudInScope } from "../owner.mjs";

describe("cloudInScope ignores the saved events at any depth (#1668)", () => {
  it("a foreign session whose events name minakovval/Willowsum stays out of scope", () => {
    const foreign = { ccr: { id: "session_01Foreign", title: "Tax return", session_context: { sources: [{ git_repository: { url: "https://github.com/someone/other" } }] }, events: [{ message: { content: [{ input: { repo: "minakovval/Willowsum", project: "willowsum" } }] } }] } };
    assert.equal(cloudInScope(foreign), false);
    assert.equal(cloudInScope({ id: "session_01Foreign", title: "Tax return", events: [{ git_repository: { url: "https://github.com/minakovval/Willowsum" } }] }), false);
  });
  it("a url outside git_repository is not a repository", () => {
    assert.equal(cloudInScope({ title: "Tax return", session_context: { links: [{ url: "https://github.com/minakovval/Willowsum" }] } }), false);
  });
});

