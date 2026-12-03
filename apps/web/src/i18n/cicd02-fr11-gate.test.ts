// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { STATIC_ANALYSIS_TIMEOUT_MS } from "../../../../tools/test-guards/budgets.mjs";
import { en } from "../../../../packages/i18n/src/messages/en.ts";
import { uk } from "../../../../packages/i18n/src/messages/uk.ts";

vi.setConfig({ testTimeout: STATIC_ANALYSIS_TIMEOUT_MS });

/**
 * CICD-02@PoC FR 11 (translation keys, 0 hard-coded strings): the CI gate is `pnpm lint` in the job web, which runs
 * the rule `willowsum/no-hardcoded-ui-strings` (its full behaviour: noHardcodedStrings.test.ts, NFR-09 FR 1). Here:
 * the gate fails on a violating synthetic source and passes on a clean one, and it is wired into the job.
 */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const RULE = "willowsum/no-hardcoded-ui-strings";
const eslint = new ESLint({ cwd: ROOT, ruleFilter: ({ ruleId }) => ruleId === RULE });

async function lint(code: string, file: string) {
  const [result] = await eslint.lintText(code, { filePath: join(ROOT, file) });
  return result!;
}

const VIOLATING = `export const Card = ({ n }: { n: number }) => (
  <section aria-label="Рахунки">
    <h2>Гроші разом</h2>
    {n === 0 ? "No accounts yet" : null}
  </section>
);
`;
const CLEAN = `import { useT } from "@willowsum/i18n";
export const Card = ({ n }: { n: number }) => {
  const t = useT();
  return (
    <section aria-label={t("shell.nav.accounts")}>
      <h2>{t("shell.nav.money")}</h2>
      {n === 0 ? t("shell.nav.budget") : null} · {n}
    </section>
  );
};
`;

describe("CICD-02@PoC FR 11: translation keys, 0 hard-coded interface strings", () => {
  it("CICD-02@PoC FR 11: the gate fails on a violating source (3 hard-coded strings are 3 errors) in apps/web and packages/ui", async () => {
    for (const file of ["apps/web/src/pages/Cicd02Sample.tsx", "packages/ui/src/shell/Cicd02Sample.tsx"]) {
      const result = await lint(VIOLATING, file);
      expect(result.errorCount, file).toBe(3);
      expect(result.messages.every((m) => m.ruleId === RULE && m.severity === 2)).toBe(true);
    }
  });

  it("CICD-02@PoC FR 11: the gate passes a clean source where every text comes from a translation key", async () => {
    for (const file of ["apps/web/src/pages/Cicd02Sample.tsx", "packages/ui/src/shell/Cicd02Sample.tsx"]) {
      expect((await lint(CLEAN, file)).errorCount, file).toBe(0);
    }
  });

  it("CICD-02@PoC FR 11: the job web runs `pnpm lint`, and the lint script runs ESLint over the whole repository", () => {
    const wf = readFileSync(join(ROOT, ".github/workflows/pr-checks.yml"), "utf8");
    const web = /^ {2}web:\n((?: {4,}.*\n|\s*\n)*)/m.exec(wf)?.[1] ?? "";
    expect(web).toMatch(/- run: pnpm lint\n/);
    const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts as Record<
      string,
      string
    >;
    expect(scripts.lint).toMatch(/^eslint \. /);
  });

  it("CICD-02@PoC FR 11: both catalogues hold the same keys, none of them empty", () => {
    expect(Object.keys(uk).sort()).toEqual(Object.keys(en).sort());
    for (const [key, text] of [...Object.entries(uk), ...Object.entries(en)])
      expect(text.trim(), key).not.toBe("");
  });
});
