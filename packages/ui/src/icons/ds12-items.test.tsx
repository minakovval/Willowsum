import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { STATUS_DICTIONARY } from "../status/dictionary.ts";
import { StatusMark } from "../status/StatusMark.tsx";
import { CATEGORY_ICON_NAMES } from "./CategoryIcon.tsx";
import { ICON_NAMES } from "./Icon.tsx";
import { parseSvg } from "./registry.ts";

/**
 * DS-12@poc items 9, 11, 12 and 13 on the real markup and the real sources: status marks, and the absence of
 * photos, uploads and illustrations in this release. The icon set itself is in `icons.criteria.test.tsx`.
 */
afterEach(cleanup);

/** The repository root: vitest runs from `packages/ui`. */
const root = resolve(process.cwd(), "../..");
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const full = join(dir, n);
    if (n === "node_modules" || n === "dist") return [];
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
const productFiles = [
  ...walk(join(root, "apps/web")),
  ...walk(join(root, "packages/ui")),
  ...walk(join(root, "packages/api-contract")),
].filter((f) => !/node_modules|\.test\./.test(f));
const sources = productFiles.filter(
  (f) => /\.(tsx?|css|html|json)$/.test(f) && !/package(-lock)?\.json$|tsconfig/.test(f),
);
const rel = (f: string) => relative(root, f);

const PARAMS = {
  amount: "2,00 €",
  percent: "86 %",
  date: "5 лис.",
  days: "5",
  count: "3",
  month: "грудень",
  state: "x",
  total: "9",
  covered: "1",
  months: "2",
  fields: "Сума",
};

