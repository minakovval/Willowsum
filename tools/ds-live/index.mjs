#!/usr/bin/env node
// Створено: 2026-12-22 · Оновлено: 2026-12-27
// The live design system (owner 2026-12-22: «канва з актуальною дизайн системою, і щоб вона завжди була в актуальному
// стані»). Builds the files of the artifact «Willowsum — дизайн-система v2» from the code: one bundle that draws the
// real /gallery/ sections (tools/ds-live/entry.tsx), one card per section (several for a tall one, PARTS), tokens from packages/ui/src/tokens/*.ts
// (v2 = main version, v1 as the themes `v1-light` / `v1-dark` until v1 is removed), a brand book and a cover.
//
//   node tools/ds-live/index.mjs --out <dir>     write the artifact files under <dir>/project/
//   node tools/ds-live/index.mjs --check         build into a temporary folder and check the limits (CI)
//
// Nothing it writes is committed: whoever merges a look change publishes <dir>/project/ to the
// artifact (.claude/references/live-design-system.md), a weekly task is the safety net. Needs `pnpm install`
// (Vite and React from apps/web) and, for card widths and heights, Playwright's Chromium.
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildTokensJson } from '../tokens-json/lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const WEB = path.join(ROOT, 'apps/web');
const TITLE = 'Willowsum — дизайн-система v2';
const NS = 'Willowsum';
const LIMITS = { bundle: 6 * 1024 * 1024, css: 2 * 1024 * 1024, preview: 256 * 1024, font: 1024 * 1024 };
/** A card is as wide as the narrowest of these at which nothing in it is cut off; 700 px is the canvas column. */
export const WIDTHS = [700, 800, 960, 1200];
/** The canvas lays a card out no taller than this: past it the card scrolls inside. */
export const MAX_HEIGHT = 4000;

/**
 * Cards whose buttons open something over the page. A card is its own small window: a dialog is squeezed into the
 * card's height and a menu is cut off by it, so these are at least this tall, whatever they draw while closed.
 */
export const OPENS = {
  Date: 760,
  Dialog: 900,
  Field: 1360,
  FilterBar: 620,
  MoreActions: 520,
  PeriodPicker: 640,
  Popover: 520,
  Select: 900,
  SelectionBar: 460,
  Transaction: 720,
};

// A section too tall for one card is drawn by several: each hides its `hide` selectors (inside the section). The first
// keeps the section's card name, so comments on it stay. drawAll checks that together they show every block.
const CHARTS_STATES = '.gallery-charts__grid:has([data-case="line-area"])';
const STATUS_MORE = ['z2', 'i', 'yi', 'k'].map((f) => `[data-family="${f}"]`);
const TABLES = ['table-template', 'table-template-states', 'layout-skeleton'].map((c) => `[data-case="${c}"]`);
const CONTRAST_SPLIT = 36;
const contrast = (suffix, title, panel, half) => ({
  suffix,
  title,
  hide: [`.gallery-theme-panel:nth-child(${3 - panel})`, `tbody tr:nth-child(${half === 1 ? 'n+' + (CONTRAST_SPLIT + 1) : '-n+' + CONTRAST_SPLIT})`],
});
export const PARTS = {
  'g-charts': [
    { suffix: '', title: 'стовпчики', hide: ['[data-case^="line-"]', '[data-case="goal-projection"]', CHARTS_STATES] },
    { suffix: 'Lines', title: 'лінії', hide: ['.gallery-charts > p', '[data-case="view-button"]', '[data-case^="bar-"]', '.gallery-charts__grid'] },
    { suffix: 'LineStates', title: 'стани ліній', hide: [`.gallery-charts > :not(${CHARTS_STATES})`] },
  ],
  'g-icons': [
    { suffix: '', title: 'набір', hide: ['#g-icons-insurance', ':not(.gallery-icon-group) > h3:has(+ .gallery-icons--pairs)', ':not(.gallery-icon-group) > .gallery-icons--pairs'] },
    { suffix: 'Pairs', title: 'страхування й похідні', hide: ['.gallery-icon-group:not(#g-icons-insurance)'] },
  ],
  'g-status': [
    { suffix: '', title: 'родини А–Ж', hide: [...STATUS_MORE, '.gallery-status__case'] },
    { suffix: 'More', title: 'решта родин і приклади', hide: ['.gallery-status > p', `.gallery-status__family:not(${STATUS_MORE.join(', ')})`] },
  ],
  'g-templates': [
    { suffix: '', title: 'заголовки, картки, списки', hide: TABLES },
    { suffix: 'Tables', title: 'таблиці й каркас сторінки', hide: [`.gallery-templates > :not(${TABLES.join(', ')})`] },
  ],
  'g-contrast': [
    contrast('', 'світла тема, 1', 1, 1),
    contrast('Light2', 'світла тема, 2', 1, 2),
    contrast('Dark', 'темна тема, 1', 2, 1),
    contrast('Dark2', 'темна тема, 2', 2, 2),
  ],
};

