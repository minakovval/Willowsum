// PRC-02 (owner, 2026-12-12, docs/decisions/log/2026-12-12-owner-tracking-fixes.md): the state of work in the plan and
// release cards is generated, never typed. Pure functions: index.mjs reads git, the coverage report and the files and
// passes the texts in, so every rule below is tested on fixtures (test/plan-status.test.mjs).
//
// A generated block in a markdown file:
//   <!-- generated:status:start rows explicit -->   (kind: «rows» + mode, or «exit <release key>»)
//   …table…
//   <!-- generated:status:end -->
// Sources of the numbers: merged PRs are the `(#N)` at the end of a squash-commit subject on the checked ref; tests are
// `node tools/req-check/index.mjs --coverage`; the owner's confirmations are docs/plans/poc-exit-confirmed.json.
// The link «row → PR numbers» (docs/plans/status-sources.json) is data, the state («merged», «N of M») is computed.

export const REGEN = 'node tools/plan-status/index.mjs --write';
const START = /^<!-- generated:status:start ([^>]*?) -->$/;
const END = '<!-- generated:status:end -->';

const cells = (l) => l.split('|').slice(1, -1).map((x) => x.trim());
const clean = (t) => String(t ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').replace(/\*\*/g, '').trim();
const esc = (t) => String(t).replace(/\|/g, '\\|');
const prs = (list) => list.map((n) => `#${n}`).join(', ');

// ---------- merged PRs ----------
// Map of PR number → subject, from `git log --format=%s` lines. GitHub's squash merge ends the subject with « (#N)».
export function mergedPrs(subjects) {
  const map = new Map();
  for (const s of subjects) {
    const m = String(s).match(/\(#(\d+)\)\s*$/);
    if (m) map.set(Number(m[1]), s);
  }
  return map;
}

// ---------- coverage ----------
// From `req-check --coverage`: per release «items covered / total» and, per slice, the items no test names.
export function parseCoverage(text) {
  const perRelease = new Map();
  const uncovered = new Map(); // release name → ["ACC-06 FR4", …]
  for (const l of String(text).split('\n')) {
    const c = cells(l);
    if (c.length === 5 && /^\d+ \/ \d+/.test(c[2]) && /^\d+$/.test(c[1])) {
      const [fr, ac, ec] = [c[2], c[3], c[4]].map((x) => x.match(/^(\d+) \/ (\d+)/).slice(1).map(Number));
      perRelease.set(c[0], { covered: fr[0] + ac[0] + ec[0], total: fr[1] + ac[1] + ec[1] });
    }
    const s = c.length === 5 && /^\d+\/\d+$/.test(c[1]) ? c[0].match(/^(.+)@(.+)$/) : null;
    if (s && c[4] !== '—') {
      if (!uncovered.has(s[2])) uncovered.set(s[2], []);
      uncovered.get(s[2]).push(...c[4].split(',').map((x) => `${s[1]} ${x.trim()}`));
    }
  }
  return { perRelease, uncovered };
}

// ---------- rows ----------
// Plan rows of a markdown file: rows of the tables headed «| # | …», whose first cell is a row id (`G12а`, `C5`); the
// title is the second cell. Other tables (reuse maps, scenarios) repeat row ids and are not plan rows.
export function planRows(md, idPattern) {
  const re = new RegExp(`^(?:${idPattern})$`, 'u');
  const rows = [];
  let inPlan = false;
  for (const l of md.split('\n')) {
    if (!l.startsWith('|')) { inPlan = false; continue; }
    const c = cells(l);
    if (/^-+$/.test(c[0].replace(/[: ]/g, ''))) continue;
    if (c[0] === '#' || !c.length) { inPlan = c[0] === '#'; continue; }
    if (inPlan && c.length > 2 && re.test(c[0])) rows.push({ id: c[0], title: clean(c[1]) });
  }
  return rows;
}
const tagRe = (id) => new RegExp(`(?<![\\p{L}\\d])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\d])`, 'u');

// «tag» rows: the row id stands in the subject of a merged PR («… (G8 ч. 2) (#1621)»). Whether the row is complete is
// not in a subject, so the state is «є злиті PR» / «немає PR», never «виконано».
export function rowsByTag(md, merged, cfg) {
  return planRows(md, cfg.idPattern).map((r) => {
    const re = tagRe(r.id);
    return { ...r, prs: [...merged].filter(([, s]) => re.test(s)).map(([n]) => n).sort((a, b) => a - b), complete: null };
  });
}
// «explicit» rows: the registry names the delivering PRs of a row; the row is done when every one is on main.
export function rowsExplicit(list, merged) {
  return list.map((r) => {
    const on = r.prs.filter((n) => merged.has(n));
    return { id: r.id, title: r.what, prs: r.prs, on, complete: on.length === r.prs.length };
  });
}
const rowState = (r) => (r.complete === null ? (r.prs.length ? 'є злиті PR' : 'немає PR на main') : r.complete ? 'злито' : (r.on?.length ? `частково: ${r.on.length} із ${r.prs.length} PR` : 'не злито'));

export function renderRows(rows, mode) {
  const lines = ['| Рядок | Що | PR на `main` | Стан |', '| --- | --- | --- | --- |'];
  for (const r of rows) {
    const shown = r.complete === null ? r.prs : r.on;
    lines.push(`| ${esc(r.id)} | ${esc(r.title)} | ${shown.length ? prs(shown) : '—'} | ${rowState(r)} |`);
  }
  const have = rows.filter((r) => (r.complete === null ? r.prs.length : r.complete)).length;
  const what = mode === 'tag' ? 'мають злитий PR із номером рядка в назві' : 'злито повністю';
  return `Рядків: ${rows.length}; ${what}: **${have} із ${rows.length}**. Згенеровано з \`git log\` — не правити руками: \`${REGEN}\`.\n\n${lines.join('\n')}`;
}

// ---------- release exit conditions ----------
// cfg.conditions: { text, source } where source is
//   { type: 'coverage', release }            — every item of the release named by a test
//   { type: 'rows', rows: [ids] }            — explicit registry rows (cfg.rows) all merged
//   { type: 'owner', n }                     — the owner's confirmation in poc-exit-confirmed.json
//   { type: 'all', of: [source, …] }         — every part holds
function evalSource(src, ctx) {
  if (src.type === 'coverage') {
    const c = ctx.coverage.perRelease.get(src.release);
    if (!c) return { ok: false, text: `немає даних покриття для ${src.release}`, from: 'req-check --coverage' };
    const miss = ctx.coverage.uncovered.get(src.release) ?? [];
    const ok = c.covered === c.total;
    return { ok, text: ok ? `покрито тестами ${c.covered} із ${c.total} пунктів ${src.release}` : `покрито тестами ${c.covered} із ${c.total} пунктів ${src.release}; без тесту: ${miss.slice(0, 12).join(', ')}${miss.length > 12 ? ` та ще ${miss.length - 12}` : ''}`, from: '`req-check --coverage`' };
  }
  if (src.type === 'rows') {
    const rows = rowsExplicit(ctx.rows.filter((r) => src.rows.includes(r.id)), ctx.merged);
    const done = rows.filter((r) => r.complete);
    const ok = rows.length === src.rows.length && done.length === rows.length;
    return { ok, text: `злито ${done.length} із ${src.rows.length} рядків реєстру (${rows.map((r) => `рядок ${r.id} — ${r.on.length ? prs(r.on) : 'PR немає'}`).join('; ')})`, from: '`git log`' };
  }
  if (src.type === 'owner') {
    const o = ctx.owner.find((x) => x.n === src.n);
    const d = o ? o.at.slice(8, 10) + '.' + o.at.slice(5, 7) : null;
    return { ok: !!o, text: o ? `підтвердив власник ${d} (#${o.issue})` : 'власник ще не підтвердив', from: '`poc-exit-confirmed.json`' };
  }
  if (src.type === 'all') {
    const parts = src.of.map((s) => evalSource(s, ctx));
    return { ok: parts.every((p) => p.ok), text: parts.map((p) => p.text).join('; '), from: [...new Set(parts.map((p) => p.from))].join(', ') };
  }
  throw new Error(`unknown source type ${src.type}`);
}
export function renderExit(key, cfg, ctx) {
  const lines = ['| Умова | Стан | Джерело |', '| --- | --- | --- |'];
  let ok = 0;
  for (const c of cfg.conditions) {
    const r = evalSource(c.source, ctx);
    if (r.ok) ok++;
    lines.push(`| ${esc(c.text)} | ${r.ok ? 'виконано' : 'не виконано'}: ${esc(r.text)} | ${r.from} |`);
  }
  const tag = `release-${key}`;
  return `Умов виконано: **${ok} із ${cfg.conditions.length}**. Тег \`${tag}\`: ${ctx.tags.has(tag) ? 'є' : 'немає'}. Згенеровано з \`git log\`, покриття тестами і підтверджень власника — не правити руками: \`${REGEN}\`.\n\n${lines.join('\n')}`;
}

// ---------- blocks ----------
export function renderBlock(spec, file, ctx) {
  const [kind, arg] = spec.trim().split(/\s+/);
  const reg = ctx.sources.files?.[file] ?? {};
  if (kind === 'rows' && arg === 'tag') return renderRows(rowsByTag(ctx.text, ctx.merged, reg.tag), 'tag');
  if (kind === 'rows' && arg === 'explicit') return renderRows(rowsExplicit(reg.rows, ctx.merged), 'explicit');
  if (kind === 'exit') return renderExit(arg, ctx.sources.releases[arg], { ...ctx, rows: ctx.sources.files[ctx.sources.releases[arg].rowsFile]?.rows ?? [] });
  throw new Error(`${file}: unknown generated block «${spec}»`);
}

// Rewrites every block of `md`; returns the new text. Unbalanced markers throw.
export function applyBlocks(md, file, ctx) {
  const out = [];
  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(START);
    if (lines[i] === END) throw new Error(`${file}:${i + 1}: end marker without start`);
    out.push(lines[i]);
    if (!m) continue;
    const j = lines.indexOf(END, i + 1);
    if (j < 0) throw new Error(`${file}:${i + 1}: generated block is not closed`);
    out.push('', renderBlock(m[1], file, { ...ctx, text: md }), '', END);
    i = j;
  }
  return out.join('\n');
}
export const hasBlocks = (md) => md.split('\n').some((l) => START.test(l));

// ---------- PR-time check ----------
// Lines inside each generated block (in order), blank lines left out.
export function blockBodies(md) {
  const bodies = [];
  let cur = null;
  for (const l of md.split('\n')) {
    if (START.test(l)) cur = [];
    else if (l === END) { if (cur) bodies.push(cur); cur = null; }
    else if (cur && l.trim()) cur.push(l);
  }
  return bodies;
}
// The lines a PR itself wrote into generated blocks: lines of `headMd` blocks that no block of `baseMd` (the PR's merge
// base) has, and that the table generated for the PR head (`generatedMd`) does not have either. A table the PR did not
// touch, or a row another PR delivered after the base, never shows up here; a hand-typed row or status does.
export function handEditedLines(headMd, baseMd, generatedMd) {
  const had = new Set((baseMd ? blockBodies(baseMd) : []).flat());
  const gen = blockBodies(generatedMd);
  const bad = [];
  blockBodies(headMd).forEach((body, i) => {
    const ok = new Set(gen[i] ?? []);
    for (const l of body) if (!had.has(l) && !ok.has(l)) bad.push(l);
  });
  return bad;
}
