import { createHash } from "node:crypto";

/**
 * S1 (docs/plans/release-ui-base.md): the pure parts of the screenshot tool — the list of what is shot, the file names,
 * the settings that make a shot repeat byte for byte, the manifest and the contact sheet. No browser here.
 */

/** One window width for every shot (owner decision 2026-12-10: 1280 px only). */
export const VIEWPORT = { width: 1280, height: 800 };
/** The clock of every page: a fixed instant, so no date or relative time moves between two runs. */
export const FIXED_TIME = "2026-12-10T09:00:00.000Z";
export const CONTEXT = {
  viewport: VIEWPORT,
  deviceScaleFactor: 1,
  locale: "uk-UA",
  timezoneId: "Europe/Kyiv",
  colorScheme: "light",
  reducedMotion: "reduce",
  serviceWorkers: "block",
};
/** Switches off what moves or blinks: animations, transitions, the caret. */
export const FREEZE_CSS = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}`;

/** Pages of the app that need no id in the address (hash routes of apps/web/src/routing/routes.ts). */
export const PAGES = [
  ["budget", "/planning/budget"],
  ["goals", "/planning/goals"],
  ["recurring", "/planning/recurring"],
  ["debts", "/planning/debts"],
  ["debts-plan", "/planning/debts/plan"],
  ["debts-strategy", "/planning/debts/strategy"],
  ["debts-progress", "/planning/debts/progress"],
  ["budget-new", "/planning/budget/new"],
  ["budget-compare", "/planning/budget/compare"],
  ["budget-plan", "/planning/budget/plan"],
  ["budget-trend", "/planning/budget/trend"],
  ["budget-flow", "/planning/budget/money-flow"],
  ["budget-settings-accounts", "/planning/budget/settings/accounts"],
  ["budget-settings-general", "/planning/budget/settings/general"],
  ["new-recurring", "/planning/recurring/new"],
  ["new-goal", "/planning/goals/new"],
  ["transactions", "/money/transactions"],
  ["transactions-review", "/money/transactions/review"],
  ["transactions-pairs", "/money/transactions/pairs"],
  ["transactions-rules", "/money/transactions/rules"],
  ["transactions-rule-suggestions", "/money/transactions/rules/suggestions"],
  ["transactions-import", "/money/transactions/import"],
  ["transactions-import-templates", "/money/transactions/import/templates"],
  ["new-transaction", "/money/transactions/new"],
  // E-4: the detail page of one transaction of the fixture (TRANSACTIONS[0]).
  ["transaction-detail", "/money/transactions/b1000000-0000-4000-8000-000000000001"],
  // E-4 note 30: the list with the detail panel beside it (a click on the first row opens it; the list gets the compact table).
  ["transaction-detail-panel", "/money/transactions", 'section.tx-list a[href*="/money/transactions/b1000000-0000-4000-8000-000000000001"]'],
  ["accounts", "/money/accounts"],
  ["new-account", "/money/accounts/new"],
  ["import", "/import"],
  ["settings", "/settings"],
  ["settings-profile", "/settings/profile"],
  ["settings-household", "/settings/household"],
  ["settings-categories", "/settings/categories"],
  ["no-access", "/no-access"],
  ["sign-in", "/login"],
  ["sign-up", "/signup"],
  ["not-found", "/not-found-sample"],
].map(([id, path, click]) => ({ kind: "page", id, path, url: `/#${path}`, ...(click ? { click } : {}) }));

export const GALLERY_PATH = "/gallery/tokens";

/**
 * Release ds, row B2: the design versions every shot is made in. Same names and default as `DESIGNS` and
 * `DEFAULT_DESIGN` of `packages/ui/src/tokens/design.ts` (tested). The names of shots do not follow the default: a v1
 * shot keeps the plain id and file (`budget`, `pages/budget.png`) and a v2 shot the suffix (`budget.v2`,
 * `pages/budget.v2.png`), so the switch of the default (part 4) changes no name in the before/after or the approved set.
 */