describe("DS-12@poc no photos, uploads or illustrations", () => {
  it("DS-12@poc FR 9: a status mark is never an icon alone — every entry shows its marker with its word, and the word stays in the accessible name when only the marker is drawn", () => {
    const withMarker = STATUS_DICTIONARY.filter((e) => e.marker !== "" && e.family !== "k");
    expect(withMarker.length).toBeGreaterThan(30);
    for (const e of withMarker) {
      const { container, unmount } = render(
        <I18nProvider initialLocale="uk">
          <StatusMark id={e.id} arrow="▲" params={PARAMS} />
        </I18nProvider>,
      );
      const marker = container.querySelector(".ws-status-marker")!;
      const word = container.querySelector(".ws-status-word")!;
      expect(marker.textContent, e.id).not.toBe("");
      expect(word.textContent?.trim().length, e.id).toBeGreaterThan(0);
      expect(container.querySelector("svg"), e.id).toBeNull();
      // The marker and the word are one decorative pair; the reader gets the status once, as a word.
      expect(marker.getAttribute("aria-hidden")).toBe("true");
      expect(container.querySelector(".ws-visually-hidden")!.textContent).toMatch(/^Статус: .+/);
      unmount();
    }
    const { container } = render(
      <I18nProvider initialLocale="uk">
        <StatusMark id={withMarker[0]!.id} arrow="▲" params={PARAMS} markerOnly />
      </I18nProvider>,
    );
    expect(container.querySelector(".ws-status-word")).toBeNull();
    expect(container.querySelector(".ws-visually-hidden")!.textContent).toMatch(/^Статус: .+/);
  });

  it("DS-12@poc FR 11: no object photos or images — no `<img>`, `<picture>`, image URL or raster file in the product", () => {
    expect(sources.length).toBeGreaterThan(100);
    for (const f of sources.filter((x) => /\.(tsx|html)$/.test(x))) {
      const text = readFileSync(f, "utf8");
      expect(text, rel(f)).not.toMatch(/<img[\s>]|<picture[\s>]|<image[\s>]|new Image\(/);
    }
    for (const f of sources.filter((x) => x.endsWith(".css")))
      expect(readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), rel(f)).not.toMatch(/url\(/);
    const files = [...productFiles, ...walk(join(root, "apps/web/public"))];
    // The only raster files are the tab and home-screen icons of the brand mark, drawn from brand/ (DS-02) — no photo.
    const brandIcons = ["apps/web/public/apple-touch-icon.png", "apps/web/public/favicon-32.png"];
    const raster = files.filter((f) => /\.(png|jpe?g|gif|webp|avif|bmp|heic)$/i.test(f)).map(rel);
    expect(raster.filter((f) => !brandIcons.includes(f))).toEqual([]);
  });

  it("DS-12@poc FR 12: real photos cannot be uploaded — no file input, no form upload, no attachment request in the web app or the contract", () => {
    const client = productFiles.filter((f) =>
      /apps\/web\/src|packages\/ui\/src|packages\/api-contract/.test(f),
    );
    // The statement upload of the import wizard (IMP-01@poc FR 3, IMP-08@poc FR 2) is the one file input and the one
    // FormData of the web app, together with the history-file upload (BUD-21@poc FR 1; HistoryUploadDialog.tsx,
    // rules/history/api.ts); both accept statement and history formats only.
    const statementUpload =
      /apps\/web\/src\/(import\/(FilesStep\.tsx|api\.ts)|rules\/history\/(HistoryUploadDialog\.tsx|api\.ts))$/;
    expect(readFileSync(join(root, "apps/web/src/import/FilesStep.tsx"), "utf8")).toContain(
      'const ACCEPT = ".csv,.tsv,.xlsx,.xls";',
    );
    expect(readFileSync(join(root, "apps/web/src/rules/history/HistoryUploadDialog.tsx"), "utf8")).toContain(
      'const ACCEPT = ".csv,.tsv,.xlsx,.xls,text/csv,text/tab-separated-values";',
    );
    for (const f of client.filter((x) => /\.(tsx?|json)$/.test(x) && !statementUpload.test(x))) {
      const text = readFileSync(f, "utf8");
      expect(text, rel(f)).not.toMatch(
        /type=["']file["']|type:\s*["']file["']|new FormData|<input[^>]*accept=/,
      );
      // The contract names its one multipart route (checked below); the web app and the UI kit send none.
      if (!/packages\/api-contract/.test(f)) expect(text, rel(f)).not.toMatch(/multipart\/form-data/);
    }
    const contract = readFileSync(join(root, "packages/api-contract/openapi.json"), "utf8");
    expect(contract).not.toMatch(/image\/(png|jpeg)|"\/[a-z/{}-]*(upload|attachments?|photos?)/i);
    // The multipart routes are the statement upload of an import batch (IMP-01@poc FR 3) and the history-file upload
    // (BUD-21@poc FR 1, part a; the same checks): CSV, TSV, XLSX and XLS only, checked by content on the server
    // (ARC-06 FR 4), so no photo can be stored through either.
    const paths = (
      JSON.parse(contract) as { paths: Record<string, Record<string, { requestBody?: unknown }>> }
    ).paths;
    const multipart = Object.entries(paths).flatMap(([path, ops]) =>
      Object.entries(ops)
        .filter(([, op]) => JSON.stringify(op.requestBody ?? {}).includes("multipart/form-data"))
        .map(([method]) => `${method} ${path}`),
    );
    expect(multipart).toEqual(["post /v1/import/batches/{batchId}/files", "post /v1/import/history-files"]);
  });

  it("DS-12@poc FR 13: no illustrations, mascots or stock photos — the only vector images are the brand mark files, the favicon and the icon glyphs of the registry", () => {
    const all = [...walk(join(root, "apps/web")), ...walk(join(root, "packages/ui"))]
      .filter((f) => /\.svg$/.test(f) && !/node_modules/.test(f))
      .map(rel)
      .sort();
    // Release ds, row B4: icon glyphs live one per role in packages/ui/src/icons/svg/; each file there must be the
    // glyph of a registered icon role (ICON_NAMES), never a picture: parseSvg throws on anything but outline shapes
    // with their geometry attributes. Release ds, row C2a prep: svg-v1/ holds design v1's frozen copy, same rule.
    // Release ds, row C2b part 1: svg-category-v1/ holds the category glyphs, each the glyph of a category icon name.
    // Release ds, row C2b part 2: svg-category/ holds the design v2 category glyphs, same rule.
    const glyphDirs = [
      "packages/ui/src/icons/svg/",
      "packages/ui/src/icons/svg-v1/",
      "packages/ui/src/icons/svg-category-v1/",
      "packages/ui/src/icons/svg-category/",
    ];
    const dirOf = (f: string) => glyphDirs.find((d) => f.startsWith(d) && !f.slice(d.length).includes("/"));
    const glyphs = all.filter((f) => dirOf(f) !== undefined);
    for (const f of glyphs) {
      const name = f.slice(dirOf(f)!.length, -".svg".length);
      const names: readonly string[] = dirOf(f)!.includes("category") ? CATEGORY_ICON_NAMES : ICON_NAMES;
      expect(names, f).toContain(name);
      expect(parseSvg(name, readFileSync(join(root, f), "utf8")).length, f).toBeGreaterThan(0);
    }
    const svgs = all.filter((f) => !glyphs.includes(f));
    expect(svgs).toEqual([
      "apps/web/public/favicon.svg",
      "packages/ui/src/brand/assets/app-icon.svg",
      "packages/ui/src/brand/assets/mark-dark.svg",
      "packages/ui/src/brand/assets/mark-light.svg",
      "packages/ui/src/brand/assets/mark-mono.svg",
    ]);
  });
});