/** The cards of the sections: one each, or one per part. */
export function cardsOf(sections, parts = PARTS) {
  for (const id of Object.keys(parts)) {
    if (!sections.some((s) => s.id === id)) throw new Error(`parts for an unknown section ${id}`);
  }
  const cards = sections.flatMap((s) =>
    (parts[s.id] ?? [null]).map((p, i) =>
      p ? { ...s, name: s.name + p.suffix, title: `${s.title}: ${p.title}`, part: i, hide: p.hide } : s,
    ),
  );
  const names = new Set();
  for (const c of cards) {
    if (names.has(c.name)) throw new Error(`two cards are named ${c.name}`);
    names.add(c.name);
  }
  return cards;
}

/** The narrowest width at which `overflows(width)` finds nothing cut off. */
export async function fitWidth(name, overflows) {
  let found = [];
  for (const width of WIDTHS) {
    found = await overflows(width);
    if (!found.length) return width;
  }
  throw new Error(`card ${name} does not fit even at ${WIDTHS.at(-1)} px: ${found.slice(0, 4).join('; ')}`);
}

/** The card's height for its marker; a card the canvas would scroll inside stops the build. */
export function cardHeight(name, drawn) {
  const height = Math.max(120, OPENS[name] ?? 0, drawn + 8);
  if (height > MAX_HEIGHT) throw new Error(`card ${name} is ${height} px tall (limit ${MAX_HEIGHT}): split its section in PARTS`);
  return height;
}

// ---------- sections of /gallery/ ----------