export const DESIGNS = ["v1", "v2"];
export const DEFAULT_DESIGN = "v2";
/** The version whose shots have no suffix; also the version of a shot without `design` (made before part 3). */
export const PLAIN_DESIGN = "v1";

/** `--design v1,v2` → the listed versions in the order of `DESIGNS`; empty → all; an unknown or repeated name throws. */
export function parseDesigns(arg) {
  const names = String(arg ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (names.length === 0) return [...DESIGNS];
  for (const n of names) if (!DESIGNS.includes(n)) throw new Error(`--design: unknown design version «${n}» (known: ${DESIGNS.join(", ")})`);
  if (new Set(names).size !== names.length) throw new Error("--design: a version is listed twice");
  return DESIGNS.filter((d) => names.includes(d));
}

/** The id of a shot in a design version: plain for v1, `<id>.<version>` for another. */
export const designId = (id, design = PLAIN_DESIGN) => (design === PLAIN_DESIGN ? id : `${id}.${design}`);

/** The address that opens a target in a design version: `?design=` before the hash route (read by theme-init.js). */
export const designUrl = (url, design) => `/?design=${design}${url.replace(/^\//, "")}`;

/** The shots of the app pages (whole page) and the top of the gallery page (58 000 px tall: its sections are shot one by one); the gallery's sections are added from the page itself. */
export function targets() {
  return [
    ...PAGES,
    { kind: "gallery", id: "gallery", path: GALLERY_PATH, url: `/#${GALLERY_PATH}` },
  ];
}

/** A file-name-safe id (`g-list-row` stays, anything else becomes `-`). */
export const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** The relative file of a shot: pages and the gallery page in `pages/`, gallery sections in `components/`. */
export const fileOf = (kind, id, design = PLAIN_DESIGN) =>
  `${kind === "component" ? "components" : "pages"}/${slug(id)}${design === PLAIN_DESIGN ? "" : `.${design}`}.png`;

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * The manifest: what was shot, with the hash of every image. Sorted by file, no time and no machine in it, so the same
 * pages give the same bytes of the manifest; the before/after step (the follow-up of S1) compares two manifests.
 */
export function manifestOf(entries, env) {
  return {
    version: 1,
    viewport: VIEWPORT,
    fixedTime: FIXED_TIME,
    locale: CONTEXT.locale,
    timezone: CONTEXT.timezoneId,
    browser: env.browser,
    // B2 part 3: the versions shot (an added key); a shot without `design` is of v1.
    designs: env.designs ?? [PLAIN_DESIGN],
    shots: [...entries].sort((a, b) => a.file.localeCompare(b.file)),
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/**
 * The contact sheet as one static HTML file. Images by relative path, no script, no network. `title` names the sheet;
 * `groups` are `[heading, kind]` pairs — «pages» (S1) and «components» (S1л, the sheet «бібліотека»).
 */
export function sheetHtml(manifest, { title = "Знімки застосунку", groups } = {}) {
  const designs = manifest.designs ?? [PLAIN_DESIGN];
  // B2 part 3: with more than one design version, every group is repeated per version («Сторінки · v2»).
  const sets =
    groups ??
    designs.flatMap((d) =>
      [
        ["Сторінки", "page"],
        ["Галерея", "gallery"],
        ["Компоненти", "component"],
      ].map(([heading, kind]) => [designs.length > 1 ? `${heading} · ${d}` : heading, kind, d]),
    );
  const body = sets
    .map(([heading, kind, design]) => {
      const items = manifest.shots.filter((s) => s.kind === kind && (design === undefined || (s.design ?? PLAIN_DESIGN) === design));
      if (items.length === 0) return "";
      const cells = items
        .map(
          (s) =>
            `<figure><a href="${esc(s.file)}"><img src="${esc(s.file)}" alt="${esc(s.id)}" loading="lazy"></a>` +
            `<figcaption><code>${esc(s.id)}</code> <small>${esc(s.path)} · ${s.width}×${s.height}</small></figcaption></figure>`,
        )
        .join("\n");
      return `<section><h2>${esc(heading)} (${items.length})</h2><div class="grid">\n${cells}\n</div></section>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="uk"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:14px system-ui,sans-serif;margin:16px;background:#f4f4f4;color:#111}h1{font-size:20px}h2{font-size:16px;margin-top:24px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}figure{margin:0;background:#fff;border:1px solid #ccc;padding:6px}
img{width:100%;height:auto;display:block;border:1px solid #eee}figcaption{margin-top:4px;word-break:break-all}</style></head>
<body><h1>${esc(title)}</h1><p>${manifest.viewport.width} px · ${esc(manifest.timezone)} · ${esc(manifest.fixedTime)} · ${esc(manifest.browser)} · вигадані дані</p>
${body}
</body></html>
`;
}

/** A design-system item id as the gallery's `data-component` hook names it: CMP-07, DS-06, CHT-02. */
export const COMPONENT_ID = /^(CMP|DS|CHT|GRID|UX)-\d+[a-z]?$/;
export const LIBRARY_SHEET = "library.html";

const byNumber = (a, b) => a.localeCompare(b, "en", { numeric: true });

/**
 * S1л: the registry of the sheet «бібліотека» — one entry per `/gallery/` section (`kind: component` shots), grouped by
 * component id. Fails loudly (throws) on a section without `components`, a malformed id or a duplicate entry id: a
 * component missing its label must not slip into the sheet unnoticed. `expected` (optional) is the list of section ids
 * the gallery page has; every one of them must have an entry.
 */
export function libraryOf(shots, expected) {
  const entries = [];
  const seen = new Set();
  for (const s of shots.filter((x) => x.kind === "component")) {
    if (!Array.isArray(s.components) || s.components.length === 0) {
      throw new Error(`gallery section «${s.id}» has no data-component: name its CMP-/DS- id in the gallery`);
    }
    for (const c of s.components) {
      if (!COMPONENT_ID.test(c)) throw new Error(`gallery section «${s.id}»: «${c}» is not a CMP-/DS-/CHT- id`);
    }
    if (seen.has(s.id)) throw new Error(`gallery section id «${s.id}» is not unique`);
    seen.add(s.id);
    entries.push({ id: s.id, component: s.components[0], components: s.components, title: s.title ?? s.id, file: s.file, width: s.width, height: s.height });
  }
  for (const id of expected ?? []) {
    if (!seen.has(id)) throw new Error(`gallery section «${id}» has no image: it is missing from the sheet «бібліотека»`);
  }
  entries.sort((a, b) => byNumber(a.component, b.component) || a.id.localeCompare(b.id));
  const components = [...new Set(entries.map((e) => e.component))];
  return { sheet: LIBRARY_SHEET, components, entries };
}

/**
 * The sheet «бібліотека» as one static HTML file (relative image paths, no script, no network), grouped by component;
 * each picture is labelled with the component id and the state group the gallery heading names.
 */
export function librarySheetHtml(manifest) {
  const lib = manifest.library;
  const body = lib.components
    .map((c) => {
      const items = lib.entries.filter((e) => e.component === c);
      const cells = items
        .map(
          (e) =>
            `<figure data-component="${esc(e.components.join(" "))}" data-entry="${esc(e.id)}"><a href="${esc(e.file)}"><img src="${esc(e.file)}" alt="${esc(`${e.components.join(" ")} · ${e.title}`)}" loading="lazy"></a>` +
            `<figcaption><code>${esc(e.components.join(" "))}</code> ${esc(e.title)} <small>${esc(e.id)} · ${e.width}×${e.height}</small></figcaption></figure>`,
        )
        .join("\n");
      return `<section id="${esc(c)}"><h2>${esc(c)} (${items.length})</h2><div class="grid">\n${cells}\n</div></section>`;
    })
    .join("\n");
  return sheetHtml({ ...manifest, shots: [] }, { title: "Бібліотека компонентів" }).replace("\n</body>", `${body}\n</body>`);
}
