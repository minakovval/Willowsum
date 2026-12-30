import { BRAND_NAME } from "@willowsum/domain-kernel";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mailSender, syntheticMailSender } from "./index.ts";

/**
 * `pnpm evaluator`'s mail sink (#1140; lead decision 2026-12-04): only the synthetic adapter, only when the sink
 * path is given, only letters to `@example.com` personas, in a 0600 file. The runner's endpoint reads it
 * (tools/evaluator/lib/confirm-links.mjs).
 */
const letter = (to: string) => ({
  to,
  subject: `Підтвердьте email для ${BRAND_NAME}`,
  text: "Посилання:\nhttp://localhost:5176/#/verify?token=synthetic",
});
const NO_LIVE = () => {
  throw new Error("live options are not read in test mode");
};

describe("#1140 evaluator mail sink", () => {
  let dir: string;
  let sink: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-mail-sink-"));
    sink = path.join(dir, "mail-sink.jsonl");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const lines = () =>
    fs
      .readFileSync(sink, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as unknown);

  it("appends one JSON line per letter to an @example.com persona, in a file of mode 0600", async () => {
    const outbox = syntheticMailSender({ sinkFile: sink });
    await outbox.send(letter("olena@example.com"));
    await outbox.send(letter("Taras@Example.COM"));
    expect(lines()).toEqual([letter("olena@example.com"), letter("Taras@Example.COM")]);
    expect(fs.statSync(sink).mode & 0o777).toBe(0o600);
    expect(outbox.sent).toHaveLength(2);
  });

  it("drops every other recipient silently: kept in memory, never written", async () => {
    const outbox = syntheticMailSender({ sinkFile: sink });
    for (const to of [
      "olena@example.org",
      "olena@example.com.evil.test",
      "olena@sub.example.co",
      "owner@gmail.test",
    ])
      await outbox.send(letter(to));
    expect(fs.existsSync(sink)).toBe(false);
    expect(outbox.sent).toHaveLength(4);
    await outbox.send(letter("olena@example.com"));
    expect(lines()).toEqual([letter("olena@example.com")]);
  });

  it("a sink file that already existed with a wider mode is narrowed to 0600", async () => {
    fs.writeFileSync(sink, "", { mode: 0o644 });
    fs.chmodSync(sink, 0o644);
    await syntheticMailSender({ sinkFile: sink }).send(letter("olena@example.com"));
    expect(fs.statSync(sink).mode & 0o777).toBe(0o600);
  });

  it("without the sink path nothing is written anywhere (fail closed)", async () => {
    const outbox = mailSender("test", NO_LIVE);
    await outbox.send(letter("olena@example.com"));
    expect(fs.readdirSync(dir)).toEqual([]);
    const withEmpty = mailSender("test", NO_LIVE, {});
    await withEmpty.send(letter("olena@example.com"));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("the synthetic adapter with the sink when selected in test mode", async () => {
    const outbox = mailSender("test", NO_LIVE, { sinkFile: sink });
    expect("sent" in outbox).toBe(true);
    await outbox.send(letter("olena@example.com"));
    expect(lines()).toHaveLength(1);
  });

  it("never with the real mail provider: the live mode with a sink is refused", () => {
    expect(() =>
      mailSender("live", () => ({ apiKey: "synthetic", from: "no-reply@example.org" }), { sinkFile: sink }),
    ).toThrow(/only with the synthetic mail adapter/);
    expect(fs.existsSync(sink)).toBe(false);
  });

  it("a relative sink path is refused", () => {
    expect(() => syntheticMailSender({ sinkFile: "mail-sink.jsonl" })).toThrow(/absolute path/);
  });
});
