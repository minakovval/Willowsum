// @vitest-environment node
// The copydeck (tools/copydeck): rows from the catalogues, unnamed screens, the list of changed texts.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRows, changes, problems } from "../../../tools/copydeck/lib.mjs";
import { en } from "./messages/en.ts";
import { uk } from "./messages/uk.ts";

const CLI = fileURLToPath(new URL("../../../tools/copydeck/index.mjs", import.meta.url));
const run = (args: string[], cwd?: string) =>
  spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });

describe("copydeck rows", () => {
  it("merges plural forms into one row, without repeats", () => {
    const rows = buildRows(
      { "goal.days.one": "день", "goal.days.few": "дні", "goal.days.many": "днів" },
      { "goal.days.one": "day", "goal.days.other": "days", "goal.days.many": "days" },
    );
    expect(rows).toEqual([
      {
        group: "Бюджет і цілі",
        name: "Стан цілі",
        key: "goal.days.*",
        uk: "день\nдні\nднів",
        en: "day\ndays",
      },
    ]);
  });

  it("does not merge a word such as goal.other on its own", () => {
    expect(buildRows({ "goal.other": "Інше" }, { "goal.other": "Other" })[0]?.key).toBe("goal.other");
  });

  it("skips the gallery and orders rows by section", () => {
    const texts = { "gallery.title": "x", "planning.goals.title": "b", "shell.title": "a" };
    expect(buildRows(texts, texts).map((r) => [r.name, r.key])).toEqual([
      ["Меню і верхня панель", "shell.title"],
      ["Цілі", "planning.goals.title"],
    ]);
  });
});

describe("copydeck problems", () => {
  it("names an unnamed prefix, an example key and the file to edit", () => {
    const texts = { ...uk, "brandNew.title": "x", "planning.x.title": "y", "planning.x.hint": "z" };
    const found = problems(texts, texts);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/"brandNew".*"brandNew\.title".*tools\/copydeck\/sections\.mjs/);
    expect(found[1]).toMatch(/"planning\.x".*"planning\.x\.title".*tools\/copydeck\/sections\.mjs/);
  });

  it("reports a section that no longer has any key", () => {
    const without = Object.fromEntries(Object.entries(uk).filter(([key]) => !key.startsWith("brand.")));
    expect(problems(without, without)).toEqual([expect.stringMatching(/"brand".*sections\.mjs/)]);
  });

  it("finds none in the real catalogues", () => {
    expect(problems(uk, en)).toEqual([]);
  });
});

describe("copydeck changes", () => {
  it("lists added, changed and removed texts with old and new values", () => {
    const before = { uk: { "shell.a": "А", "shell.b": "Б" }, en: { "shell.a": "A", "shell.b": "B" } };
    const after = { uk: { "shell.a": "А2", "shell.c": "В" }, en: { "shell.a": "A", "shell.c": "C" } };
    const name = "Меню і верхня панель";
    expect(changes(before, after)).toEqual([
      { kind: "changed", name, key: "shell.a", old: { uk: "А", en: "A" }, new: { uk: "А2", en: "A" } },
      { kind: "added", name, key: "shell.c", new: { uk: "В", en: "C" } },
      { kind: "removed", name, key: "shell.b", old: { uk: "Б", en: "B" } },
    ]);
  });
});

describe("copydeck CLI", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "copydeck-test-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("builds the page and its data", () => {
    const result = run(["build", "--out", dir, "--commit", "abc1234"]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "texts.json"), "utf8"))).toEqual(buildRows(uk, en));
    expect(JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")).commit).toBe("abc1234");
    expect(readFileSync(join(dir, "index.html"), "utf8")).toContain("texts.json");
  });

  it("lists the texts changed since the merge base", () => {
    const messages = join(dir, "packages/i18n/src/messages");
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
    const write = (lang: string, text: string) =>
      writeFileSync(join(messages, `${lang}.ts`), `export const ${lang} = { "shell.a": "${text}" };\n`);
    mkdirSync(messages, { recursive: true });
    writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
    write("uk", "Було");
    write("en", "Was");
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "base", "--no-gpg-sign");
    expect(run(["changes", "--base", "HEAD"], dir).stdout).toBe("Тексти не змінено\n");
    write("uk", "Стало");
    const result = run(["changes", "--base", "HEAD"], dir);
    expect(result.stdout, result.stderr).toContain("**Меню і верхня панель**");
    expect(result.stdout).toContain("uk «Було» → «Стало»");
  });

  it("prints the usage on an unknown command", () => {
    const result = run(["publish"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("build --out");
  });
});