export function readSections() {
  const src = readFileSync(path.join(WEB, 'src/pages/GalleryTokensPage.tsx'), 'utf8');
  const uk = readFileSync(path.join(ROOT, 'packages/i18n/src/messages/uk.ts'), 'utf8');
  const text = (key) => {
    const m = uk.match(new RegExp(`^\\s*"${key.replace(/\./g, '\\.')}":\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'm'));
    if (!m) throw new Error(`uk.ts has no string ${key}`);
    return JSON.parse(`"${m[1]}"`);
  };
  const out = [];
  for (const m of src.matchAll(/<Section\s+id="([^"]+)"\s+component="([^"]*)"\s+title=\{([^}]*)\}/g)) {
    const [, id, component, titleExpr] = m;
    const key = titleExpr.match(/^t\("([^"]+)"\)$/)?.[1];
    if (!key) throw new Error(`section ${id}: title is not t("…"): ${titleExpr}`);
    out.push({ id, codes: component.split(/\s+/).filter(Boolean), title: text(key), name: cardName(id) });
  }
  const all = (src.match(/<Section\b/g) ?? []).length;
  if (out.length !== all) throw new Error(`parsed ${out.length} of ${all} <Section> entries in GalleryTokensPage.tsx`);
  const names = new Set();
  for (const s of out) {
    if (names.has(s.name)) throw new Error(`two sections give the card name ${s.name}`);
    names.add(s.name);
  }
  return out;
}

export function cardName(id) {
  const name = id.replace(/^g-/, '').split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  // The name becomes a folder under components/: letters and digits only, never a path.
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) throw new Error(`section id ${id} does not give a plain card name`);
  return name;
}

export function groupOf(section) {
  const c = section.codes;
  if (c.some((x) => x.startsWith('CHT-')) || c.includes('CMP-47') || c.includes('DS-07')) return 'Графіки';
  if (c.every((x) => x.startsWith('DS-'))) return 'Основи';
  return 'Компоненти';
}

// ---------- bundle ----------

/**
 * The bundle inlines every font as base64 (bundle.css has a 2 MB limit), and each @fontsource face lists woff2 and
 * woff: the woff copy is never used by a browser that draws the canvas, so only this build leaves it out.
 */
const woff2Only = {
  postcssPlugin: 'ds-live-woff2-only',
  AtRule: {
    'font-face': (rule) => {
      if (!rule.source?.input?.file?.includes('@fontsource')) return;
      rule.walkDecls('src', (decl) => {
        const sources = decl.value.split(/,(?=\s*(?:url|local)\()/);
        if (!sources.some((s) => /format\(\s*['"]woff2['"]\s*\)/.test(s))) return;
        const kept = sources.filter((s) => !/format\(\s*['"]woff['"]\s*\)/.test(s)).join(',');
        // Set only on a change: a new value calls this visitor again.
        if (kept !== decl.value) decl.value = kept;
      });
    },
  },
};

export async function buildBundle(cards, outDir) {
  const req = createRequire(path.join(WEB, 'package.json'));
  const vite = await import(req.resolve('vite'));
  const react = (await import(req.resolve('@vitejs/plugin-react'))).default;
  const pkg = (name) => path.dirname(req.resolve(`${name}/package.json`));
  const virtual = '\0virtual:ds-sections';
  const tmp = mkdtempSync(path.join(tmpdir(), 'ds-live-'));
  await vite.build({
    configFile: false,
    root: WEB,
    logLevel: 'warn',
    mode: 'production',
    define: { 'process.env.NODE_ENV': '"production"' },
    css: { postcss: { plugins: [woff2Only] } },
    plugins: [
      react(),
      {
        name: 'ds-sections',
        // The entry lives outside apps/web: its bare imports resolve as if it were an apps/web source file.
        async resolveId(id, importer) {
          if (id === 'virtual:ds-sections') return virtual;
          if (importer?.startsWith(HERE) && !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0'))
            return this.resolve(id, path.join(WEB, 'src/main.tsx'), { skipSelf: true });
          return null;
        },
        load: (id) => (id === virtual ? `export const SECTIONS = ${JSON.stringify(cards.map(({ id, name, part, hide }) => ({ id, name, part, hide })))};` : null),
      },
    ],
    resolve: {
      alias: [
        { find: /^react$/, replacement: path.join(pkg('react'), 'index.js') },
        { find: /^react\/(.*)$/, replacement: `${pkg('react')}/$1` },
        { find: /^react-dom$/, replacement: path.join(pkg('react-dom'), 'index.js') },
        { find: /^react-dom\/(.*)$/, replacement: `${pkg('react-dom')}/$1` },
      ],
      dedupe: ['react', 'react-dom'],
    },
    build: {
      outDir: tmp,
      emptyOutDir: true,
      minify: true,
      cssCodeSplit: false,
      assetsInlineLimit: () => true,
      lib: { entry: path.join(HERE, 'entry.tsx'), name: NS, formats: ['iife'], fileName: () => 'bundle.js', cssFileName: 'bundle' },
    },
  });
  const files = readdirSync(tmp);
  const css = files.find((f) => f.endsWith('.css'));
  if (!files.includes('bundle.js') || !css) throw new Error(`vite wrote ${files.join(', ')}`);
  let js = readFileSync(path.join(tmp, 'bundle.js'), 'utf8');
  // The artifact inlines the bundle in a <script>: these two sequences would end or change it.
  js = js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
  const header = { format: 4, namespace: NS, components: cards.map((c) => ({ name: c.name })) };
  writeFileSync(path.join(outDir, 'components/bundle.js'), `/* @ds-bundle: ${JSON.stringify(header)} */\n${js}\nObject.assign(${NS}, ${NS}.cards);\n`);
  copyFileSync(path.join(tmp, css), path.join(outDir, 'components/bundle.css'));
  rmSync(tmp, { recursive: true, force: true });
}

// ---------- tokens ----------

const hex2 = (n) => Math.round(n).toString(16).padStart(2, '0');
function parseColor(v) {
  let m = v.match(/^#([0-9a-f]{3,8})$/i);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1);
  }
  m = v.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p[3] ?? 1];
  }
  throw new Error(`cannot mix colour ${v}`);
}
function mix(a, pct, b) {
  const [x, y] = [parseColor(a), parseColor(b)];
  const w = pct / 100;
  const c = [0, 1, 2].map((i) => x[i] * w + y[i] * (1 - w));
  const al = x[3] * w + y[3] * (1 - w);
  return `#${c.map(hex2).join('')}${al < 1 ? hex2(al * 255) : ''}`;
}

/** Flattens one version's colour values: `{ref}` stays an alias, color-mix() is computed, var() is refused. */
function resolveColors(tokens, theme) {
  const byName = new Map(tokens.map((t) => [t.name, t]));
  const value = (name, seen = new Set()) => {
    if (seen.has(name)) throw new Error(`colour loop at ${name}`);
    seen.add(name);
    const t = byName.get(name);
    if (!t) throw new Error(`unknown colour ${name}`);
    const v = typeof t.value === 'string' ? t.value : t.value[theme];
    return concrete(v, seen);
  };
  const concrete = (v, seen) => {
    const ref = v.match(/^\{([^}]+)\}$/);
    if (ref) return value(ref[1], seen);
    const m = v.match(/^color-mix\(in srgb,\s*(.+?)\s+(\d+(?:\.\d+)?)%,\s*(.+)\)$/);
    if (m) return mix(concrete(m[1].trim(), new Set(seen)), Number(m[2]), concrete(m[3].trim(), new Set(seen)));
    if (/var\(|color-mix|calc\(/.test(v)) throw new Error(`colour value the canvas cannot read: ${v}`);
    return v;
  };
  return (t) => {
    const v = typeof t.value === 'string' ? t.value : t.value[theme];
    return /^\{[^}]+\}$/.test(v) ? v : concrete(v, new Set([t.name]));
  };
}

export function buildCanvasTokens(t, notes, sha, date) {
  const v2 = buildTokensJson({ ...t, DEFAULT_DESIGN: 'v2' }, notes);
  const v1 = buildTokensJson({ ...t, DEFAULT_DESIGN: 'v1' }, notes);
  const themes = [
    { id: 'light', name: 'v2 · Світла', src: v2, theme: 'light' },
    { id: 'dark', name: 'v2 · Темна', src: v2, theme: 'dark' },
    { id: 'v1-light', name: 'v1 · Світла (до вилучення v1)', src: v1, theme: 'light' },
    { id: 'v1-dark', name: 'v1 · Темна (до вилучення v1)', src: v1, theme: 'dark' },
  ];
  const resolvers = themes.map((th) => ({ id: th.id, byName: new Map(th.src.color.tokens.map((x) => [x.name, x])), get: resolveColors(th.src.color.tokens, th.theme) }));
  const color = {
    themes: themes.map(({ id, name }) => ({ id, name })),
    tokens: v2.color.tokens.map((tok) => {
      const value = {};
      for (const r of resolvers) {
        const own = r.byName.get(tok.name);
        value[r.id] = own ? r.get(own) : r.get(tok);
      }
      return { name: tok.name, value, usage: tok.usage };
    }),
  };
  const shadowOf = (src, theme, name) => src.shadow.tokens.find((x) => x.name === name)?.value[theme];
  const shadow = {
    tokens: v2.shadow.tokens.map((tok) => ({
      name: tok.name,
      value: Object.fromEntries(themes.map((th) => [th.id, shadowOf(th.src, th.theme, tok.name) ?? tok.value[th.theme]])),
      usage: tok.usage,
    })),
  };
  const plain = (fam) => ({ tokens: v2[fam].tokens.map(({ name, value, usage }) => ({ name, value: String(value), usage })) });
  const out = {
    name: TITLE,
    meta: {
      source: 'github',
      repo: 'minakovval/Willowsum',
      ref: `main@${sha}`,
      package: 'packages/ui',
      paths: { tokens: ['packages/ui/src/tokens/*.ts'], components: ['packages/ui/src', 'apps/web/src/pages/GalleryTokensPage.tsx'], generator: 'tools/ds-live/index.mjs' },
      components: { from: '/gallery/ (GalleryTokensPage.tsx), one card per section' },
      synced: date,
    },
    color,
    type: { fonts: [], families: Object.fromEntries(Object.entries(v2.type.families).map(([k, v]) => [k, v.replace(/"/g, '')])), groups: v2.type.groups },
    spacing: plain('spacing'),
    radius: plain('radius'),
    shadow,
    layout: plain('layout'),
    layer: plain('zIndex'),
    opacity: plain('opacity'),
    blur: plain('blur'),
    // No motion family on the canvas: durations and easings are listed as plain values under one family.
    timing: { tokens: [...plain('duration').tokens, ...plain('easing').tokens] },
  };
  for (const [fam, v] of Object.entries(out)) {
    if (!v?.tokens) continue;
    if (fam !== "color" && v.tokens.length > 60) throw new Error(`family ${fam} has ${v.tokens.length} tokens (canvas limit 60)`);
    for (const x of v.tokens) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(x.name)) throw new Error(`token name ${x.name}`);
      if (/var\(|color-mix/.test(JSON.stringify(x.value)) && fam !== 'layout') throw new Error(`${fam}.${x.name}: ${JSON.stringify(x.value)}`);
    }
  }
  return out;
}

export function splitColorFamily(tokens) {
  // The canvas allows at most 60 tokens a family; colours are split by their part of the system.
  const fams = { color: [], chart: [], category: [] };
  for (const t of tokens.tokens) {
    if (/^(chart|heat|usage|over|goal|mark)-/.test(t.name)) fams.chart.push(t);
    else if (/^asset-/.test(t.name)) fams.category.push(t);
    else fams.color.push(t);
  }
  return fams;
}

function tokensCss(tj) {
  const lines = [`/* ${TITLE} — generated from tokens.json */`];
  const themes = tj.color.themes.map((x) => x.id);
  const colorFams = Object.entries(tj).filter(([, v]) => v?.themes);
  const resolve = (v) => v.replace(/\{([^}]+)\}/g, (_, n) => `var(--${n})`);
  themes.forEach((th, i) => {
    lines.push(`${i === 0 ? ':root, ' : ''}[data-theme="${th}"] {`);
    for (const [, fam] of colorFams) for (const t of fam.tokens) lines.push(`  --${t.name}: ${resolve(t.value[th])};`);
    for (const t of tj.shadow.tokens) lines.push(`  --${t.name}: ${t.value[th]};`);
    lines.push('}');
  });
  lines.push(':root {');
  for (const [fam, v] of Object.entries(tj)) {
    if (!v?.tokens || v.themes || fam === 'shadow') continue;
    for (const t of v.tokens) lines.push(`  --${t.name}: ${t.value};`);
  }
  for (const [k, v] of Object.entries(tj.type.families)) lines.push(`  --font-${k}: ${v};`);
  lines.push('}');
  return lines.join('\n') + '\n';
}

function tokensMd(tj) {
  const out = [`# Токени\n`, `Згенеровано з \`packages/ui/src/tokens/*.ts\` (${tj.meta.ref}). У коді змінна має префікс \`--ws-\`.\n`];
  for (const [fam, v] of Object.entries(tj)) {
    if (!v?.tokens) continue;
    out.push(`\n## ${fam}\n`, '| Токен | Значення | Де вживати |', '|---|---|---|');
    for (const t of v.tokens) {
      const val = typeof t.value === 'string' ? t.value : Object.entries(t.value).map(([k, x]) => `${k}: ${x}`).join('<br>');
      out.push(`| \`${t.name}\` | ${val.replace(/\|/g, '\\|')} | ${(t.usage ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
    }
  }
  return out.join('\n') + '\n';
}

// ---------- cards, README, cover ----------

export function preview(card, { height = 600, width = WIDTHS[0] } = {}) {
  // Without `width` the canvas draws the card at its column width; with it, at that width and scaled down.
  const wide = width > WIDTHS[0] ? ` width=${width}` : '';
  return `<!-- @dsCard group="${groupOf(card)}"${wide} height=${height} -->
<div id="root"></div>
<script>${NS}.mount(document.getElementById("root"), ${JSON.stringify(card.id)}${card.part ? `, ${card.part}` : ''});</script>
`;
}

function cardReadme(s) {
  return `# ${s.title}

${s.title}: розділ \`${s.id}\` галереї \`/gallery/\`, намальований тим самим кодом, що й застосунок.

- Вимоги: ${s.codes.map((c) => `\`${c}\``).join(', ')} (\`docs/requirements/\`).
- Код: \`packages/ui/src\` і \`apps/web/src/pages/GalleryTokensPage.tsx\`.
- Тема канви \`light\` / \`dark\` — v2 (основна версія); \`v1-light\` / \`v1-dark\` — v1, доки її не вилучено.
`;
}

/** «Правила вживання» for what the tokens cannot say by themselves: DS-08@ds, DS-09@ds, CMP-11@ds, CMP-26@ds. */
function lookRules(tj, fit) {
  const styles = new Map(tj.type.groups.flatMap((g) => g.styles).map((s) => [s.name, s]));
  const px = (rem) => Math.round(parseFloat(rem) * 160) / 10;
  const uk = (n) => String(n).replace('.', ',');
  const size = (n) => `${uk(px(styles.get(n).fontSize))}/${uk(px(styles.get(n).lineHeight))}`;
  const weight = (n) => styles.get(n).fontWeight;
  const row = (what, n) => `| ${what} | \`${n}\` | ${size(n)} | ${weight(n)} |`;
  const shadow = (n) => `\`${n}\` (${tj.shadow.tokens.find((t) => t.name === n).value.light})`;
  const radius = (n) => `\`${n}\` (${tj.radius.tokens.find((t) => t.name === n).value.replace('px', ' px')})`;
  const percent = (x) => `${Math.round(x * 100)} %`;
  return `### Шрифт і стилі тексту

Увесь текст — Onest (лише словесний знак — Inter Tight). Розмір / інтерліньяж у px:

| Для чого | Стиль | Розмір | Вага |
|---|---|---|---|
${[
  row('Заголовок сторінки, один на сторінку', 'heading-1'),
  row('Заголовок секції і діалогу', 'heading-2'),
  row('Заголовок картки, малий заголовок над списком', 'heading-3'),
  row('Суцільний текст, пункти меню, рядки списків', 'body'),
  row('Основний текст застосунку, поля введення, клітинки таблиць', 'body-sm'),
  row('Підписи груп і надзаголовки, лише ВЕЛИКИМИ літерами', 'label'),
  row('Підписи, підказки під полем, уточнення', 'caption'),
  row('Заголовки колонок таблиць', 'table-head'),
  row('Вкладки сторінки (обрана — 600)', 'page-tab'),
  row('Значення плитки показника', 'kpi-value'),
  row('Головна сума сторінки, «€» — 0,55 кегля', 'amount-xl'),
  row('Підсумок блоку чи деталі; ключова сума картки, не більше однієї', 'amount-l'),
  row('Суми поруч з іншими підсумками в картці', 'amount-m'),
  row('Суми в рядках і клітинках (підсумковий рядок — 600)', 'amount-s'),
].join('\n')}

- \`label\` — не для заголовків колонок і не для підписів полів. Підпис над полем — \`caption\` вагою 500, звичайними літерами.
- Рядок уточнення під заголовком картки (лічильник, період, дата) — \`caption\`, \`ink-muted\`, окремим рядком.
- Великі суми — вагою ${weight('amount-xl')}; суми завжди з табличними цифрами.

### Довга сума у вузькій картці

Сума ніколи не переноситься, не обрізається і не розширює картку (компонент \`FitAmount\`). Спершу вона зменшується до
${percent(fit.FIT_FULL_MIN)} кегля, потім скорочується («412,4 тис. €»), далі зменшується до ${percent(fit.FIT_MIN)}. Екранний читач завжди отримує
повну суму, а скорочена показує її в підказці. У картці не ширшій за 16rem головна сума починає з кегля \`amount-l\`.

### Тіні (значення світлої теми)

- Картка на тлі сторінки: ${shadow('shadow-raised')}, рамка 1 px \`line\` лишається. Так само вибраний сегмент перемикача.
- Картка всередині картки чи діалогу: без тіні.
- Меню, поповер, список вибору, підказка: ${shadow('shadow-popover')}.
- Тост: ${shadow('shadow-toast')}.
- Діалог: ${shadow('shadow-dialog')} над затемненням \`scrim\`; радіус ${radius('radius-xl')}.
- Банер повідомлення: без тіні; радіус ${radius('radius-lg')}.
- Інших рівнів тіней немає; для декору тінь не вживається.

### Вкладки сторінки

- Підкреслення, не пігулки: ряд під заголовком сторінки над лінією 1 px \`line\`; під обраною — риска \`ink\` удвічі товща,
  рівно на ширину вкладки.
- Стиль \`page-tab\`: обрана — \`ink\`, 600; інші — \`ink-muted\`, ${weight('page-tab')}, без тла. Проміжок \`space-5\` + \`space-1\`,
  висота не менше \`touch-target\`. Кількість — у підписі («До розбору · 12»), нуль не показується.
- Сегментований перемикач (радіус \`radius-md\`) — інший компонент, не вкладки; швидкі фільтри списку — пігулки.

### Заголовок таблиці

\`table-head\`: ${uk(px(styles.get('table-head').fontSize))} px, вага ${weight('table-head')}, звичайними літерами (регістр речення), без розрядки; текст
\`table-head-ink\` на \`table-head-bg\`, відступи \`space-3\` × \`space-4\`, знизу лінія 1 px \`line\`.`;
}

export function brandBook(sections, sha, date, tj, fit) {
  const groups = {};
  for (const s of sections) (groups[groupOf(s)] ??= []).push(s);
  return `# ${TITLE}

Жива дизайн-система Willowsum: кожна картка — справжній розділ галереї \`/gallery/\`, зібраний з коду
\`main@${sha}\` (${date}). Основна версія — **v2**; v1 показано темами \`v1-light\` і \`v1-dark\`, доки її не вилучено.

## Не синхронізується вручну

Цю канву не редагують руками. Її перезбирає \`tools/ds-live/index.mjs\` з \`main\` одразу після злиття зміни вигляду (і раз на
тиждень для страховки), тож правка на канві зникне. Змінюйте код (\`packages/ui\`, \`apps/web/src/pages/GalleryTokensPage.tsx\`) або вимоги.
Це єдине джерело правди дизайн-системи: воно показує те, що вже побудовано, і оновлюється після кожного злиття, яке
змінює вигляд.

## Що перемагає

Рішення власника (новіше перемагає) → затверджена дошка → вимога → код; лише для вигляду й розкладки
(\`.claude/references/canvas-process.md\` §1, пункт 3а).

## Правила вживання

- Тло сторінки — \`surface-100\`, картки й поля — \`surface-200\`; текст — \`ink\`, другорядний — \`ink-muted\`.
- Головна дія — кнопка на \`brand\`; одна головна дія на екран.
- Суми: зростання — \`gain\`, витрата — \`loss\`; цифри завжди табличні (\`tnum\`).
- Відступи лише з \`space-*\`, радіуси з \`radius-*\`, тіні з \`shadow-*\`, шари з \`layer-*\`.

${lookRules(tj, fit)}

## Розділи

${Object.entries(groups).map(([g, list]) => `### ${g}\n\n${list.map((s) => `- ${s.title} (\`${s.codes.join(' ')}\`)`).join('\n')}`).join('\n\n')}
`;
}

function cover() {
  // DS-02: the product name comes from the brand source.
  const { name } = JSON.parse(readFileSync(path.join(ROOT, 'brand/brand.json'), 'utf8'));
  // Derivation: identity = navy surface (dark surface-100), brand blue, gain green and the warm accent of v2.
  // Pattern: a ledger grid of thin rows (the product reads statements and tables), one bar column per colour.
  // Name bottom-left in the display family; tagline from the product line.
  // Static, fixed 960 px layout; colours bound to token vars so the dark theme repaints it.
  return `<!-- @dsCard height=288 -->
<svg xmlns="http://www.w3.org/2000/svg" width="960" height="288" viewBox="0 0 960 288" role="img" aria-label="${name} — дизайн-система v2" style="display:block;font-family:var(--font-display, Onest, system-ui, sans-serif)">
  <rect width="960" height="288" fill="var(--surface-100)"/>
  <g stroke="var(--border, #d9dce1)" stroke-width="1">
    ${Array.from({ length: 9 }, (_, i) => `<line x1="0" x2="960" y1="${32 * i + 16}" y2="${32 * i + 16}" opacity="0.5"/>`).join('\n    ')}
  </g>
  <rect x="520" y="48" width="88" height="192" rx="16" fill="var(--brand)"/>
  <rect x="624" y="96" width="88" height="144" rx="16" fill="var(--gain)"/>
  <rect x="728" y="144" width="88" height="96" rx="16" fill="var(--loss)"/>
  <rect x="832" y="80" width="88" height="160" rx="16" fill="var(--ink)"/>
  <text x="48" y="208" font-size="64" font-weight="600" letter-spacing="-1.5" fill="var(--ink)">${name}</text>
  <text x="50" y="240" font-size="14" fill="var(--ink-muted)">Дизайн-система v2 · зібрано з коду щодня</text>
</svg>
`;
}

// ---------- heights ----------

async function measure(outDir, cards) {
  // apps/web depends on @playwright/test (pnpm does not hoist the bare `playwright` package);
  // a global `playwright` is the fallback for machines without the workspace install.
  let chromium = null;
  for (const [base, name] of [[path.join(WEB, 'package.json'), '@playwright/test'], [path.join(WEB, 'package.json'), 'playwright'], [import.meta.url, 'playwright']]) {
    try {
      chromium = createRequire(base)(name).chromium;
      if (chromium) break;
    } catch {
      // try the next one
    }
  }
  if (!chromium) return null;
  const browser = await chromium.launch();
  try {
    return await drawAll(browser, outDir, cards);
  } finally {
    await browser.close();
  }
}

/** What is cut off in the drawn card: the page itself, or a box that clips or scrolls its content sideways. */
export function cutOff() {
  const out = [];
  const page = document.documentElement;
  if (page.scrollWidth > page.clientWidth) out.push(`page ${page.scrollWidth}/${page.clientWidth}`);
  for (const el of document.querySelectorAll('.gallery-section *')) {
    const style = getComputedStyle(el);
    if (style.overflowX === 'visible' || style.textOverflow === 'ellipsis' || el.closest('.ws-visually-hidden')) continue;
    // The field box hides its probe (the width test of a short amount) past its edge on purpose.
    if (el.clientWidth <= 40 || el.scrollWidth <= el.clientWidth + 2 || el.querySelector('.ws-field-probe')) continue;
    if (el.getClientRects().length) out.push(`${el.tagName.toLowerCase()}.${el.getAttribute('class')} ${el.scrollWidth}/${el.clientWidth}`);
  }
  // A demo of one container width («768 px») is honest only on a card that holds it.
  for (const el of document.querySelectorAll('.gallery-section [data-ds-width]')) {
    const want = Number(el.getAttribute('data-ds-width'));
    const got = Math.round(el.getBoundingClientRect().width);
    if (el.getClientRects().length && got + 1 < want) out.push(`container ${got}/${want}`);
  }
  return out;
}

/** The blocks of the section that are drawn (by document order), to see that the parts of a section lose none. */
function shownBlocks() {
  return [...document.querySelectorAll('.gallery-section > * > *, .gallery-section [data-case], .gallery-section [data-family], .gallery-section tbody tr')]
    .map((el, i) => (el.getClientRects().length ? i : -1))
    .filter((i) => i >= 0);
}

async function drawAll(browser, outDir, cards) {
  const page = await browser.newPage({ viewport: { width: WIDTHS[0], height: 800 } });
  const css = readFileSync(path.join(outDir, 'tokens.css'), 'utf8') + readFileSync(path.join(outDir, 'components/bundle.css'), 'utf8');
  const js = readFileSync(path.join(outDir, 'components/bundle.js'), 'utf8');
  const sizes = {};
  const errors = [];
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  const draw = async (theme, id, part, width) => {
    pageErrors.length = 0;
    await page.setViewportSize({ width, height: 800 });
    await page.setContent(`<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div></body></html>`);
    await page.addScriptTag({ content: js });
    await page.evaluate(([i, n]) => window.Willowsum.mount(document.getElementById('root'), i, n), [id, part]);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(50);
    const h = await page.evaluate((i) => {
      const sec = document.getElementById(i)?.closest('section');
      if (!sec || sec.offsetHeight === 0) return 0;
      return Math.ceil(document.getElementById('root').getBoundingClientRect().height);
    }, id);
    if (!h || pageErrors.length) errors.push(`${theme} ${id}: ${h ? '' : 'empty '}${pageErrors.join('; ')}`);
    return h;
  };
  const shown = {};
  for (const c of cards) {
    try {
      let height = 0;
      const width = await fitWidth(c.name, async (w) => {
        height = await draw('light', c.id, c.part, w);
        return page.evaluate(cutOff);
      });
      if (c.hide) for (const i of await page.evaluate(shownBlocks)) (shown[c.id] ??= new Set()).add(i);
      sizes[c.name] = { width, height: cardHeight(c.name, height) };
      for (const theme of ['dark', 'v1-light', 'v1-dark']) await draw(theme, c.id, c.part, width);
    } catch (e) {
      errors.push(e.message);
    }
  }
  // Every block of a split section is in one of its cards: drawn whole (no part), it shows the same ones.
  for (const [id, union] of Object.entries(shown)) {
    await draw('light', id, -1, WIDTHS[0]);
    const lost = (await page.evaluate(shownBlocks)).filter((i) => !union.has(i));
    if (lost.length) errors.push(`the parts of ${id} leave out ${lost.length} blocks: fix PARTS`);
  }
  if (errors.length) throw new Error(`cards that do not draw:\n${errors.join('\n')}`);
  return sizes;
}

// ---------- main ----------

async function produce(outRoot) {
  const out = path.join(outRoot, 'project');
  // Only a folder this tool made before (it has the index) is replaced; a mistyped --out never loses files.
  if (existsSync(out) && readdirSync(out).length && !existsSync(path.join(out, 'design-system.json'))) {
    throw new Error(`${out} is not empty and was not made by ds-live: choose another --out`);
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(path.join(out, 'components/Cover'), { recursive: true });
  mkdirSync(path.join(out, 'api'), { recursive: true });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const date = new Date().toISOString().slice(0, 10);
  const sections = readSections();
  const t = await import(path.join(ROOT, 'packages/ui/src/tokens/index.ts'));
  const notes = JSON.parse(readFileSync(path.join(ROOT, 'design/design-system/tokens.notes.json'), 'utf8'));
  const tj = buildCanvasTokens(t, notes, sha, date);
  const { color, chart, category } = splitColorFamily(tj.color);
  const themes = tj.color.themes;
  const ordered = { name: tj.name, meta: tj.meta, color: { themes, tokens: color } };
  if (chart.length) ordered.chart = { themes, tokens: chart };
  if (category.length) ordered.asset = { themes, tokens: category };
  for (const [k, v] of Object.entries(tj)) if (!(k in ordered) && k !== 'color') ordered[k] = v;
  for (const [fam, v] of Object.entries(ordered)) if (v?.tokens?.length > 60) throw new Error(`family ${fam} has ${v.tokens.length} tokens`);
  writeFileSync(path.join(out, 'tokens.json'), JSON.stringify(ordered, null, 2) + '\n');
  writeFileSync(path.join(out, 'tokens.css'), tokensCss(ordered));
  writeFileSync(path.join(out, 'api/tokens.md'), tokensMd(ordered));
  const fit = await import(path.join(ROOT, 'packages/ui/src/amount/fit.ts'));
  writeFileSync(path.join(out, 'README.md'), brandBook(sections, sha.slice(0, 9), date, ordered, fit));
  writeFileSync(path.join(out, 'components/Cover/preview.html'), cover());
  const cards = cardsOf(sections);
  await buildBundle(cards, out);
  const sizes = (await measure(out, cards)) ?? {};
  for (const c of cards) {
    const dir = path.join(out, 'components', c.name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'preview.html'), preview(c, sizes[c.name]));
    writeFileSync(path.join(dir, 'README.md'), cardReadme(c));
  }
  check(out, cards);
  // The index goes last: the canvas reads the other files through it.
  const at = new Date().toISOString();
  const index = {
    v: 3, layout: 'files', createdOnFiles: { v: 1, at },
    title: 'Willowsum — дизайн-система v2', namespace: NS,
    libraries: [], sections: {}, groups: [], assetGroups: {}, blobs: {},
    docs: { readme: 'project/README.md', sections: [] },
    editing: 'code',
    lastChange: {
      by: process.env.DS_LIVE_BY || 'tools/ds-live',
      at,
      via: `${process.env.DS_LIVE_VIA || 'GitHub'} · minakovval/Willowsum@${sha.slice(0, 9)}`,
      note: `Зібрано з коду main@${sha.slice(0, 9)}: ${sections.length} розділів у ${cards.length} картках, теми light, dark, v1-light, v1-dark`,
    },
  };
  writeFileSync(path.join(out, 'design-system.json'), JSON.stringify(index, null, 2) + '\n');
  return { out, sha, cards, measured: Object.keys(sizes).length > 0 };
}

function check(out, cards) {
  const size = (f) => statSync(path.join(out, f)).size;
  const js = readFileSync(path.join(out, 'components/bundle.js'), 'utf8');
  const problems = [];
  if (size('components/bundle.js') > LIMITS.bundle) problems.push(`bundle.js ${size('components/bundle.js')} B > 6 MB`);
  if (size('components/bundle.css') > LIMITS.css) problems.push(`bundle.css ${size('components/bundle.css')} B > 2 MB`);
  if (/<\/script|<!--/i.test(js)) problems.push('bundle.js holds </script or <!--');
  for (const s of cards) {
    const f = `components/${s.name}/preview.html`;
    if (size(f) > LIMITS.preview) problems.push(`${f} > 256 KB`);
  }
  if (problems.length) throw new Error(problems.join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, dir] = process.argv.slice(2);
  if (mode === '--out' && dir) {
    const r = await produce(path.resolve(dir));
    console.log(`${r.out}: ${r.cards.length} cards from main@${r.sha.slice(0, 9)}${r.measured ? '' : ' (sizes not measured: no Playwright)'}`);
  } else if (mode === '--check') {
    const tmp = mkdtempSync(path.join(tmpdir(), 'ds-live-check-'));
    try {
      const r = await produce(tmp);
      if (!r.measured) throw new Error('Playwright is needed for --check (every card must draw in all four themes)');
      console.log(`live design system: ${r.cards.length} cards build, draw in 4 themes and fit their width and height`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  } else {
    console.error('usage: node tools/ds-live/index.mjs --out <dir> | --check');
    process.exit(2);
  }
}
