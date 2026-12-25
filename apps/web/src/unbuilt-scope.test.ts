// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CATALOGUES } from "@willowsum/i18n";

/**
 * DAT-05@accounts AC7, FR 8: «Ще будується» is a narrow exception for the top menu of the canvas. Only the menu
 * («+ Додати»), the header buttons and the page of an unbuilt item may say it; everything else unfinished is hidden.
 */
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const SAYS_UNBUILT = /будується|будуються|being built/i;
const UNBUILT_KEY = /^(?:unbuilt\.\w+|shell\.(?:add|search|hide|notifications)\.unbuilt)$/;
// A message key of the exception as source code writes it, the built-up `unbuilt.${id}` too.
const KEY_IN_SOURCE = /["'`](unbuilt\.(?:\w+|\$\{\w+\})|shell\.\w+\.unbuilt)["'`]/g;

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
const sources = ["apps/web/src", "packages/ui/src", "apps/api/src"]
  .flatMap((dir) => walk(join(repo, dir)))
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const code = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, "");

describe("DAT-05@accounts AC7, FR 8: «Ще будується» stays inside the top menu of the canvas", () => {
  it("DAT-05@accounts AC7: only the messages of the menu, the header buttons and the unbuilt page say it", () => {
    // The two real locales: en-XA is a generated pseudo-locale.
    for (const locale of ["uk", "en"] as const) {
      const keys = Object.entries(CATALOGUES[locale] as Record<string, string>)
        .filter(([, value]) => SAYS_UNBUILT.test(value))
        .map(([key]) => key);
      expect(keys.length, locale).toBeGreaterThan(0);
      expect(
        keys.filter((key) => !UNBUILT_KEY.test(key)),
        locale,
      ).toEqual([]);
    }
  });

  it("DAT-05@accounts AC7: only the menu, the header buttons and the unbuilt page use those messages", () => {
    const users = Object.fromEntries(
      sources
        .map((file) => {
          const keys = [...code(file).matchAll(KEY_IN_SOURCE)].map((m) => m[1]!);
          return [relative(repo, file), [...new Set(keys)].sort()] as const;
        })
        .filter(([, keys]) => keys.length > 0),
    );
    expect(users).toEqual({
      "apps/web/src/pages/UnbuiltPage.tsx": ["unbuilt.back", "unbuilt.title"],
      "apps/web/src/pages/shellContent.ts": ["shell.add.unbuilt"],
      "apps/web/src/routing/routes.ts": ["unbuilt.${id}"],
      "packages/ui/src/shell/HeaderTools.tsx": [
        "shell.hide.unbuilt",
        "shell.notifications.unbuilt",
        "shell.search.unbuilt",
      ],
    });
  });

  it("DAT-05@accounts AC7: no shipped source writes the words itself, past the catalogues", () => {
    expect(sources.filter((f) => SAYS_UNBUILT.test(code(f))).map((f) => relative(repo, f))).toEqual([]);
  });
});
