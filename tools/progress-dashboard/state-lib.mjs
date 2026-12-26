// PRC-02 (owner, 2026-12-06, docs/decisions/log/2026-12-06-owner-dashboard-redesign.md): pure parts of the
// state.json generator for the owner dashboard. No I/O here: state.mjs reads the repository, git and GitHub and
// passes the texts in, so every rule below is tested on fixtures (test/state-lib.test.mjs).

import { columnOf, directionNames, sessionDirectionNames } from '../pr-rules/lib/directions.mjs';
import { readSp } from '../pr-rules/lib/sp-line.mjs';
import { readWorkKind } from '../pr-rules/lib/work-kind.mjs';
export const DAY = 864e5;
export const cells = (l) => l.split('|').slice(1, -1).map((x) => x.trim());
export const clean = (t) => String(t ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').replace(/\*\*/g, '').replace(/\\~/g, '~').replace(/\\\*/g, '*').trim();
const section = (md, heading) => (md.split(`\n## ${heading}`)[1] ?? '').split('\n## ')[0];

// ---------- releases.md ----------
export function parseReleases(md) {
  return md.split('\n').filter((l) => /^\| \d+ \| [a-z0-9-]+ \|/.test(l)).map(cells).map((c) => ({
    n: Number(c[0]), key: c[1], name: clean(c[2]), scope: clean(c[3]), items: clean(c[4]), sp: clean(c[5]), waves: clean(c[6]),
  }));
}

// Release-wide conditions: «Що додається до DoD» (inherited by every later release), «Умови закриття релізів»,
// «Зовнішні умови» (bullets that start «Реліз… <key>…:»).
export function releaseConditions(md, keys) {
  const pairs = (h) => section(md, h).split('\n').map(cells).filter((c) => c.length === 2 && keys.includes(c[0]));
  const ext = section(md, 'Зовнішні умови').split(/\n- /).slice(1).map((x) => x.replace(/\s+/g, ' ').trim());
  return (key) => {
    const idx = keys.indexOf(key);
    return {
      dod: pairs('Що додається до DoD').filter((c) => keys.indexOf(c[0]) <= idx).map((c) => ({ from: c[0], what: clean(c[1]) })),
      close: pairs('Умови закриття релізів').filter((c) => c[0] === key).map((c) => clean(c[1])),
      ext: ext.filter((b) => new RegExp(`^Реліз\\S*\\s[^:]*?\\b${key.replace(/-/g, '\\-')}\\b`).test(b)).map(clean),
    };
  };
}

// ---------- owner-questions-later.md ----------
// Columns: Q | Тип | Реліз | Вимоги | Питання | Варіанти (рекомендація) | Потрібна до | Статус. Open = «відкрите…».
// Options are «а) …; б) …» either in «Варіанти» (the recommended one marked «(рек.…)») or inside the question text,
// followed by «Рекомендація[ рев'ю]: **x**» and «Плюс: / Мінус: / Пом'якшення:» sentences about it. «Чому: …» after the
// recommendation is its rationale (`why`); «Ризики:» are kept apart from «Мінуси:».
const LABELS = /\s*(Плюси?|Мінуси?|Ризики|Пом'якшення|Як пом'якшити):\s*/u;
function splitLabels(s) {
  const parts = s.split(LABELS);
  const out = { text: parts[0], pros: [], cons: [], risks: [], mitigation: null };
  for (let i = 1; i < parts.length; i += 2) {
    const v = parts[i + 1].replace(/[.;\s]+$/, '').trim();
    if (!v) continue;
    if (/^Плюс/u.test(parts[i])) out.pros.push(v);
    else if (/^Мінус/u.test(parts[i])) out.cons.push(v);
    else if (/^Ризики/u.test(parts[i])) out.risks.push(v);
    else out.mitigation = v;
  }
  return out;
}
export function parseOptions(text) {
  const t = clean(text);
  const marks = [];
  const letters = 'абвгґдеєжзиі';
  let from = 0;
  for (const k of letters) {
    const re = new RegExp(`(^|[\\s:;.?(])${k}\\)\\s`, 'gu');
    re.lastIndex = from;
    const m = re.exec(t);
    if (!m) break;
    marks.push({ k, at: m.index + m[1].length, body: m.index + m[0].length });
    from = m.index + m[0].length;
  }
  if (marks.length < 2) return { pre: t, options: [], rec: null, recBy: null, tail: '', why: null };
  let rec = null, recBy = null, tail = '';
  const recM = /Рекомендаці[яї]( рев'ю| ведучого)?:\s*\*{0,2}([а-яґєії])\*{0,2}\)?[.,]?/u.exec(text.replace(/`/g, ''));
  const last = marks.at(-1);
  let lastEnd = t.length;
  const recIn = t.slice(last.body).search(/Рекомендаці[яї]( рев'ю| ведучого)?:/u);
  if (recIn >= 0) { lastEnd = last.body + recIn; tail = t.slice(lastEnd).replace(/^Рекомендаці[яї]( рев'ю| ведучого)?:\s*[а-яґєії]\b\)?[.,—-]?\s*/u, ''); }
  if (recM) { rec = recM[2]; recBy = recM[1] ? recM[1].trim() : null; }
  const options = marks.map((m, i) => {
    let s = t.slice(m.body, i + 1 < marks.length ? marks[i + 1].at : lastEnd).trim();
    if (/\((раджу|рек\.?[^)]*)\)/u.test(s) && !rec) rec = m.k;
    s = s.replace(/\s*\((раджу|рек\.?[^)]*)\)/u, '');
    const o = splitLabels(s);
    return { k: m.k, text: o.text.replace(/[;.\s]+$/, ''), pros: o.pros, cons: o.cons, risks: o.risks, mitigation: o.mitigation };
  });
  tail = tail.replace(/\(Раніше:[^)]*\)\s*$/u, '').trim();
  let why = null;
  const w = /(?:^|\s)Чому:\s*/u.exec(tail);
  if (w) { why = tail.slice(w.index + w[0].length).trim() || null; tail = tail.slice(0, w.index).trim(); }
  if (tail && rec) {
    const o = splitLabels(' ' + tail), r = options.find((x) => x.k === rec);
    if (r) { r.pros.push(...o.pros); r.cons.push(...o.cons); r.risks.push(...o.risks); r.mitigation ??= o.mitigation; }
  }
  return { pre: t.slice(0, marks[0].at).trim(), options, rec, recBy, tail, why };
}
export function parseRegister(md) {
  const out = [];
  for (const l of md.split('\n')) {
    const c = cells(l);
    if (c.length < 8 || !/^Q-\d+$/.test(c[0]) || !/^відкрите/u.test(c[7])) continue;
    const text = c[4].replace(/\s*\(Раніше:[^)]*\)\s*$/u, '');
    const inCol = !/^у тексті/u.test(c[5]) && /(^|\s)а\)\s/u.test(c[5]);
    const p = parseOptions(inCol ? c[5] : text);
    const pre = clean(inCol ? text : p.pre).replace(/:\s*$/, '');
    const q = pre.indexOf('?');
    const title = q > 0 ? pre.slice(0, q + 1) : pre;
    const context = q > 0 ? pre.slice(q + 1).trim() : '';
    out.push({
      id: c[0], type: c[1], release: c[2], refs: clean(c[3]), needBy: clean(c[6]).replace(/\s*\(раніше[\s\S]*$/u, ''),
      title, context: context || (p.options.length ? '' : ''), options: p.options, rec: p.rec, recBy: p.recBy, recWhy: p.why,
      recNote: p.options.length ? null : clean(inCol ? c[5] : ''), blocking: c[1] !== 'У',
    });
  }
  return out;
}

// ---------- wave plans ----------
// Rows: 9-column tables whose first cell is a number or «B0»-like id. «### X. heading» names the part.
// Rows waiting for the owner: «Питання власнику … рядки 2, 4, 5, 9–13 чекають [B0]», a «питання власнику» note in the
// row, or an open blocking question id in the row.
export const phaseOf = (t) => (/картка релізу|зачистка вимог|--move/iu.test(t) ? 'prep' : /сценаріїв приймання|приймання/iu.test(t) ? 'accept' : 'dev');
export function releaseMatcher(releases) {
  const words = new Map();
  for (const r of releases) for (const w of r.name.toLowerCase().split(/[\s.,:«»()]+/u).filter((x) => x.length >= 6)) words.set(w, words.has(w) ? null : r.key);
  const explicit = (t) => {
    const hits = releases.filter((r) => new RegExp(`(^|[^\\w-])${r.key}([^\\w-]|$)`, 'i').test(t) || t.includes(r.name));
    return hits.length === 1 ? hits[0].key : null;
  };
  const byWord = (t) => {
    const ks = new Set(t.toLowerCase().split(/[\s.,:«»()`]+/u).map((w) => words.get(w)).filter(Boolean));
    return ks.size === 1 ? [...ks][0] : null;
  };
  return { explicit, byWord };
}
// «п. 2 і 3», «п. 2, 4», «п. 2–4» → [2, 3] …
const pointsIn = (t) => [...(t ?? '').matchAll(/\d+(?:\s*[–-]\s*\d+)?/gu)].flatMap(([x]) => {
  const [a, b] = x.split(/\s*[–-]\s*/u).map(Number); return Array.from({ length: (b || a) - a + 1 }, (_, i) => a + i); });
// Has the owner answered every point the rows wait for? head: «Питання власнику — п. 2 і 3 (відповіді 2026-12-05 …, у п. 2 і 3) … рядки N чекають»;
// tail: the rest of the line («B0, тобто п. 2 і 3»). A dated answer that names no points answers them all.
function answeredAll(head, tail) {
  const ans = head.match(/\(([^()]*відповід[іь] \d{4}-\d\d-\d\d[^()]*)\)/u)?.[1];
  if (!ans) return false;
  const answered = new Set(pointsIn(ans.match(/п\.\s*([\d\s,іта–-]+)/u)?.[1]));
  if (!answered.size) return true;
  const waitFor = pointsIn(tail.match(/^[^;]*?п\.\s*([\d\s,іта–-]+)/u)?.[1] ?? head.match(/Питання власнику\s*—\s*п\.\s*([\d\s,іта–-]+)/u)?.[1]);
  return waitFor.every((x) => answered.has(x));
}
export function parseWave(text, file, match) {
  const head = text.split('\n## ')[0];
  const fromHead = new Set(releaseKeysIn(head, match));
  const waveRel = fromHead.size === 1 ? [...fromHead][0] : null;
  // «# Хвиля 8: план PR (реліз main-flows …)»: the title's release holds for every row, unless its part heading names another.
  const titleRel = match.explicit(text.match(/^# [^\n]*\(реліз ([^\n]*)\)/mu)?.[1] ?? '');
  const waits = new Set();
  for (const m of text.matchAll(/Питання власнику[^\n]*?рядки ([\d,\s–-]+?) чекають( B0)?/gu)) {
    // «(відповіді 2026-12-05 …)»: the owner has answered; the rows wait for the agents' B0, not for the owner (2026-12-12).
    // Only the answered points: rows that wait for a point with no dated answer still wait for the owner.
    if (answeredAll(m[0], text.slice(m.index + m[0].length).split('\n')[0])) continue;
    for (const part of m[1].split(',')) { const [a, b] = part.trim().split(/[–-]/).map(Number); for (let i = a; i <= (b || a); i++) waits.add(String(i)); }
    if (m[2]) waits.add('B0');
  }
  const rows = [];
  let part = '';
  let cols = LEGACY_COLS;
  for (const l of text.split('\n')) {
    const h = l.match(/^### [A-Z]\. (.+)/);
    if (h) { part = h[1]; continue; }
    const c = cells(l);
    if (c[0] === '#') { cols = waveColumns(c); continue; }
    if (!cols || c.length !== cols.width || !/^(\d+|[A-Z]\d)$/.test(c[0])) continue;
    const note = cols.note.map((i) => c[i]).join(' · ');
    const rel = (titleRel && (match.explicit(part) ?? titleRel)) ?? match.explicit(c[1]) ?? match.explicit(part) ?? match.byWord(part) ?? waveRel ?? match.byWord(c[1]) ?? 'poc';
    rows.push({ file, row: c[0], title: clean(c[1]), part, note, sp: waveSp(c[cols.sp]), rel, phase: phaseOf(c[1]),
      done: cols.status != null && /^злито(\s|$)/iu.test(c[cols.status]), waitsOwner: waits.has(c[0]) || /питання власнику/iu.test(note) });
  }
  return rows;
}
// The wave 3–6 layout `| # | PR | Що входить | Пункти | Клас | P10/P50/P90 | SP | Моделі | Ч |` (also a table with no header).
const LEGACY_COLS = { width: 9, sp: 6, status: null, note: [2] };
// Later waves name their columns: a row table has «SP…» and either «Статус» or the legacy layout.
// Tables without them (PRs carried over, the end-of-wave report) are not plan rows.
function waveColumns(head) {
  const at = (re) => { const i = head.findIndex((x) => re.test(x)); return i < 0 ? null : i; };
  const sp = at(/^SP\b/u);
  const status = at(/^Статус$/u);
  if (sp == null || sp < 2) return null;
  if (status == null) return head.length === 9 && sp === 6 ? LEGACY_COLS : null;
  const note = [at(/^Що входить$/u), status, at(/^Залежить від$/u)].filter((i) => i != null);
  return { width: head.length, sp, status, note };
}
// A wave SP cell: «5», «5 (карт.)», «3 · 5 · 8» (P10 · P50 · P90 → P50), «2–3» (→ midpoint); anything else is 0.
export function waveSp(cell) {
  const t = String(cell ?? '').replace(/\([^)]*\)/g, '').trim();
  const n = (x) => Number(x.trim().replace(',', '.'));
  const three = t.split('·');
  if (three.length === 3 && three.every((x) => /^\s*\d+([.,]\d+)?\s*$/.test(x))) return n(three[1]);
  const range = t.match(/^(\d+(?:[.,]\d+)?)\s*[–-]\s*(\d+(?:[.,]\d+)?)$/);
  if (range) return (n(range[1]) + n(range[2])) / 2;
  return /^\d+(?:[.,]\d+)?$/.test(t) ? n(t) : 0;
}
function releaseKeysIn(t, match) {
  return t.split(/\n/).map((l) => match.explicit(l)).filter(Boolean);
}
export const qIdsIn = (t) => t.match(/Q-\d{3}/g) ?? [];

// SP cell of releases.md: a bare number, «≈ A–B (…)» read as the midpoint of the range, or «≈ N (P10 … · P90 …)»
// read as N (the P50); anything else → null. Only the leading number counts: the note in brackets never adds to it.
export function parseSp(s) {
  const t = String(s ?? '').replace(/[\u00a0\u202f]/g, ' ').trim();
  if (/^\d+$/.test(t)) return Number(t);
  const m = t.match(/^[≈~]?\s*(\d+(?:[.,]\d+)?)(?:\s*[–-]\s*(\d+(?:[.,]\d+)?))?(?=\s*(?:\(|$))/u);
  if (!m) return null;
  const [a, b] = [m[1], m[2] ?? m[1]].map((x) => Number(x.replace(',', '.')));
  return (a + b) / 2;
}
// Items cell of releases.md («~390», «≈ 350 (орієнтир: 175 нових AC …)», «1 вимога (DS-24)»): the first number only,
// with a space as a thousands separator («1 200»); no number → null. Gluing every digit of the cell together made
// «≈ 350 (… 175 …)» read as 350 175 items (owner, 2026-12-11: «250 695 SP перед ним у черзі»).
export function parseCount(s) {
  const m = String(s ?? '').replace(/[\u00a0\u202f]/g, ' ').match(/\d{1,3}(?: \d{3})+(?!\d)|\d+/u);
  return m ? Number(m[0].replace(/ /g, '')) || null : null;
}
// Rows of the release card's «Рядки наперед» table (# / Рядок / PR / SP): dev rows for a release that has no wave
// rows. «не робимо» and «не оцінено» rows do not count. A row is closed by a merged PR whose title starts with
// «<req>: » and the row id, optionally after «UI-base» (e.g. «DS-24: R1», «DS-24: UI-base R2», «DS-24: R6 (2)»).
export function parseCardRows(card, key, req, mergedTitles) {
  const rows = [];
  let inTable = false;
  for (const l of section(card, 'Рядки наперед').split('\n')) {
    if (!l.trim().startsWith('|')) { if (inTable) break; continue; } // only the first table: the P10/P50/P90 table below repeats row ids
    inTable = true;
    const c = cells(l);
    if (c.length < 4 || !/^[A-Z]+\d*[а-яіїє]?$/iu.test(c[0]) || /^#$/.test(c[0])) continue;
    if (/не робимо|не оцінено/iu.test(l)) continue;
    const sp = parseSp(c[3].replace(/\*\*/g, '')) ?? 0;
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^${esc(req)}:\\s*(?:UI-base\\s+)?${esc(c[0])}(?![\\p{L}\\d]|-\\d)`, 'iu'); // «R8-5» is not «R8»
    const need = Math.max(1, Number(c[2].match(/^\d+/)?.[0] ?? 1)); // a row of N PRs closes when N titles match
    rows.push({ file: `release-${key}.md`, row: c[0], title: clean(c[1]), part: '', note: '', sp, rel: key, phase: 'dev', waitsOwner: false,
      wave: 'Рядки наперед', closed: mergedTitles.filter((t) => re.test(t)).length >= need });
  }
  return rows;
}

// Release status: a `release-<key>` tag → done; the earliest untagged release → closing when its dev rows are all
// closed or a later release already has closed dev rows; a release with closed dev rows → active; a card or
// preparation rows → preparing; else planned.
export function releaseStatus(releases, tags, rowsOf, hasCard) {
  const dev = (key) => rowsOf(key).filter((w) => w.phase === 'dev');
  const started = (key) => dev(key).some((w) => w.closed);
  const first = releases.findIndex((r) => !tags.has(`release-${r.key}`));
  return releases.map((r, i) => {
    const d = dev(r.key);
    if (tags.has(`release-${r.key}`)) return 'done';
    if (i === first && ((d.length && d.every((w) => w.closed)) || releases.slice(i + 1).some((x) => started(x.key)))) return 'closing';
    if (started(r.key)) return 'active';
    if (hasCard(r.key) || rowsOf(r.key).length) return 'preparing';
    return 'planned';
  });
}

// ---------- issue #180: the session ledger ----------
export function tokNum(s) {
  const m = String(s).replace(/[\u00a0\u202f≈]/g, ' ').match(/([\d ]+(?:,\d+)?)\s*(млрд|млн)?/);
  if (!m || !m[1].trim()) return null;
  const v = parseFloat(m[1].replace(/ /g, '').replace(',', '.'));
  return m[2] === 'млрд' ? v * 1000 : v;
}
export function parseSessions(body) {
  const sessions = [];
  for (const l of ((body.split('## Сесії')[1] ?? '').split('## PR')[0]).split('\n')) {
    const c = cells(l);
    if (c.length < 8 || c[0] === 'Сесія' || c[0].startsWith('---')) continue;
    const dates = c[1].match(/\d{4}-\d\d-\d\d/g) ?? [];
    if (!dates.length) continue;
    const hm = c[1].match(/\d\d:\d\d/g) ?? [];
    const start = new Date(`${dates[0]}T${hm[0] ?? '00:00'}:00Z`);
    const end = new Date(`${dates.at(-1)}T${hm.at(-1) ?? '23:59'}:00Z`);
    if (end < start) end.setTime(end.getTime() + DAY);
    const crA = c[3] === '—' ? null : tokNum(c[3]), crL = c[4] === '—' ? null : tokNum(c[4]);
    const note = clean(c[10] ?? '');
    const leadShare = crA != null && crL != null && crA + crL > 0 ? crL / (crA + crL) : /лише ведучий/iu.test(note) ? 1 : null;
    sessions.push({ name: clean(c[0]), start, end, tok: tokNum(c[2]), usd: tokNum(c[6]), leadShare, note });
  }
  return sessions;
}
// Every session spread evenly over its hours, by UTC day.
export function spreadDays(sessions, until) {
  const days = new Map();
  if (!sessions.length) return days;
  const first = new Date(Math.min(...sessions.map((s) => +s.start)));
  for (let d = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate()); d <= +until; d += DAY) {
    days.set(new Date(d).toISOString().slice(0, 10), { usd: 0, tok: 0, gap: false, gaps: 0, lead: 0, unk: 0, own: 0, fixed: Object.fromEntries(CATS.map((c) => [c, 0])), notes: new Set() });
  }
  for (const s of sessions) {
    const span = Math.max(1, s.end - s.start);
    for (let t = +s.start; ;) {
      const x = new Date(t), dayEnd = Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate() + 1);
      const part = (Math.min(dayEnd, +s.end) - t) / span || 1;
      const d = days.get(x.toISOString().slice(0, 10));
      if (d) {
        if (s.usd == null) { d.gap = true; d.gaps++; } else {
          d.usd += s.usd * part;
          if (s.other) d.own += s.usd * part;
          // a session split by step (owner, 2026-12-11): its shares go to their categories as they are; the rest of it
          // (a journal day's PR sessions) is the agents' work, split by the work kind of the day's merged PRs
          if (s.fixed) for (const [c, f] of Object.entries(s.fixed)) d.fixed[c] += s.usd * part * f;
          else if (s.leadShare == null) d.unk += s.usd * part; else d.lead += s.usd * part * s.leadShare;
        }
        if (s.tok != null) d.tok += s.tok * part;
        if (s.note && part > 0.15) d.notes.add(`${s.name}: ${s.note}`);
      }
      if (dayEnd >= +s.end) break;
      t = dayEnd;
    }
  }
  return days;
}

// ---------- actual SP of merged PRs, from the squash commits on main ----------
// docs/process/sp.md: SP = the Fibonacci step nearest to (changed lines / 100)^0.72; generated files are left out.
const SCALE = [1, 2, 3, 5, 8, 13, 21, 34];
export const spOfLines = (l) => { if (!l) return 0; const v = (l / 100) ** 0.72; return SCALE.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a)); };
// `git log --first-parent --numstat --format=@%s`: «@subject (#123)» then «added\tdeleted\tpath» rows.
export function linesByPr(log, fileKind) {
  const out = new Map();
  let pr = null;
  for (const l of log.split('\n')) {
    if (l.startsWith('@')) { const m = l.match(/\(#(\d+)\)\s*$/); pr = m ? Number(m[1]) : null; if (pr && !out.has(pr)) out.set(pr, 0); continue; }
    const m = l.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
    if (!m || !pr || m[1] === '-') continue;
    let path = m[3];
    const ren = path.match(/^(.*)\{(.*) => (.*)\}(.*)$/);
    if (ren) path = ren[1] + ren[3] + ren[4]; else if (path.includes(' => ')) path = path.split(' => ')[1];
    if (fileKind(path) === 'generated') continue;
    out.set(pr, out.get(pr) + Number(m[1]) + Number(m[2]));
  }
  return out;
}
const FIX = /\bfix(es|ed)?\b|hotfix|flaky|виправ|дефект|стабіліз|зламан/iu;
export function categoryOf(pr, bugLike) {
  const b = pr.body ?? '';
  const refs = [...b.matchAll(/(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?|закриває|виправляє)\s+#(\d+)/giu)].map((m) => Number(m[1]));
  // Owner decision 2026-12-07: the «Вид роботи:» line (required in every PR body) decides; the guess from the
  // title, the closed bugs and the labels is only for older PRs without it.
  const said = readWorkKind(b).value;
  if (said) return said === 'дефект' ? 'fix' : said === 'накладні' ? 'proc' : said === 'зміна обсягу' ? 'req' : 'dev';
  if (refs.some((n) => bugLike.has(n)) || FIX.test(pr.title)) return 'fix';
  if (/^(PRC|CICD)-/.test(pr.title)) return 'proc';
  return 'dev';
}
/** PRs whose body has a valid «Вид роботи:» line, of all (dashboard «Наскільки можна вірити цифрам»). */
export const kindExplicit = (prs) => ({ n: prs.filter((p) => readWorkKind(p.body).value).length, of: prs.length });
// «Рядок плану:» of a PR body. The row is a wave row number («wave-8.md №13») or a release card's row id
// («release-main-flows.md G10», «№G13», «G12б»), the file maybe as a path in backticks; «(частина k з n)» after it
// marks a part of the row (2026-12-13: card ids and parts were not read, so done rows stayed open and part 1 closed a row).
const PLAN_ROW = /Рядок плану:\s*`?(?:[\w./-]*\/)?([\w.-]+\.md)`?[\s,]*№?\s*(\d+|[A-Z]\d+[а-яa-z]?)(?![\wа-я])(?:[^\n]{0,40}?(?<![а-яіїє])частина\s+(\d+)(?:\s+з\s+(\d+))?)?/u;
export function planRefOf(body) {
  const m = String(body ?? '').match(PLAN_ROW);
  if (!m) return null;
  return { key: `${m[1]} ${m[2]}`, part: m[3] ? Number(m[3]) : null, of: m[4] ? Number(m[4]) : null };
}
export const planRowOf = (body) => planRefOf(body)?.key ?? null;
// A wave row whose PR cell starts with a card row id («G4: …») is also named «release-<rel>.md G4».
export function rowAliases(waveRows) {
  const a = new Map();
  for (const w of waveRows) {
    const id = w.title.match(/^([A-Z]\d+[а-яa-z]?):/u)?.[1];
    if (id && w.rel) a.set(`release-${w.rel}.md ${id}`, `${w.file} ${w.row}`);
  }
  return a;
}
// Rows closed by merged PRs: a reference with no part, or the last part («частина n з n»), closes its row; other parts
// make it partial. `refs` are planRefOf results, `alias` maps card ids to wave rows.
export function rowClosure(refs, alias) {
  const closed = new Set(), partial = new Map();
  for (const r of refs) {
    if (!r) continue;
    const key = alias.get(r.key) ?? r.key;
    if (r.part == null || (r.of != null && r.part >= r.of)) closed.add(key);
    else partial.set(key, [...(partial.get(key) ?? []), r]);
  }
  for (const k of closed) partial.delete(k);
  return { closed, partial };
}

// ---------- pace: SP of merged PRs by merge date (owner 2026-12-11) ----------
// Every PR merged in the last 7 days counts once, on its merge date. Its SP: the body's SP line (the estimate made
// before the work); else the SP of its plan row; else the actual SP of its diff (`spFact`, the same sp.md scale), so
// older PRs merged without an estimate are counted too. `from` says how many PRs each source gave.
export function paceByMerge(merged, planSpOf, now) {
  const from = { line: 0, plan: 0, diff: 0, none: 0 };
  const byCat = {};
  let sp = 0;
  const recent = merged.filter((p) => now - new Date(p.merged_at) <= 7 * DAY && now - new Date(p.merged_at) >= 0);
  for (const p of recent) {
    const line = readSp(p.body).value?.sp;
    const plan = line ? null : planSpOf(planRowOf(p.body));
    const [v, k] = line ? [line, 'line'] : plan ? [plan, 'plan'] : p.spFact ? [p.spFact, 'diff'] : [0, 'none'];
    sp += v;
    from[k]++;
    if (p.cat) byCat[p.cat] = (byCat[p.cat] ?? 0) + v;
  }
  return { sp, perDay: sp / 7, prs: recent.length, from, byCat };
}

// ---------- where the money went, by day ----------
// Owner, 2026-12-15 («не лише ведучого, а всіх сесій»): every session is split into the same categories — the lead's
// day and the owner's sessions by step (`split` of the journal record, tools/token-report «Розподіл сесії за кроками»),
// the agents' PR sessions by the «Вид роботи» of their PR («зміна обсягу» is «Вимоги»). «Ведучий» is the lead's
// coordination only. `own` (the owner's and other sessions outside the lead) is a part of the total, not a category.
export const CATS = ['dev', 'req', 'proc', 'fix', 'lead'];
const PR_CATS = ['dev', 'req', 'proc', 'fix'];
/** A `split` key (a direction of docs/process/directions.json by its group; the old step and owner categories, tools/token-report/records.mjs SPLIT_KEYS) → a dashboard category. */
export const SPLIT_CAT = Object.freeze({ Розробка: 'dev', робота: 'dev', Дефекти: 'fix', дефект: 'fix', Вимоги: 'req', 'зміна обсягу': 'req', Процеси: 'proc', накладні: 'proc', Ведучий: 'lead', ...Object.fromEntries([...directionNames(), ...sessionDirectionNames()].map((n) => [n, columnOf(n)])) });
/** { category: fraction } of a journal record: its `split`, else its `category`, else `fallback`; unknown keys are left out. */
export function splitShares(r, fallback) {
  const s = r?.split && typeof r.split === 'object' && !Array.isArray(r.split) ? Object.entries(r.split).filter(([k, v]) => Object.hasOwn(SPLIT_CAT, k) && Number.isFinite(v) && v > 0) : [];
  const tot = s.reduce((a, [, v]) => a + v, 0);
  if (!tot) return { [Object.hasOwn(SPLIT_CAT, r?.category ?? '') ? SPLIT_CAT[r.category] : fallback]: 1 };
  const out = {};
  for (const [k, v] of s) out[SPLIT_CAT[k]] = (out[SPLIT_CAT[k]] ?? 0) + v / tot;
  return out;
}
// `threads` (owner, 2026-12-26): { until, usd } — `until` is the last day with a `lead-day` record, `usd` the thread-lead
// dollars by day. After `until` no lead share is estimated from the average: a ledger row without the lead column counts
// as leading only up to what the day's thread-lead records measured; a day with no recorded lead at all is `noLead`
// («немає даних», not $0), and its money is split by the work kind.
export function splitDays(days, merged, prCost, avgLead, threads = null) {
  const split = [];
  const zero = () => Object.fromEntries(PR_CATS.map((c) => [c, 0]));
  for (const [k, v] of days) {
    const prs = merged.filter((p) => p.merged_at.slice(0, 10) === k);
    const fx = v.fixed ?? {}, fixedSum = CATS.reduce((a, c) => a + (fx[c] ?? 0), 0);
    const since = Boolean(threads?.until) && k > threads.until, measured = since ? threads.usd.get(k) : undefined;
    const lead = v.lead + (since ? Math.min(measured ?? 0, v.unk) : v.unk * avgLead), agents = v.usd - lead - fixedSum;
    const w = zero(), n = zero(), spF = zero();
    const known = prs.filter((p) => prCost.has(p.number));
    const avg = known.length ? known.reduce((a, p) => a + prCost.get(p.number), 0) / known.length : 1;
    for (const p of prs) { n[p.cat]++; w[p.cat] += prCost.get(p.number) ?? avg; spF[p.cat] += p.spFact; }
    let W = PR_CATS.reduce((a, c) => a + w[c], 0);
    if (!W) { // a long session spread over days without merges: the mix of PRs merged within 3 days around
      for (const p of merged) if (Math.abs(Date.parse(p.merged_at.slice(0, 10)) - Date.parse(k)) <= 3 * DAY) w[p.cat] += 1;
      W = PR_CATS.reduce((a, c) => a + w[c], 0);
    }
    const part = (c) => (W ? (agents * w[c]) / W : c === 'dev' ? agents : 0);
    const row = { day: k, gap: v.gap, gaps: v.gaps, total: Math.round(v.usd) };
    for (const c of PR_CATS) row[c] = Math.round(part(c) + (fx[c] ?? 0));
    row.lead = Math.round(lead + (fx.lead ?? 0));
    if (since && measured === undefined && !(lead + (fx.lead ?? 0))) row.noLead = true;
    split.push({ ...row, own: Math.round(v.own ?? 0),
      leadEst: !since && v.unk > v.usd / 2, prs: n, sp: PR_CATS.reduce((a, c) => a + spF[c], 0), spF, notes: [...v.notes],
      // no merged PR of the day has a cost record: development, processes and defects are split by PR count, not by cost
      mixByCount: agents > 0.5 && !known.length });
  }
  return split;
}
// Two prices of one SP over the days the `research` records cover (owner, 2026-12-26). `inSessions` research is already
// in the recorded sums: «with» is those sums, «without» takes it out; the other research is added to «with» only. null
// without research records; a price is null when it cannot be computed (no priced day with SP, or research above the sums).
export function researchPrices(records, split) {
  const rs = records.filter((r) => r.kind === 'research');
  if (!rs.length) return null;
  const from = rs.map((r) => r.from).sort()[0], to = rs.map((r) => r.to).sort().at(-1);
  const inside = split.filter((d) => d.day >= from && d.day <= to), ok = inside.filter((d) => d.priced);
  const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
  const usd = sum(rs, (r) => r.usd), recorded = sum(ok, (d) => d.total), sp = sum(ok, (d) => d.sp);
  const held = sum(rs.filter((r) => r.inSessions), (r) => r.usd), known = sp > 0 && recorded > 0;
  return { from, to, usd, afterUsd: sum(rs.filter((r) => r.estimated === 'after'), (r) => r.usd), sp, recorded,
    days: Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1, pricedDays: ok.length, noLeadDays: ok.filter((d) => d.noLead).length,
    without: known && recorded > held ? (recorded - held) / sp : null, with: known ? (recorded + usd - held) / sp : null };
}
const fmt1 = (v) => v.toFixed(1).replace('.', ',');
const med = (xs) => { const a = [...xs].sort((x, y) => x - y); return a.length ? (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2 : 0; };
const NAMES = { dev: 'розробка', req: 'вимоги', lead: 'ведучий', proc: 'процеси', fix: 'дефекти і стабілізація' };
// Sharp changes: a day above 1.6× or below 0.45× the median of the 7 days with data before it, by at least $150.
export function explainSpikes(split) {
  const share = (d, c) => (d.total ? d[c] / d.total : 0);
  const prN = (x) => PR_CATS.reduce((a, c) => a + (x.prs[c] ?? 0), 0);
  for (let i = 0; i < split.length; i++) {
    const d = split[i], prev = split.slice(0, i).filter((x) => !x.gap && x.total > 0).slice(-7);
    if (d.unrec) { d.why = 'Витрати цього дня ще не записано в #180: ведучий ще не запускав підрахунок.'; continue; }
    if (d.gap) { d.why = `Сума не записана: сесій цього дня без вартості в #180 — ${d.gaps}.`; continue; }
    if (prev.length < 3 || i === split.length - 1) continue;
    const base = med(prev.map((x) => x.total));
    // a day with no session at all: not «100% less work» with a share shift of an empty day (2026-12-12)
    // missing data is not idle agents (owner, 2026-12-26): merged PRs that day, or no lead record at all
    if (!d.total && base >= 150 && (prN(d) || d.noLead)) {
      d.why = `Даних про витрати цього дня немає (звичні ≈ $${Math.round(base)}, медіана 7 попередніх днів); це не означає, що агенти не працювали.${prN(d) ? ` Злиті того дня PR (${prN(d)}).` : ''}`;
      d.whyNotes = [];
      continue;
    }
    if (!d.total && base >= 150) {
      d.why = `$0 проти звичних ≈ $${Math.round(base)} (медіана 7 попередніх днів): сесій цього дня в #180 немає — агенти не працювали (наприклад, вичерпано тижневий ліміт).`;
      d.whyNotes = [];
      continue;
    }
    const up = d.total > 1.6 * base && d.total - base >= 150, down = d.total < 0.45 * base && base - d.total >= 150;
    if (!up && !down) continue;
    const prevPr = prev.filter((x) => prN(x) > 0), basePr = med(prevPr.map(prN));
    const why = [`$${d.total} проти звичних ≈ $${Math.round(base)} (медіана 7 попередніх днів) — ${up ? `у ${fmt1(d.total / base)} раза більше` : `на ${Math.round((1 - d.total / base) * 100)}% менше`}.`];
    if (!prevPr.length) why.push(`Злито ${prN(d)} PR; у попередні дні PR не зливали — довга сесія, рознесена рівно по днях.`);
    else {
      const per = prN(d) ? d.total / prN(d) : null, basePer = med(prevPr.map((x) => x.total / prN(x)));
      why.push(`Злито ${prN(d)} PR проти звичних ≈ ${Math.round(basePr)}${per ? `; ціна одного PR — $${Math.round(per)} проти ≈ $${Math.round(basePer)}` : ''}.`);
      if (per && up) why.push(per > 1.4 * basePer ? 'Отже, дорожчала сама робота, а не лише її обсяг.' : prN(d) > 1.4 * basePr ? 'Отже, головне — більший обсяг: PR не подорожчали.' : '');
    }
    const moves = CATS.map((c) => [c, share(d, c) - prev.reduce((a, x) => a + share(x, c), 0) / prev.length]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    if (Math.abs(moves[0][1]) >= 0.1) why.push(`Найбільше змінилась частка «${NAMES[moves[0][0]]}»: ${Math.round(share(d, moves[0][0]) * 100)}% (${moves[0][1] > 0 ? '+' : '−'}${Math.round(Math.abs(moves[0][1]) * 100)} п. п.).`);
    d.why = why.filter(Boolean).join(' ');
    d.whyNotes = [...new Set(d.notes)].map((x) => (x.length > 170 ? `${x.slice(0, 168)}…` : x));
  }
  return split;
}

// ---------- the weekly limit (owner, 2026-12-06: forecasts start from the weekly limit, not from the pace) ----------
// Holiday promotions and off-schedule resets (owner, 2026-12-22, docs/decisions/log/2026-12-22-owner-holiday-usage.md;
// data: limit-periods.json). Real dollars never change; «dollars to the limit» are the real ones × the factor of the hour
// they were spent in. A percentage Claude shows already counts the promotion, so it is never multiplied again.
export function limitPeriods(raw) {
  const fail = (m) => { throw new Error(`limit-periods.json: ${m}`); };
  const time = (v, what) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?Z$/u.test(v) && Number.isFinite(Date.parse(v)) ? Date.parse(v) : fail(`${what}: UTC time, YYYY-MM-DDTHH:MM:SSZ`));
  const text = (v, what) => (typeof v === 'string' && v.trim() ? v : fail(`${what}: text needed`));
  const flag = (v, what) => (v === undefined || typeof v === 'boolean' ? v === true : fail(`${what}: true or false`));
  if (!raw || !Array.isArray(raw.promotions) || !Array.isArray(raw.resets)) fail('«promotions» and «resets» arrays needed');
  let prevTo = -Infinity;
  const promotions = raw.promotions.map((p, i) => {
    const w = `promotions[${i}]`, from = time(p?.from, `${w}.from`), to = time(p?.to, `${w}.to`);
    if (to <= from) fail(`${w}: «to» is not after «from»`);
    if (from < prevTo) fail(`${w}: promotions overlap or are out of order`);
    prevTo = to;
    if (!(typeof p.factor === 'number' && p.factor > 0 && p.factor <= 1)) fail(`${w}.factor: a number in (0, 1]`);
    return { from, to, factor: p.factor, name: text(p.name, `${w}.name`), source: text(p.source, `${w}.source`) };
  });
  const resets = raw.resets.map((r, i) => ({ at: time(r?.at, `resets[${i}].at`), note: text(r.note, `resets[${i}].note`), manual: flag(r.manual, `resets[${i}].manual`), approx: flag(r.approx, `resets[${i}].approx`) })).sort((a, b) => a.at - b.at);
  return { promotions, resets };
}
export const NO_PERIODS = Object.freeze({ promotions: [], resets: [] });
// The latest promotion that is over (ISO times), for the page to explain a date its end moved; null when none is.
export function endedPromo(promos, now) {
  const p = promos.filter((x) => x.to <= now).at(-1);
  return p ? { from: new Date(p.from).toISOString(), to: new Date(p.to).toISOString() } : null;
}
// The part of the time a…b (ms) that counts toward the limit: its length, each promotion hour × its factor.
export function limitMs(a, b, promos = []) {
  let ms = b - a;
  for (const p of promos) ms -= Math.max(0, Math.min(b, p.to) - Math.max(a, p.from)) * (1 - p.factor);
  return ms;
}
// The current limit window starts at the later of the scheduled reset and an off-schedule one since it.
export function windowStart(scheduled, now, resets = []) {
  const extra = resets.filter((r) => r.at > scheduled && r.at <= now).at(-1)?.at ?? null;
  return { start: extra ?? scheduled, extra };
}
// Dollars of the ledger spent between a and b (ms), every session spread evenly over its hours. With `promos`, the
// dollars that count toward the limit; without, the real ones.
export function usdBetween(sessions, a, b, promos = []) {
  let s = 0;
  for (const x of sessions) {
    if (!x.usd) continue;
    const span = Math.max(1, x.end - x.start), lo = Math.max(a, +x.start), hi = Math.min(b, +x.end);
    if (hi > lo) s += (x.usd * limitMs(lo, hi, promos)) / span;
  }
  return s;
}
// What one weekly limit holds, in dollars at API prices: the spend from the week's reset to a snapshot ÷ its share.
// Snapshots taken under 10 % into the week are too noisy and are skipped; the median of the rest is used. A snapshot
// whose window starts at an off-schedule reset is skipped too: the time of that reset is not known exactly.
export function limitCapacity(sessions, snaps, periods = NO_PERIODS) {
  const caps = capacityReadings(sessions, snaps, periods).values.sort((x, y) => x - y);
  return caps.length ? caps[Math.floor(caps.length / 2)] : null;
}
// The capacity each usable reading gives, and how many readings were left out because their window starts at an
// off-schedule reset: the page counts only the readings really used.
export function capacityReadings(sessions, snaps, { promotions = [], resets = [] } = NO_PERIODS) {
  let skipped = 0;
  const values = snaps.filter((s) => s.weeklyUsedPct >= 10).map((s) => {
    // `resetAt` may be a reset before the reading (the dashboard copies the file's last one): the week is the one the reading falls in.
    let reset = Date.parse(s.resetAt);
    while (reset - 7 * DAY >= Date.parse(s.at)) reset -= 7 * DAY;
    while (reset < Date.parse(s.at)) reset += 7 * DAY;
    if (windowStart(reset - 7 * DAY, Date.parse(s.at), resets).extra !== null) { skipped += 1; return 0; }
    return usdBetween(sessions, reset - 7 * DAY, Date.parse(s.at), promotions) / (s.weeklyUsedPct / 100);
  }).filter((x) => x > 0);
  return { values, skipped };
}
// Price of one estimated SP from the actual SP of every merged PR (owner, 2026-12-12: SP for all PRs, not the few with an estimate):
// the median weekly price of one actual SP over finished weeks (the first, start-up week left out) × how much larger actual SP come out than estimates.
// lo/hi: the cheapest and dearest of those weeks.
// Work agents can take without the owner, per release in the order of releases.md: [{ key, name, sp }].
export function runwayByRelease(rows, rels) {
  const by = new Map();
  for (const r of rows) by.set(r.rel, (by.get(r.rel) ?? 0) + r.sp);
  const known = new Set(rels.map((x) => x.key));
  // A row of a release missing from releases.md still counts in `freeSp`, so it is listed too: the parts add up to the total.
  return [...rels.filter((x) => by.get(x.key)).map((x) => ({ key: x.key, name: x.name, sp: by.get(x.key) })),
    ...[...by].filter(([k, sp]) => sp && !known.has(k)).map(([k, sp]) => ({ key: String(k ?? ''), name: k ? String(k) : 'без релізу', sp }))];
}
// Runway (README §5.5): open rows of every wave whose release is not done. A row of a release missing from releases.md
// has no status, so it counts as open. waveRows: [{ file, row, title, sp, rel, closed, needsOwner }]; statuses follow rels.
export function runwayOf(waveRows, rels, statuses) {
  const statusOf = (key) => { const i = rels.findIndex((x) => x.key === key); return i < 0 ? null : statuses[i]; };
  const open = waveRows.filter((r) => !r.closed && statusOf(r.rel) !== 'done');
  const free = open.filter((r) => !r.needsOwner), owner = open.filter((r) => r.needsOwner);
  const sp = (xs) => xs.reduce((a, r) => a + r.sp, 0);
  return { freeSp: sp(free), ownerSp: sp(owner), waves: [...new Set(open.map((r) => r.file.replace(/\.md$/, '')))],
    rels: runwayByRelease(free, rels), ownerRows: owner.map((r) => ({ file: r.file, row: r.row, title: r.title, sp: r.sp })) };
}
// Dollars to the limit used this week (README §5.8): the #180 record plus the pace since it ends, but not below the latest
// limit reading of this window priced at the median capacity (`cap × pct`) plus the pace since the reading, because the
// session record lags behind what Claude shows. The floor is median capacity × the last reading, so it can differ from
// that week's own capacity. `rate` is real dollars per ms; `usedRec` and the result are dollars to the limit.
export function usedEstimate({ cap, pct, readAt, lastReset, usedRec, rate, now, recTo, promos = [] }) {
  const read = Date.parse(readAt), since = (t) => rate * limitMs(t, Math.max(t, now), promos);
  const readUsd = cap && read > lastReset ? (cap * pct) / 100 + since(read) : 0;
  return Math.max(readUsd, usedRec + since(Math.max(recTo, lastReset)));
}
// The pace of spend for the limit forecast, real USD per day (owner, 2026-12-12: «як рахується цей предікшн?»). The average
// of the last 7 calendar days counted days without sessions (the idle days after the previous week's limit ran out) and
// today, not yet in the ledger, as $0: $95 a day against ≈23 % of the limit a day this week. So the pace is this week's
// own: the latest limit reading of this window priced at the capacity ÷ the days since its start (it includes sessions the
// ledger does not hold); without a reading at least half a day into the window, the ledger since the start ÷ its days;
// earlier in the window, the previous week's real spend ÷ 7. Dollars to the limit are divided by days to the limit (a
// promotion day is `factor` of a day), which gives real dollars; `days` is the real time.
export function limitPace({ cap, pct, readAt, lastReset, usedRec, recTo, prevWeekUsd, promos = [] }) {
  const MIN = DAY / 2, read = Date.parse(readAt), per = (usd, to) => usd / (limitMs(lastReset, to, promos) / DAY);
  if (cap && read - lastReset >= MIN) return { perDay: per((cap * pct) / 100, read), from: 'reading', days: (read - lastReset) / DAY, pct };
  if (usedRec > 0 && recTo - lastReset >= MIN) return { perDay: per(usedRec, recTo), from: 'record', days: (recTo - lastReset) / DAY };
  return { perDay: (prevWeekUsd ?? 0) / 7, from: 'prevWeek', days: 7 };
}
// When `left` dollars to the limit are spent at `rate` real dollars per ms from `now`: while a promotion runs they last
// 1/factor times longer. null at a pace of 0.
export function exhaustTime({ now, left, rate, promos = [] }) {
  if (!(rate > 0)) return null;
  let t = now, rest = left;
  for (const p of promos) {
    if (p.to <= t) continue;
    if (p.from > t) {
      const plain = rate * (p.from - t);
      if (rest <= plain) break;
      rest -= plain; t = p.from;
    }
    const slow = rate * p.factor * (p.to - t);
    if (rest <= slow) return t + rest / (rate * p.factor);
    rest -= slow; t = p.to;
  }
  return t + rest / rate;
}
// The limit box's words on the promotion for the window from `start` to `end` (ms): null when it does not touch it.
export function promoBox({ sessions, promos, start, end, now, recTo }) {
  const p = promos.find((x) => x.from < end && x.to > start);
  if (!p) return null;
  return { active: p.from <= now && now < p.to, name: p.name, from: new Date(p.from).toISOString(), to: new Date(p.to).toISOString(), factor: p.factor, source: p.source,
    usdReal: usdBetween(sessions, start, recTo), usdLimit: usdBetween(sessions, start, recTo, promos) };
}

// SP a release still needs in the forecast (2026-12-12: the releases.md figure of a release in progress counted its
// done work again). The current release — what is left of its rows. A release whose SP is in releases.md (prepared)
// and that has wave rows — what is left of those. A release still sized from its item count has rows for a part of
// it only — the larger of its open rows and the estimate less the SP already merged. Without rows — the estimate.
export function forecastSp(r, current) {
  const e = r.est;
  if (r.key === current.key) return { sp: current.spTotal - current.spDone, unknown: false, from: 'rows' };
  if (e.planLeft == null) return { sp: e.sp, unknown: e.sp == null, from: 'est' };
  if (e.spFromItems && e.sp != null) { const rest = Math.max(0, e.sp - (e.plan - e.planLeft));
    return rest > e.planLeft ? { sp: rest, unknown: false, from: 'est' } : { sp: e.planLeft, unknown: false, from: 'rows' }; }
  return { sp: e.planLeft, unknown: false, from: 'rows' };
}

export function estSpPrice(weeks, factVsEst) {
  const ps = weeks.filter((w) => !w.current && w.perSp).slice(1).map((w) => w.perSp).sort((x, y) => x - y);
  if (!ps.length) return null;
  const k = factVsEst > 0 ? factVsEst : 1, fact = ps[Math.floor(ps.length / 2)];
  return { mid: fact * k, lo: ps[0] * k, hi: ps.at(-1) * k, fact, weeks: ps.length, factVsEst: k };
}
// Releases in order → the limit week each one ends in, for a low, a middle and a high price of one estimated SP.
// `left` is this week's limit still unspent ($ to the limit); `nextReset` the next scheduled reset (ms). A week a
// promotion touches holds more real dollars: capacity ÷ the share of its time that counts; so does the rest of this week.
export function limitForecast(items, { cap, left, price, lo, hi, nextReset, now = nextReset - 7 * DAY, promos = [] }) {
  if (!cap || !price) return items.map((r) => ({ ...r, eta: null }));
  const share = (a, b) => (b > a ? limitMs(a, b, promos) / (b - a) : 1);
  // how many weeks after the first one `usd` real dollars reach: whole weeks from `from`, then the fraction of the last
  const walk = (usd, from) => {
    let rest = usd, k = 0;
    for (; promos.some((p) => p.to > from + k * 7 * DAY); k++) {
      const holds = cap / share(from + k * 7 * DAY, from + (k + 1) * 7 * DAY);
      if (rest <= holds) return { whole: k, part: rest / holds };
      rest -= holds;
    }
    return { whole: k, part: rest / cap };
  };
  const leftReal = left / share(now, nextReset);
  const weekOf = (usd) => {
    if (usd <= leftReal) return 0;
    const w = walk(usd - leftReal, nextReset);
    return Math.ceil(w.whole + w.part);
  };
  let acc = 0;
  return items.map((r) => {
    acc += r.sp ?? 0;
    const at = (p) => nextReset + weekOf(acc * p) * 7 * DAY;
    const w = walk(acc * price, nextReset - 7 * DAY);
    return { ...r, cumSp: acc, eta: { early: at(lo), mid: at(price), late: at(hi), weeks: w.whole + w.part } };
  });
}

// ---------- what an answer unblocks ----------
// Open plan rows citing the question, else the start of its release (estimated SP).
export function questionImpact(q, openRows, releases) {
  const rows = openRows.filter((r) => qIdsIn(r.note).includes(q.id) || qIdsIn(r.title).includes(q.id));
  if (rows.length) return { kind: 'rows', sp: rows.reduce((a, r) => a + r.sp, 0), rows: rows.map((r) => `${r.file.replace('.md', '')} · ${r.row}`) };
  const rel = releases.find((r) => r.key === q.release);
  if (!q.blocking || !rel || rel.status === 'done') return { kind: 'none', sp: 0 };
  const left = rel.est?.sp ?? null;
  return { kind: { Р: 'start', Т: 'accept', В: 'tag', П: 'plan' }[q.type] ?? 'start', sp: left ?? 0, release: rel.key };
}

// ---------- what each release cost ----------
// Every priced day's spending goes to the releases of the plan rows merged that day, by their actual SP; a day
// without such PRs goes the way of the last day that had them (the PoC before the first).
export function releaseSpend(split, merged, relOfPr) {
  const out = {};
  let last = { poc: 1 };
  for (const d of split) {
    const ps = merged.filter((p) => p.merged_at.slice(0, 10) === d.day && relOfPr(p));
    if (ps.length) { last = {}; for (const p of ps) last[relOfPr(p)] = (last[relOfPr(p)] ?? 0) + Math.max(1, p.spFact); }
    const tot = Object.values(last).reduce((a, x) => a + x, 0);
    for (const [k, v] of Object.entries(last)) out[k] = (out[k] ?? 0) + (d.total * v) / tot;
  }
  return out;
}

// Owner questions in a wave plan's «Що потрібно від власника»: numbered items «N. **Title** (…; тип X). Context.
// Варіанти: а) …; б) … Рекомендація: а) …». Returns [{ n, title, type, context, options: [{ k, text }], rec, recNote }].
export function waveQuestions(md) {
  const sec = md.split(/^## /mu).find((s) => s.startsWith('Що потрібно від власника'));
  if (!sec) return [];
  const items = sec.split(/^(?=\d+\. \*\*)/mu).slice(1).map((s) => s.split(/^\*\*Рішення|^## /mu)[0]);
  return items.map((s) => {
    const t = s.replace(/\s*\n\s*/gu, ' ').trim();
    const m = t.match(/^(\d+)\. \*\*(.+?)\*\*\s*(?:\(([^)]*)\))?\.?\s*(.*)$/u);
    if (!m) return null;
    const [, n, title, meta = '', rest] = m;
    const [pre, varPart = ''] = rest.split(/Варіанти:\s*/u);
    const [optsTxt, recTxt = ''] = varPart.split(/\s*Рекомендація:\s*/u);
    const options = [...optsTxt.matchAll(/(?:^|\s)([а-я])\)\s*(.+?)(?=;\s*[а-я]\)\s|\.?\s*$)/gu)].map((o) => ({ k: o[1], text: L_clean(o[2]) }));
    const rec = recTxt.match(/^([а-я])\)/u)?.[1] ?? null;
    return { n, title: L_clean(title), type: meta.match(/тип ([ПРТВУ])/u)?.[1] ?? null, context: L_clean(pre), options, rec,
      recNote: L_clean(recTxt.replace(/^[а-я]\)\s*(?:—\s*)?/u, '')).replace(/^[\s.;,]*$/u, '') };
  }).filter(Boolean);
}
const L_clean = (s) => s.replace(/\*\*|`/gu, '').replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1').trim();

// Acceptance scenarios of a release card: the table under «## Сценарії приймання» with # | Сценарій | Джерело | Кроки | Так, коли.
export function acceptanceScenarios(md) {
  const sec = md.split(/^## /mu).find((s) => s.startsWith('Сценарії приймання'));
  if (!sec) return [];
  return sec.split('\n').filter((l) => /^\|\s*\d+\s*\|/u.test(l)).map((l) => l.split('|').slice(1, -1).map((c) => L_clean(c)))
    .map(([n, name, src, steps, yes]) => ({ n, name, src, steps, yes }));
}

// Owner answers recorded in docs/decisions/log: numbered items «N. **title**» whose text says «**Схвалено …**» or
// «відповідь …». files: [{ file, md }]. Returns [{ file, date, n, title, refs: ['#1184'], answer }].
export function ownerLogAnswers(files) {
  return files.flatMap(({ file, md }) => {
    const date = file.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
    return md.split(/^(?=\d+\. \*\*)/mu).slice(1).map((s) => {
      const title = s.match(/^\d+\. \*\*(.+?)\*\*/u)?.[1] ?? '';
      const answer = s.match(/\*\*(Схвалено[^*]*)\*\*/u)?.[1] ?? null;
      return answer && { file, date, n: s.match(/^\d+/)[0], title: L_clean(title), refs: [...title.matchAll(/#\d+/gu)].map((m) => m[0]), answer: answer.trim() };
    }).filter(Boolean);
  });
}
const IDS = (s) => new Set([...s.toUpperCase().matchAll(/\b[A-Z]{2,4}-\d+\b/gu)].map((m) => m[0]));
const WORDS = (s) => new Set(s.toLowerCase().match(/[\p{L}]{4,}/gu)?.filter((w) => !['який', 'якщо', 'коли', 'релізу', 'реліз', 'питання', 'залежить'].includes(w)) ?? []);
// The logged answer to a plan's question: the same PR (refs ∩ prs) and a shared requirement ID or word of the title.
export function findLoggedAnswer(answers, { prs, title }) {
  const ids = IDS(title), words = WORDS(title);
  return answers.find((a) => a.refs.some((r) => prs.includes(r)) && ([...IDS(a.title)].some((x) => ids.has(x)) || [...WORDS(a.title)].some((w) => words.has(w)))) ?? null;
}

// Lead / author decisions the owner has not approved, from one decisions-log file: bullets «- Рішення ведучого
// (DATE; власник не схвалював…): text». Returns [{ who, date, w, text }]; w is the weight, null when the agent gave none.
export function unapprovedDecisions(md) {
  const out = [];
  for (const b of md.split(/^(?=- )/mu)) {
    const m = b.match(/^- \*{0,2}Рішення (ведучого|виконавця|автора|агента) \((\d{4}-\d{2}-\d{2}); власник не схвалював([^)]*)\)\*{0,2}:?\*{0,2}\s*([\s\S]*)/u);
    // the weight the agent gives the decision: «власник не схвалював; вага: гроші|дані|обсяг|дрібне»
    if (m) out.push({ who: m[1], date: m[2], w: m[3].match(/вага:\s*(гроші|дані|обсяг|дрібне)/u)?.[1] ?? null, text: L_clean(m[4].split(/\n(?=#|\n)/u)[0].replace(/\s*\n\s*/gu, ' ')) });
  }
  return out;
}

// The forecast history carried over from the published state.json (--prev) is data from gh-pages: keep only points
// of the expected shape — an ISO date and, per known release key, an ISO date — and drop anything else.
const ISO_DAY = /^\d{4}-\d\d-\d\d$/u;
// A point may carry `why`, what its dates were computed from: per release key the SP left in it (`sp`) and in the releases
// before it in the queue (`before`), and the speed in SP a week of the limit (`spw`). The page explains a shift with it.
const NUM = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e7;
function cleanWhy(w, keys) {
  if (!w || typeof w !== 'object') return null;
  const per = (o) => (o && typeof o === 'object' ? Object.fromEntries(keys.filter((k) => NUM(o[k])).map((k) => [k, o[k]])) : {});
  return { sp: per(w.sp), before: per(w.before), spw: NUM(w.spw) ? w.spw : null };
}
export function cleanFcHistory(h, keys) {
  if (!Array.isArray(h)) return [];
  const day = (v) => typeof v === 'string' && ISO_DAY.test(v);
  return h.filter((x) => x && typeof x === 'object' && day(x.date) && x.rel && typeof x.rel === 'object')
    .map((x) => { const why = cleanWhy(x.why, keys);
      return { date: x.date, rel: Object.fromEntries(keys.filter((k) => day(x.rel[k])).map((k) => [k, x.rel[k]])), ...(why ? { why } : {}) }; })
    .sort((a, b) => a.date.localeCompare(b.date));
}
// Today's forecast point replaces an earlier one of the same day; at most `cap` points, oldest dropped (#1293).
export function mergeFcHistory(prev, keys, today, rel, cap = 120, why = null) {
  const w = cleanWhy(why, keys);
  return [...cleanFcHistory(prev, keys).filter((h) => h.date !== today), { date: today, rel, ...(w ? { why: w } : {}) }].sort((a, b) => a.date.localeCompare(b.date)).slice(-cap);
}
// What the forecast of one release was computed from, for `why` of a history point.
export function fcWhy(forecast, spPerWeek) {
  const ok = (forecast ?? []).filter((r) => r && typeof r.key === 'string' && !r.unknown && NUM(r.sp) && NUM(r.cumSp));
  return { sp: Object.fromEntries(ok.map((r) => [r.key, r.sp])), before: Object.fromEntries(ok.map((r) => [r.key, r.cumSp - r.sp])), spw: NUM(spPerWeek) ? spPerWeek : null };
}

// ---------- behaviour of the owner's sections, moved here from state.mjs to be tested (#1293) ----------
// The owner's answers or limit readings: the issues with the label, and the owner's own recent issues (`creator` = the
// repository owner, already filtered by the API) whose body carries the page's marker, once each, oldest first (#1298).
export function ownerIssues(labelled, ownRecent, marker) {
  const by = new Map();
  for (const i of [...labelled, ...ownRecent.filter((x) => (x.body ?? '').includes(marker))]) if (!i.pull_request) by.set(i.number, i);
  return [...by.values()].sort((a, b) => a.number - b.number);
}

// Stuck PRs: waiting for the owner (label owner-decision and no recorded decision), waiting for the lead (owner-decision
// with «Рішення власника (YYYY-MM-DD)» in the body: the label stays after the owner decides, and such a PR waits for the
// lead), a red check, or no movement for STUCK_IDLE_H hours.
export const OWNER_DECIDED = /^[ \t]*(?:[-*][ \t]*)?Рішення власника \(\d{4}-\d\d-\d\d\)/mu;
export const STUCK_IDLE_H = 48;
const RED = ['failure', 'timed_out', 'cancelled', 'action_required'];
// D2 (Д-11): `{ state: 'red' | 'pending' | 'green', red: <number of red checks>, since: <date of the earliest red run> | null }`.
export function mainState(runs) {
  const last = latestRuns(Array.isArray(runs) ? runs : []);
  const red = last.filter((r) => RED.includes(r.conclusion));
  const since = red.map((r) => r.completed_at ?? r.started_at ?? '').filter(Boolean).sort()[0] ?? null;
  return { state: red.length ? 'red' : last.some((r) => r.status !== 'completed') ? 'pending' : 'green', red: red.length, since };
}
// Only the newest run of each check name counts: a cancelled duplicate or a failure that was re-run green on the same
// head is not red (#1183: traceability cancelled, then green twice). Newest = highest id (GitHub numbers runs in order),
// then the later completed_at.
export function latestRuns(runs) {
  const at = (r) => r.completed_at ?? r.started_at ?? '';
  const newer = (a, b) => (a.id ?? 0) - (b.id ?? 0) || at(a).localeCompare(at(b));
  const by = new Map();
  for (const r of runs) if (!by.has(r.name) || newer(r, by.get(r.name)) > 0) by.set(r.name, r);
  return [...by.values()];
}
export function stuckPrs(open, runsOf, now) {
  return open.map((p) => {
    const runs = latestRuns(runsOf(p) ?? []);
    const red = runs.filter((r) => RED.includes(r.conclusion)).map((r) => r.name);
    const labels = p.labels.map((l) => l.name), idle = (now - new Date(p.updated_at)) / 36e5;
    const why = [...(labels.includes('owner-decision') ? [OWNER_DECIDED.test(p.body ?? '') ? 'lead' : 'owner'] : []), ...(red.length ? ['ci'] : []), ...(idle >= STUCK_IDLE_H ? ['idle'] : [])];
    return { n: p.number, title: p.title, draft: p.draft, age: Math.max(0, (now - new Date(p.created_at)) / DAY), idleH: Math.max(0, Math.round(idle)), red: red.slice(0, 4),
      pending: runs.filter((r) => r.status !== 'completed').length, why };
  }).filter((p) => p.why.length).sort((a, b) => b.why.length - a.why.length || b.idleH - a.idleH);
}
// Money without a result over 7 days: every PR record's cost, the rework part (roles f — fix, c — confirmation), the PRs
// with two or more review rounds, and the six PRs with the dearest SP. `prCost` is a PR's cost by its number, `costOf`
// prices one token line.
export function reworkCost(prRecs, merged, prCost, costOf, now) {
  // a record whose PR has no entry in prCost costs 0 rather than NaN, so one odd record cannot blank the whole section
  const usd = (r, roles) => (roles ? (r.tokens ?? []).filter((t) => roles.includes(t.role)).reduce((a, t) => a + costOf(t), 0) : prCost.get(r.pr) ?? 0);
  // the week is the PR's merge, not the day its record was written: a record can be written days later (owner,
  // 2026-12-11: «Найдорожчий SP» kept the PRs of 4.12 because the lead's batch wrote others on 10.12)
  const byN = new Map(merged.map((p) => [p.number, p]));
  // a record with tokens of an unpriced model has no sum: left out, so it shows as not recorded, never as $0
  const wk = prRecs.filter((r) => now - new Date(byN.get(r.pr)?.merged_at ?? r.at) <= 7 * DAY && r.tokens && r.tokens.every((t) => costOf(t) !== null));
  return { usd7: wk.reduce((a, r) => a + usd(r), 0), rework7: wk.reduce((a, r) => a + usd(r, ['f', 'c']), 0), prs7: wk.length, twoRounds7: wk.filter((r) => r.rounds >= 2).length,
    dear: wk.map((r) => { const p = byN.get(r.pr); return { n: r.pr, title: p?.title ?? '', usd: usd(r), sp: p?.spFact ?? null, rework: usd(r, ['f', 'c']), rounds: r.rounds }; })
      .filter((x) => x.sp).sort((a, b) => b.usd / b.sp - a.usd / a.sp).slice(0, 6),
    // how much of the week the journal covers: the sums above are only for PRs with a record (2026-12-13: records stopped
    // on 10.12, and the section showed 6–10.12 as «the week» without saying so)
    ...journalCover(prRecs, merged, now) };
}
export function journalCover(prRecs, merged, now) {
  const has = new Set(prRecs.filter((r) => r.tokens).map((r) => r.pr));
  const m7 = merged.filter((p) => now - new Date(p.merged_at) <= 7 * DAY);
  const last = merged.filter((p) => has.has(p.number)).map((p) => p.merged_at).sort().at(-1) ?? null;
  return { merged7: m7.length, recorded7: m7.filter((p) => has.has(p.number)).length, recordedMergeUntil: last };
}
// How good the SP estimates are: plan (record's sp) against fact (spFact of the merged PR), within ×0.5–×2, by week,
// the five furthest off in 14 days, and whether the line count fell into the estimate's P10–P90.
export function estimateAccuracy(prRecs, merged, weeks, now) {
  const byN = new Map(merged.map((p) => [p.number, p]));
  const recs = prRecs.filter((r) => r.sp?.sp && byN.get(r.pr)?.lines != null);
  const accuracy = { n: recs.length, est: recs.reduce((a, r) => a + r.sp.sp, 0), fact: recs.reduce((a, r) => a + byN.get(r.pr).spFact, 0) };
  const calib = recs.map((r) => { const p = byN.get(r.pr); return { n: r.pr, at: p.merged_at, est: r.sp.sp, fact: p.spFact, inRange: r.sp.p10 != null ? p.lines >= r.sp.p10 && p.lines <= r.sp.p90 : null }; })
    .sort((a, b) => a.at.localeCompare(b.at));
  const estimates = { n: calib.length, within: calib.filter((c) => c.fact >= c.est * 0.5 && c.fact <= c.est * 2).length, under: calib.filter((c) => c.fact > c.est * 2).length,
    over: calib.filter((c) => c.fact < c.est * 0.5).length, ratio: calib.length ? calib.reduce((a, c) => a + c.fact, 0) / calib.reduce((a, c) => a + c.est, 0) : null,
    weeks: weeks.map((w) => { const cs = calib.filter((c) => c.at >= w.start && c.at < w.end), e = cs.reduce((a, c) => a + c.est, 0); return { start: w.start, n: cs.length, ratio: e ? cs.reduce((a, c) => a + c.fact, 0) / e : null }; }),
    worst: calib.filter((c) => now - new Date(c.at) <= 14 * DAY).map((c) => ({ ...c, k: c.fact / c.est })).sort((a, b) => Math.abs(Math.log(b.k || 0.01)) - Math.abs(Math.log(a.k || 0.01))).slice(0, 5)
      .map((c) => ({ ...c, title: byN.get(c.n)?.title ?? '' })) };
  return { accuracy, estimates };
}

// ---------- what state.json publishes (#1290): only what the page shows ----------
// The top-level keys, and the keys of a day of spend.split. The session notes of #180 stay out; a day keeps `whyNotes`,
// the page's own short excerpt for a day with a sharp change. A new key is published only after it is added here.
// Only these two levels are filtered: the fields inside a section (focus, questions, waste…) are published as built, so
// a new nested field carrying free text needs the same review as a new top-level key.
export const STATE_KEYS = ['schema', 'asOf', 'sha', 'repo', 'focus', 'runway', 'questions', 'actions', 'pocTag', 'current', 'releases', 'relPrice', 'cost', 'risks',
  'pace', 'cloud', 'spend', 'limit', 'recent', 'quality', 'dataq', 'decisions', 'answers', 'shots', 'fcHistory', 'stuck', 'waste', 'estimates', 'scope', 'batch', 'main', 'chat', 'research'];
export const DAY_KEYS = ['day', 'gap', 'gaps', 'total', 'dev', 'lead', 'proc', 'fix', 'leadEst', 'prs', 'sp', 'spF', 'priced', 'why', 'whyNotes', 'unrec', 'mixByCount', 'req', 'own', 'noLead'];
// Д-10 (owner «ок», 2026-12-20, docs/decisions/log/2026-12-20-owner-lead-leftovers.md): decision cards in project threads
// that wait for the owner. The block is in the body of the state journal, issue #179 (owner, 2026-12-23):
//   <!-- owner-waits YYYY-MM-DD --> … one line per card «- <thread title> · з YYYY-MM-DD» … <!-- /owner-waits -->
// The date of the opening marker is when the list was last checked. Only the count and the oldest date are read, never
// the titles. No data (null): no block or no closing marker, or a marker date that is not a real date, more than 2 days
// before `now`, or more than a day after it.
const utcDay = (d) => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(d) ? t : null;
};
export function chatWaits(body, now) {
  const m = typeof body === 'string' ? /<!-- owner-waits (\d{4}-\d{2}-\d{2}) -->([\s\S]*?)<!-- \/owner-waits -->/.exec(body) : null;
  const at = m ? utcDay(m[1]) : null;
  if (at === null || +now - at > 2 * DAY || at - +now > DAY) return null;
  const dates = [...m[2].matchAll(/^\s*-\s.*·\s*з\s*(\d{4}-\d{2}-\d{2})\s*$/gmu)].map((x) => utcDay(x[1])).filter((t) => t !== null);
  if (!dates.length && m[2].trim()) return null; // text in the block, but no readable row: not «nothing waits»
  const days = dates.map((d) => Math.max(0, Math.floor((+now - d) / DAY)));
  return { n: dates.length, maxDays: days.reduce((max, x) => Math.max(max, x), 0), at: new Date(at).toISOString() };
}

export function publicState(s) {
  const extra = Object.keys(s).filter((k) => !STATE_KEYS.includes(k));
  if (extra.length) throw new Error(`state.json: keys not on the list of what the page shows: ${extra.join(', ')}`);
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
  return { ...pick(s, STATE_KEYS), spend: { ...s.spend, split: (s.spend?.split ?? []).map((d) => pick(d, DAY_KEYS)) } };
}

// ---------- the PoC exit conditions ----------
// Every exit condition with who is on it (owner, 2026-12-07: «а де пункти 1, 3? якщо вони виконані, я хочу це бачити»):
// condition 1 (every PoC dev row merged) from the plan rows, the rest from the `exit-poc` block rows
// ([«N. what», status, …]); `actions` are the unmet ones with `owner` set when the owner holds them.
// `sent`: cond → the date of the owner's answer not yet handled by the lead (pocSent); such a condition is «чекає
// ведучого», not «на вас» (owner, 2026-12-11: «я це вже давно зробив, чому ніякої реакції?»).
export function pocExit(dev, exitRows, actions, sent = new Map()) {
  const built = !!dev?.rows && dev.rowsClosed === dev.rows;
  const all = [
    ...(dev ? [{ cond: '1', what: 'Злито всі заплановані рядки PoC', status: built ? 'виконано' : `злито ${dev.rowsClosed} з ${dev.rows} рядків`, who: built ? 'done' : 'agents' }] : []),
    ...exitRows.map((c) => {
      const n = c[0].match(/^\d+/)[0], a = actions.find((x) => x.cond === n);
      const who = c[1] === 'виконано' ? 'done' : a?.owner ? (sent.has(n) ? 'sent' : 'owner') : 'agents';
      const s = who === 'sent' && (typeof sent.get(n) === 'string' ? { at: sent.get(n), handled: false } : sent.get(n));
      return { cond: n, what: clean(c[0].replace(/^\d+\.\s*/, '')), status: s ? `ви надіслали ${s.at}, ${s.handled ? 'ведучий обробив, але ще не позначив умову' : 'ведучий ще не обробив'}` : c[1], who };
    }),
  ];
  const n = (w) => all.filter((c) => c.who === w).length;
  return { all, title: `Закрити PoC: умов ${all.length} — виконано ${n('done')}${n('sent') ? `, чекає ведучого ${n('sent')}` : ''}, на вас ${n('owner')}, на агентах ${n('agents')}` };
}

// The PoC conditions the owner has answered from the page, by the open owner-answer issues (an issue the lead closed is
// handled: the condition's row then says what the lead decided). A condition counts as answered by its own key
// `cond:poc:N`, or, for condition 4, by the «Справжні виписки» scenario and, for condition 2, by every other scenario.
// Returns cond → «DD.MM», the date of the latest of those answers.
export function pocSent(answers, scenarios, owner = 'minakovval') {
  // only the owner's own issue counts: the repository owner as author and no `performed_via_github_app` (agents post from
  // the same account through the app; a `owner-answer` label can be put on anyone's issue)
  // an issue the lead closed as handled still stands until the exit-poc block says «виконано» (owner, 2026-12-11: the
  // page must not fall back to «на вас» because one manual step lags); one closed as `not_planned` is a withdrawn send
  // (the page's «Відповісти ще раз»)
  const mine = answers.filter((a) => (a.state === 'open' || (a.state === 'closed' && a.reason !== 'not_planned')) && a.by === owner && !a.app), at = new Map(), open = new Set();
  for (const a of mine) for (const k of a.keys) { if (!at.has(k) || a.created > at.get(k)) at.set(k, a.created); if (a.state === 'open') open.add(k); }
  const real = (x) => /^Справжні виписки/u.test(x.name), scen = (f) => scenarios.filter(f).map((x) => `scen:poc:${x.n}`);
  const out = new Map();
  for (const n of ['2', '3', '4', '5', '6']) {
    const via = n === '2' ? scen((x) => !real(x)) : n === '4' ? scen(real) : [];
    const keys = at.has(`cond:poc:${n}`) ? [`cond:poc:${n}`] : via.length && via.every((k) => at.has(k)) ? via : [];
    if (keys.length) { const d = keys.map((k) => at.get(k)).sort().at(-1); out.set(n, { at: `${d.slice(8, 10)}.${d.slice(5, 7)}`, handled: !keys.some((k) => open.has(k)) }); }
  }
  return out;
}

// ---------- days after the #180 ledger: from the journal docs/metrics/token-report.jsonl ----------
// The journal is the source of truth since 2026-12-03 (А2); the «Сесії» table of #180 stopped at 2026-12-06 (owner,
// 2026-12-11: «витрати за 7–11 грудня … на дашборді нічого немає»). Each whole UTC day after the ledger's last day
// becomes one session: the lead-day record plus each PR record's share of that day (its `days` tokens, priced at the
// PR's own average price per token, since `days` carry no model). `cost(t)` prices one token sum, null if unknown.
export function journalSessions(records, afterDay, cost, until) {
  const tokOf = (t) => t.input + t.cacheWrite + t.cacheRead + t.output;
  const day = new Map(), add = (d, usd, tok, lead) => { const x = day.get(d) ?? { usd: 0, tok: 0, lead: 0, prs: 0, cats: {}, unpriced: false }; x.usd += usd; x.tok += tok; x.lead += lead; day.set(d, x); return x; };
  // tokens of a model without a price make the day a gap, never $0 (owner, 2026-12-26)
  const price = (ts) => ts.reduce((a, t) => (a === null || !tokOf(t) ? a : cost(t) === null ? null : a + cost(t)), 0);
  for (const r of records) {
    if (r.kind === 'lead-day' && r.date > afterDay) {
      const priced = price(r.tokens ?? []), u = priced ?? 0, k = (r.tokens ?? []).reduce((a, t) => a + tokOf(t), 0);
      // the lead's day by step: coordination is «Ведучий», his own file edits take their file's category; a record
      // without `split` (before 2026-12-11) is all coordination
      // `other` (leadView: agents without a PR) is not leading: it stays unfixed and is split by the day's work kind
      const own = u - (price(r.other ?? []) ?? 0);
      const sh = splitShares(r, 'lead'), x = add(r.date, u, k, own * (sh.lead ?? 0));
      for (const [c, f] of Object.entries(sh)) x.cats[c] = (x.cats[c] ?? 0) + own * f;
      x.unpriced ||= priced === null;
    } else if (r.kind === 'pr' && (r.days ?? []).some((d) => d.date > afterDay)) {
      const ts = r.tokens ?? [], all = ts.reduce((a, t) => a + tokOf(t), 0);
      const priced = price(ts), per = all ? (priced ?? 0) / all : 0;
      for (const d of r.days) {
        if (!(d.date > afterDay)) continue;
        const x = add(d.date, tokOf(d) * per, tokOf(d), 0);
        x.prs++;
        x.unpriced ||= priced === null;
      }
    }
  }
  const last = until.toISOString().slice(0, 10);
  return [...day].filter(([d]) => d <= last).sort(([a], [b]) => a.localeCompare(b)).map(([d, x]) => ({
    name: `журнал ${d}`, start: new Date(`${d}T00:00:00Z`), end: d === last ? new Date(+until) : new Date(`${d}T23:59:00Z`),
    tok: x.tok / 1e6, usd: x.unpriced ? null : x.usd, leadShare: !x.unpriced && x.usd > 0 ? x.lead / x.usd : null,
    fixed: !x.unpriced && x.usd > 0 ? Object.fromEntries(Object.entries(x.cats).map(([c, v]) => [c, v / x.usd])) : null,
    note: `з docs/metrics/token-report.jsonl: ${x.prs} PR${x.lead ? ', ведучий' : ''}` }));
}

// Sessions outside the lead (owner, 2026-12-12: «це треба відображати на борді серед усіх інших витрат»): the owner's
// cloud and local sessions and the separate sessions the lead creates, written as `owner-session` records by
// `token-report owner-day` / `owner-import` (docs/decisions/log/2026-12-11-owner-sessions-accounting.md). The #180
// ledger holds only the lead's sessions with their agents, so these are added on top, whatever the ledger's last day.
// One session per record (a session and a UTC day), `other: true` (counted in `own`; its cost goes to the categories of its
// `split`, owner 2026-12-15 — before, all of it was one category «інші сесії»); a record without `usd`
// (model not in the price table) is a session without a sum, so its day is a gap.
// usd: the record's own sum; without one (a local session with an unpriced model) the tokens priced by `price`
// (`costOf` of token-report, null for an unknown model); else a gap.
const recordUsd = (r, price) => {
  if (typeof r.usd === 'number' && Number.isFinite(r.usd)) return r.usd;
  const cs = Array.isArray(r.tokens) && r.tokens.length && price ? r.tokens.map((t) => price(t)) : [null];
  return cs.every((c) => typeof c === 'number' && Number.isFinite(c)) ? cs.reduce((a, c) => a + c, 0) : null;
};
export function otherSessions(records, until, price = null) {
  const last = until.toISOString().slice(0, 10);
  return records.filter((r) => r.kind === 'owner-session' && typeof r.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(r.date) && r.date <= last)
    .sort((a, b) => a.date.localeCompare(b.date)).map((r) => ({
      name: `інша сесія ${r.date}`, start: new Date(`${r.date}T00:00:00Z`), end: r.date === last ? new Date(+until) : new Date(`${r.date}T23:59:00Z`),
      // split by step like the lead's day (a record without `split`: all of it in its `category`, else «Вимоги»)
      tok: null, usd: recordUsd(r, price), leadShare: null, other: true, fixed: splitShares(r, 'req'),
      note: `поза ведучим (${r.source === 'local' ? 'локальна' : 'хмарна'})${r.title && r.title !== '—' ? `: ${r.title}` : ''}` }));
}

// What the lead's coordination went to (owner, 2026-12-16: «хочу розуміти алокацію витрат ведучого, на що саме прийшли
// ці ресурси»). A lead-day record's `coord` (token-report README «`coord` запису `lead-day`») holds ‰ by the PR of each
// lead turn and by what woke him; the day's «Ведучий» dollars (`split` day `lead`) are shared out by it. Until such
// records exist, the estimate comes from the latest `wakes` table on #180: a row's weight is turns × average context.
export const COORD_KINDS = ['dev', 'req', 'proc', 'fix', 'misc', 'none'];
export const COORD_CAUSES = ['agent', 'workflow', 'background', 'github', 'merge', 'owner', 'platform'];
const PR_KEY = /^#[1-9]\d{0,5}$/u;
/** The latest «## Ходи ведучого, <from> – <to>» table of #180 comments (oldest first) → { from, to, rows: [{ pr, turns, causes, ctx }] } or null. */
export function parseWakes(bodies) {
  for (const body of [...bodies].reverse()) {
    const m = /^##\s*Ходи ведучого,?\s*(\d{4}-\d\d-\d\d)\s*[–-]\s*(\d{4}-\d\d-\d\d)/mu.exec(body ?? '');
    if (!m) continue;
    const num = (c) => Number(String(c).replace(/[\s ]/gu, '').replace(',', '.'));
    const rows = [];
    for (const line of body.slice(m.index).split('\n')) {
      const c = line.split('|').slice(1, -1).map((x) => x.trim());
      if (c.length !== 3 + COORD_CAUSES.length || !(PR_KEY.test(c[0]) || c[0] === '—')) continue;
      const n = c.slice(1).map(num);
      if (n.some((v) => !Number.isFinite(v) || v < 0)) continue;
      rows.push({ pr: c[0], turns: n[0], causes: Object.fromEntries(COORD_CAUSES.map((k, i) => [k, n[1 + i]])), ctx: n.at(-1) });
    }
    if (rows.length) return { from: m[1], to: m[2], rows };
  }
  return null;
}
/**
 * `records`: lead-day records (corrected journal); `split`: spend.split days ({ day, lead }); `prCat(key)`: '#N' → a PR
 * category (dev, req, proc, fix) or null (an issue, an unknown PR); `wakes`: parseWakes' result for the fallback.
 * → { src: 'record' | 'estimate', from, to, days, usd, kind: { COORD_KINDS: usd }, cause: { COORD_CAUSES: usd }, top: [{ pr, cat, usd }] } or null.
 */
export function leadCoord(records, split, prCat, wakes = null) {
  const leadOf = new Map(split.map((d) => [d.day, d.lead ?? 0]));
  let entries = records.filter((r) => r.kind === 'lead-day' && r.coord && typeof r.coord === 'object' && leadOf.get(r.date) > 0)
    .map((r) => ({ day: r.date, usd: leadOf.get(r.date), pr: r.coord.pr ?? {}, cause: r.coord.cause ?? {} }));
  let src = 'record';
  if (!entries.length && wakes?.rows?.length) {
    const usd = split.filter((d) => d.day >= wakes.from && d.day <= wakes.to).reduce((a, d) => a + (d.lead ?? 0), 0);
    const pr = {}, cause = {};
    for (const r of wakes.rows) {
      pr[r.pr] = (pr[r.pr] ?? 0) + r.turns * r.ctx;
      for (const k of COORD_CAUSES) cause[k] = (cause[k] ?? 0) + r.causes[k] * r.ctx;
    }
    if (usd > 0) entries = [{ day: wakes.from, to: wakes.to, usd, pr, cause }];
    src = 'estimate';
  }
  const out = { src, from: null, to: null, days: 0, usd: 0, kind: Object.fromEntries(COORD_KINDS.map((k) => [k, 0])), cause: Object.fromEntries(COORD_CAUSES.map((k) => [k, 0])), top: [] };
  const byPr = new Map();
  for (const e of entries) {
    const share = (o, ok) => { const xs = Object.entries(o).filter(([k, v]) => ok(k) && Number.isFinite(v) && v > 0), t = xs.reduce((a, [, v]) => a + v, 0); return t ? xs.map(([k, v]) => [k, e.usd * v / t]) : []; };
    const prs = share(e.pr, (k) => k === '—' || PR_KEY.test(k)), causes = share(e.cause, (k) => COORD_CAUSES.includes(k));
    if (!prs.length || !causes.length) continue;
    for (const [k, u] of prs) {
      const cat = k === '—' ? 'none' : prCat(k) ?? 'misc';
      out.kind[cat] += u;
      if (k !== '—') byPr.set(k, { pr: k, cat, usd: (byPr.get(k)?.usd ?? 0) + u });
    }
    for (const [k, u] of causes) out.cause[k] += u;
    out.usd += e.usd;
    out.days += e.to ? Math.round((Date.parse(e.to) - Date.parse(e.day)) / 864e5) + 1 : 1;
    out.from = !out.from || e.day < out.from ? e.day : out.from;
    out.to = !out.to || (e.to ?? e.day) > out.to ? e.to ?? e.day : out.to;
  }
  if (!out.usd) return null;
  const r1 = (v) => Math.round(v * 10) / 10;
  for (const o of [out.kind, out.cause]) for (const k of Object.keys(o)) o[k] = r1(o[k]);
  out.usd = r1(out.usd);
  out.top = [...byPr.values()].sort((a, b) => b.usd - a.usd).slice(0, 5).map((x) => ({ ...x, usd: r1(x.usd) }));
  return out;
}

// ---------- B2 (docs/plans/release-ui-base.md): the batch review sheet ----------
// The owner reviews a batch of design changes on the page (owner decision Q-073 «а», 2026-12-11: one batch, an «ОК» on each
// board). `register` is the B1 register (`loadRegister` of tools/screenshots/batch-register-lib.mjs), `shots` the optional
// `items.<board file>.before|after` of the batch's register.json: addresses of the approved and the new snapshot. A snapshot
// is published only as an https address inside this repository's raw.githubusercontent.com; anything else becomes null
// (the page never puts an untrusted address into `src`). No register (a missing or unusable batch) -> null.
export const RAW_HOST = 'https://raw.githubusercontent.com/';
export function snapshotUrl(v, repo) {
  if (typeof v !== 'string' || v.length > 300 || /[\s"'<>\\]/u.test(v)) return null;
  let u;
  try { u = new URL(v); } catch { return null; }
  return u.protocol === 'https:' && u.hostname === 'raw.githubusercontent.com' && !u.username && !u.search && !u.hash && u.pathname.startsWith(`/${repo}/`) && !u.pathname.includes('..') ? u.href : null;
}
export function batchSheet(register, shots = {}, repo = 'minakovval/Willowsum') {
  if (!register || !Array.isArray(register.items)) return null;
  const items = register.items.map((x) => {
    const s = (x.board && shots?.[String(x.board).split('/').pop()]) || {};
    return { id: x.id, title: x.title, kind: x.kind, board: x.board ?? null, status: x.status, link: x.link ?? null, open: !!x.open,
      before: snapshotUrl(s.before, repo), after: snapshotUrl(s.after, repo) };
  });
  return { batch: register.batch, counts: { items: items.length, open: items.filter((x) => x.open).length, rules: register.counts?.rules ?? 0, rulesNotUpdated: register.counts?.rulesNotUpdated ?? 0 }, items };
}
// The batch to show: the newest folder of design/canvas-proposals with at least one register item, or the one named.
export function pickBatch(names, tryLoad, want = null) {
  const cand = want ? [want] : names.filter((n) => /^\d{4}-\d{2}-\d{2}$/u.test(n)).sort().reverse();
  for (const n of cand) { const r = tryLoad(n); if (r?.items?.length) return r; }
  return null;
}
