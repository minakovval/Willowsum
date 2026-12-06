#!/usr/bin/env node
// PRC-02 (owner, 2026-12-06, docs/decisions/log/2026-12-06-owner-dashboard-redesign.md): writes state.json for the
// owner dashboard (index.html): focus, open owner questions with options, the current release, pace, actual SP and
// the price of 1 SP, where the money went (development / lead / processes / defects), releases by phase, cloud,
// risks and token cost.
//   node tools/progress-dashboard/state.mjs --dashboard <dashboard.json> --out <state.json> [--prev <previous state.json>]
// Reads the repository (docs/plans, docs/metrics, tags, `git log` of main) and, with `gh api` GET only, issue #180
// (the session ledger), the merged and open PRs and the `bug` / `tech-debt` / `follow-up` issues. Writes only --out.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileKind } from '../token-report/records.mjs';
import * as L from './state-lib.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
if (!args.out || !args.dashboard) { console.error('usage: state.mjs --dashboard <dashboard.json> --out <state.json>'); process.exit(2); }
const R = (p) => readFileSync(p, 'utf8');
const sh = (cmd, a) => execFileSync(cmd, a, { encoding: 'utf8', maxBuffer: 256 << 20 });
const gh = (path) => JSON.parse(sh('gh', ['api', path]));
const ghAll = (path) => JSON.parse(sh('gh', ['api', '--paginate', '--slurp', path])).flat();
const DAY = L.DAY;
const REPO = process.env.GH_REPO || process.env.GITHUB_REPOSITORY || 'minakovval/Willowsum';

const pub = JSON.parse(R(args.dashboard));
const block = (id) => pub.blocks.find((b) => b.id === id)?.markdown ?? [];
const now = new Date(pub.asOf ?? Date.now());
const sha = sh('git', ['rev-parse', '--short', 'HEAD']).trim();
const tags = new Set(sh('git', ['tag']).split('\n'));

// ---- GitHub ----
const ledger = gh('repos/{owner}/{repo}/issues/180').body ?? '';
const bugLike = new Set();
const bugs = [];
for (const i of ghAll('repos/{owner}/{repo}/issues?labels=bug&state=all&per_page=100')) {
  bugLike.add(i.number);
  if (!i.pull_request) bugs.push({ n: i.number, opened: i.created_at, closed: i.closed_at });
}
// answers the owner sent from the page (owner-answer) and the weekly-limit readings (owner-limit)
const keysOf = (b) => (b ?? '').match(/<!-- owner-key: (.*?) -->/u)?.[1].split(' ') ?? [];
const answers = ghAll('repos/{owner}/{repo}/issues?labels=owner-answer&state=all&per_page=100').filter((i) => !i.pull_request && now - new Date(i.created_at) <= 60 * DAY)
  .map((i) => ({ n: i.number, title: i.title, state: i.state, created: i.created_at, closed: i.closed_at, comments: i.comments, keys: keysOf(i.body) }));
const limitReads = ghAll('repos/{owner}/{repo}/issues?labels=owner-limit&state=all&per_page=100').filter((i) => !i.pull_request)
  .map((i) => ({ at: i.created_at, pct: Number((i.body ?? '').match(/<!-- owner-limit (\d+(?:\.\d+)?) -->/u)?.[1]) })).filter((x) => x.pct > 0 && x.pct <= 100);
const closedPrs = ghAll('repos/{owner}/{repo}/pulls?state=closed&per_page=100');
const unmerged = closedPrs.filter((p) => !p.merged_at && now - new Date(p.closed_at) <= 7 * DAY).map((p) => ({ n: p.number, title: p.title, opened: p.created_at, closed: p.closed_at }));
const merged = closedPrs.filter((p) => p.merged_at)
  .map((p) => ({ number: p.number, title: p.title, body: p.body ?? '', merged_at: p.merged_at }));
const openRaw = ghAll('repos/{owner}/{repo}/pulls?state=open&per_page=100');
const openPrs = openRaw.map((p) => ({ n: p.number, title: p.title, draft: p.draft, hours: Math.round((now - new Date(p.updated_at)) / 36e5) }));
// ---- stuck PRs: waiting for the owner, red CI, or no movement for 2 days ----
const stuck = openRaw.map((p) => {
  const runs = gh(`repos/{owner}/{repo}/commits/${p.head.sha}/check-runs?per_page=100`).check_runs ?? [];
  const red = runs.filter((r) => ['failure', 'timed_out', 'cancelled', 'action_required'].includes(r.conclusion)).map((r) => r.name);
  const labels = p.labels.map((l) => l.name), idle = (now - new Date(p.updated_at)) / 36e5;
  const why = [...(labels.includes('owner-decision') ? ['owner'] : []), ...(red.length ? ['ci'] : []), ...(idle >= 48 ? ['idle'] : [])];
  return { n: p.number, title: p.title, draft: p.draft, age: Math.max(0, (now - new Date(p.created_at)) / DAY), idleH: Math.max(0, Math.round(idle)), red: red.slice(0, 4), pending: runs.filter((r) => r.status !== 'completed').length, why };
}).filter((p) => p.why.length).sort((a, b) => b.why.length - a.why.length || b.idleH - a.idleH);

// ---- journal, plans, register ----
const journal = R('docs/metrics/token-report.jsonl').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const prRecs = journal.filter((r) => r.kind === 'pr');
const norm = (s) => String(s).replace(/\s*№\s*/, ' ').replace(/\s+/g, ' ');
const closedRows = new Set([...prRecs.filter((r) => r.plan).map((r) => norm(r.plan)), ...merged.map((p) => L.planRowOf(p.body)).filter(Boolean)]);

const releasesMd = R('docs/plans/releases.md');
const rels = L.parseReleases(releasesMd);
const KEYS = rels.map((r) => r.key);
const register = R('docs/plans/owner-questions-later.md');
const TYPEORDER = { П: 0, Р: 1, Т: 2, В: 3, У: 4 };
const questions = L.parseRegister(register).map((q) => {
  const row = register.split('\n').find((l) => l.startsWith(`| ${q.id} |`)) ?? '';
  const seen = [...(row.match(/\d{4}-\d\d-\d\d/g) ?? []).map((d) => `${d}T12:00:00Z`),
    sh('git', ['log', '--reverse', '--format=%cI', '-S', q.id, 'HEAD', '--', 'docs/plans']).trim().split('\n')[0]].filter(Boolean).sort((a, b) => new Date(a) - new Date(b));
  return { ...q, since: seen[0] ?? null, days: seen[0] ? Math.floor((now - new Date(seen[0])) / DAY) : null };
}).sort((a, b) => (a.blocking === b.blocking ? 0 : a.blocking ? -1 : 1) || KEYS.indexOf(a.release) - KEYS.indexOf(b.release)
  || TYPEORDER[a.type] - TYPEORDER[b.type] || (b.days ?? 0) - (a.days ?? 0));
const openQ = new Set(questions.filter((q) => q.blocking).map((q) => q.id));

const match = L.releaseMatcher(rels);
const waveFiles = readdirSync('docs/plans').map((f) => f.match(/^(poc-wave|wave)-(\d+)\.md$/)).filter(Boolean).sort((a, b) => a[2] - b[2]);
const waveRows = [];
for (const [file, kind, n] of waveFiles) {
  const created = sh('git', ['log', '--diff-filter=A', '--format=%as', '-1', '--', `docs/plans/${file}`]).trim();
  for (const w of L.parseWave(R(`docs/plans/${file}`), file, match)) {
    waveRows.push({ ...w, wave: `Хвиля ${n}`, created, rel: kind === 'poc-wave' ? 'poc' : w.rel,
      closed: kind === 'poc-wave' || closedRows.has(`${file} ${w.row}`), needsOwner: w.waitsOwner || L.qIdsIn(w.note).some((q) => openQ.has(q)) });
  }
}
const hasCard = (key) => existsSync(`docs/plans/release-${key}.md`);
const rowsOf = (key) => waveRows.filter((w) => w.rel === key);
const statuses = L.releaseStatus(rels, tags, rowsOf, hasCard);
const sum = (xs) => xs.reduce((a, w) => a + w.sp, 0);

// ---- runway: open rows of the two newest waves ----
const lastWaves = waveFiles.slice(-2).map((m) => m[0]);
const openRows = waveRows.filter((r) => lastWaves.includes(r.file) && !r.closed);
const withSp = prRecs.filter((r) => r.sp?.sp);
const spDays = withSp.length ? Math.max(1, Math.min(7, (now - Math.min(...withSp.map((r) => +new Date(r.at)))) / DAY)) : 7;
const sp7 = prRecs.filter((r) => now - new Date(r.at) <= 7 * DAY).reduce((a, r) => a + (r.sp?.sp ?? 0), 0);
const freeSp = sum(openRows.filter((r) => !r.needsOwner));
const runway = { freeSp, ownerSp: sum(openRows.filter((r) => r.needsOwner)), pace7: sp7, spDays, perDay: sp7 / spDays, days: sp7 ? freeSp / (sp7 / spDays) : null,
  waves: lastWaves.map((f) => f.replace(/\.md$/, '')), ownerRows: openRows.filter((r) => r.needsOwner).map((r) => ({ file: r.file, row: r.row, title: r.title, sp: r.sp })) };

// ---- current release ----
const releases = rels.map((r, i) => ({ ...r, status: statuses[i] }));
const cur = releases.find((r) => r.status === 'active') ?? releases.find((r) => r.status === 'closing') ?? releases.find((r) => r.status !== 'done');
const curRows = rowsOf(cur.key).filter((r) => r.rel === cur.key && !(r.file.startsWith('poc-')));
const card = hasCard(cur.key) ? R(`docs/plans/release-${cur.key}.md`) : '';
const current = {
  key: cur.key, name: cur.name, goal: L.clean(card.match(/\*\*Мета:\*\*\s*([^\n]+(?:\n[^\n#][^\n]*)*)/u)?.[1].replace(/\s+/g, ' ') ?? ''),
  spDone: sum(curRows.filter((r) => r.closed)), spTotal: sum(curRows), rowsDone: curRows.filter((r) => r.closed).length, rowsTotal: curRows.length,
  open: curRows.filter((r) => !r.closed).map((r) => ({ row: `${r.file.replace('.md', '')} · ${r.row}`, title: r.title, sp: r.sp, needsOwner: r.needsOwner })),
};

// ---- PoC exit conditions (dashboard.json, block exit-poc) ----
const exitRows = block('exit-poc').map(L.cells).filter((c) => c.length === 4 && /^\d\./.test(c[0]));
const actionsAll = exitRows.map((c) => ({ what: L.clean(c[0].replace(/^\d\.\s*/, '')), status: c[1] }));
const actions = exitRows.filter((c) => c[1] !== 'виконано').map((c) => ({ cond: c[0].match(/^\d+/)[0], what: L.clean(c[0].replace(/^\d+\.\s*/, '')),
  owner: /[Вв]ласник|local:backup/u.test(c[0] + c[3]) && !/агента/u.test(c[0]) }));
const pocTag = tags.has('release-poc');

// ---- cost: the session ledger of #180 ----
const sessions = L.parseSessions(ledger);
const days = L.spreadDays(sessions, now);
const first = [...days.keys()][0] ?? now.toISOString().slice(0, 10);
const fileSnaps = R('docs/metrics/limit-snapshots.jsonl').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const snaps = [...fileSnaps, ...limitReads.map((x) => ({ schema: 1, at: x.at, weeklyUsedPct: x.pct, resetAt: fileSnaps.at(-1).resetAt, note: 'з дашборда' }))].sort((a, b) => a.at.localeCompare(b.at));
const limit = snaps.at(-1);
let reset = Date.parse(limit.resetAt);
while (reset - 7 * DAY > +now) reset -= 7 * DAY;
while (reset <= +now) reset += 7 * DAY;
const lastReset = new Date(reset - 7 * DAY);
const since = sessions.filter((s) => s.start >= lastReset);
const daily = [...days].map(([k, v]) => [k, Math.round(v.usd * 10) / 10, Math.round(v.tok) / 1000, v.gap]);
const last7 = daily.filter(([k]) => now - new Date(`${k}T00:00:00Z`) <= 7 * DAY && now - new Date(`${k}T00:00:00Z`) > 0);
const gapDays = daily.filter((d) => d[3]).map((d) => d[0]);
const cost = {
  usdTotal: sessions.reduce((a, s) => a + (s.usd ?? 0), 0), tokTotal: sessions.reduce((a, s) => a + (s.tok ?? 0), 0) / 1000,
  usdSinceReset: since.reduce((a, s) => a + (s.usd ?? 0), 0), tokSinceReset: since.reduce((a, s) => a + (s.tok ?? 0), 0) / 1000,
  lastReset: lastReset.toISOString(), nextReset: new Date(reset).toISOString(), limitPct: limit.weeklyUsedPct, limitAt: limit.date,
  recordedUntil: sessions.length ? new Date(Math.max(...sessions.map((s) => +s.end))).toISOString() : null,
  gapSessions: sessions.filter((s) => s.usd == null).length, gapFrom: gapDays[0] ?? null, gapTo: gapDays.at(-1) ?? null, first,
  usdPerDay7: last7.reduce((a, d) => a + d[1], 0) / Math.max(1, last7.length), daily,
  resets: daily.map((d) => d[0]).filter((k) => Math.round((Date.parse(`${k}T00:00:00Z`) - Date.parse(lastReset.toISOString().slice(0, 10))) / DAY) % 7 === 0),
};

// ---- actual SP of every merged PR, and where the money went ----
const lines = L.linesByPr(sh('git', ['log', 'HEAD', '--first-parent', '--numstat', '--format=@%s']), fileKind);
for (const p of merged) { p.lines = lines.get(p.number) ?? null; p.spFact = p.lines == null ? 0 : L.spOfLines(p.lines); p.cat = L.categoryOf(p, bugLike); }
const prices = JSON.parse(R('tools/token-report/prices.json'));
const costOf = (t) => { const k = Object.keys(prices.models).find((x) => String(t.model).includes(x)); const p = prices.models[k];
  return p ? (t.input * p.input + t.cacheWrite * p.cacheWrite + t.cacheRead * p.cacheRead + t.output * p.output) / 1e6 : 0; };
const prCost = new Map(prRecs.map((r) => [r.pr, (r.tokens ?? []).reduce((a, t) => a + costOf(t), 0)]));
const known = sessions.filter((x) => x.leadShare != null && x.usd);
const avgLead = known.length ? known.reduce((a, x) => a + x.usd * x.leadShare, 0) / known.reduce((a, x) => a + x.usd, 0) : 0;
const split = L.explainSpikes(L.splitDays(days, merged, prCost, avgLead));
const recDay = cost.recordedUntil?.slice(0, 10) ?? '';
for (const d of split) d.priced = !d.gap && d.day < recDay;
const weeks = [];
for (let t = +lastReset; t + 7 * DAY > Date.parse(first); t -= 7 * DAY) {
  const a = new Date(t).toISOString(), b = new Date(t + 7 * DAY).toISOString();
  const ps = merged.filter((p) => p.merged_at >= a && p.merged_at < b);
  const f = { dev: 0, proc: 0, fix: 0 };
  for (const p of ps) f[p.cat] += p.spFact;
  const ds = split.filter((d) => `${d.day}T12:00:00Z` >= a && `${d.day}T12:00:00Z` < b), ok = ds.filter((d) => d.priced);
  const spOk = ok.reduce((x, d) => x + d.sp, 0);
  weeks.unshift({ start: a, end: b, current: b > now.toISOString(), prs: ps.length, spF: f, sp: f.dev + f.proc + f.fix, perSp: spOk ? ok.reduce((x, d) => x + d.total, 0) / spOk : null, partial: ok.length < ds.length });
}
const estRecs = prRecs.filter((r) => r.sp?.sp && merged.some((p) => p.number === r.pr && p.lines != null));
const accuracy = { n: estRecs.length, est: estRecs.reduce((a, r) => a + r.sp.sp, 0), fact: estRecs.reduce((a, r) => a + merged.find((p) => p.number === r.pr).spFact, 0) };
// ---- money without result: rework after review (fix + confirmation rounds), PRs closed unmerged, dearest SP ----
const roleUsd = (r, roles) => (r.tokens ?? []).filter((t) => roles.includes(t.role)).reduce((a, t) => a + costOf(t), 0);
const wk = prRecs.filter((r) => now - new Date(r.at) <= 7 * DAY && r.tokens);
const waste = { usd7: wk.reduce((a, r) => a + prCost.get(r.pr), 0), rework7: wk.reduce((a, r) => a + roleUsd(r, ['f', 'c']), 0), prs7: wk.length, twoRounds7: wk.filter((r) => r.rounds >= 2).length, unmerged,
  dear: wk.map((r) => { const p = merged.find((m) => m.number === r.pr); return { n: r.pr, title: p?.title ?? '', usd: prCost.get(r.pr), sp: p?.spFact ?? null, rework: roleUsd(r, ['f', 'c']), rounds: r.rounds }; })
    .filter((x) => x.sp).sort((a, b) => b.usd / b.sp - a.usd / a.sp).slice(0, 6) };
// ---- how good the estimates are: SP plan vs fact per PR, and the P10–P90 line range ----
const calib = estRecs.map((r) => { const p = merged.find((m) => m.number === r.pr); return { n: r.pr, at: p.merged_at, est: r.sp.sp, fact: p.spFact, inRange: r.sp.p10 != null ? p.lines >= r.sp.p10 && p.lines <= r.sp.p90 : null }; })
  .sort((a, b) => a.at.localeCompare(b.at));
const estimates = { n: calib.length, within: calib.filter((c) => c.fact >= c.est * 0.5 && c.fact <= c.est * 2).length, under: calib.filter((c) => c.fact > c.est * 2).length, over: calib.filter((c) => c.fact < c.est * 0.5).length,
  ratio: calib.length ? calib.reduce((a, c) => a + c.fact, 0) / calib.reduce((a, c) => a + c.est, 0) : null,
  weeks: weeks.map((w) => { const cs = calib.filter((c) => c.at >= w.start && c.at < w.end), e = cs.reduce((a, c) => a + c.est, 0); return { start: w.start, n: cs.length, ratio: e ? cs.reduce((a, c) => a + c.fact, 0) / e : null }; }),
  worst: calib.filter((c) => now - new Date(c.at) <= 14 * DAY).map((c) => ({ ...c, k: c.fact / c.est })).sort((a, b) => Math.abs(Math.log(b.k || 0.01)) - Math.abs(Math.log(a.k || 0.01))).slice(0, 5)
    .map((c) => ({ ...c, title: merged.find((m) => m.number === c.n)?.title ?? '' })) };
const spend = { accuracy, weeks, spTotal: merged.reduce((a, p) => a + p.spFact, 0), noFiles: merged.filter((p) => p.lines == null).length, split, avgLead,
  cats: Object.fromEntries(L.CATS.map((c) => [c, split.reduce((a, d) => a + d[c], 0)])), merged: merged.length };
const spFact7 = merged.filter((p) => now - new Date(p.merged_at) <= 7 * DAY).reduce((a, p) => a + p.spFact, 0);
const merged7 = merged.filter((p) => now - new Date(p.merged_at) <= 7 * DAY).length;

// ---- releases by phase ----
const relFact = {};
for (const p of merged) { const k = L.planRowOf(p.body); const r = k ? waveRows.find((w) => `${w.file} ${w.row}` === k)?.rel ?? 'poc' : 'poc'; relFact[r] = (relFact[r] ?? 0) + p.spFact; }
const numOf = (s) => Number(String(s).replace(/[^\d]/g, '')) || null;
const sized = releases.filter((r) => r.key !== 'poc' && /^\d+$/.test(r.sp) && numOf(r.items));
const accRatio = sized.length ? sized.reduce((a, r) => a + Number(r.sp), 0) / sized.reduce((a, r) => a + numOf(r.items), 0) : null;
// loaded price of one estimated SP: all spending of fully recorded days where at least half the PRs carry an estimate
const spFirst = Object.entries(prRecs.reduce((a, r) => ({ ...a, [r.at.slice(0, 10)]: (a[r.at.slice(0, 10)] ?? 0) + 1 }), {})).filter(([, n]) => n >= 5).map(([k]) => k).sort()[0] ?? '9999';
const estDays = split.filter((d) => d.priced && d.day >= spFirst).map((d) => { const rs = prRecs.filter((r) => r.at.slice(0, 10) === d.day);
  return { d, prs: rs.length, est: rs.reduce((a, r) => a + (r.sp?.sp ?? 0), 0), withSp: rs.filter((r) => r.sp?.sp).length }; }).filter((x) => x.prs && x.withSp / x.prs >= 0.5);
const estSp = estDays.reduce((a, x) => a + x.est, 0);
const priceEst = estSp ? estDays.reduce((a, x) => a + x.d.total, 0) / estSp : null;
const conds = L.releaseConditions(releasesMd, KEYS);
for (const r of releases) {
  const rows = rowsOf(r.key), by = (ph) => rows.filter((w) => w.phase === ph);
  const c = hasCard(r.key) ? R(`docs/plans/release-${r.key}.md`) : '';
  const scen = (c.split('## Сценарії приймання')[1] ?? '').split('\n## ')[0].split('\n').filter((l) => /^\| \d+ \|/.test(l)).length;
  const waves = [...new Set(rows.map((w) => w.wave))].map((name) => { const ws = rows.filter((w) => w.wave === name); return { name, rows: ws.length, closed: ws.filter((w) => w.closed).length, sp: sum(ws), spClosed: sum(ws.filter((w) => w.closed)) }; });
  const cardPending = /чекає затвердження власника|власник ще не підтвердив/u.test(c);
  const prep = by('prep'), dev = by('dev');
  const done = r.status === 'done';
  r.qBlocking = questions.filter((q) => q.release === r.key && q.blocking).length;
  r.qAll = questions.filter((q) => q.release === r.key).length;
  r.phases = {
    prep: { card: !!c, cardPending, rows: prep.map(({ wave, row, title, sp, closed }) => ({ wave, row, title, sp, closed })),
      status: done || (c && !cardPending && prep.every((w) => w.closed)) ? 'done' : c || prep.length ? 'active' : 'todo' },
    dev: { waves, spPlan: sum(dev), spClosed: sum(dev.filter((w) => w.closed)), rows: dev.length, rowsClosed: dev.filter((w) => w.closed).length, spFact: relFact[r.key] ?? 0,
      status: done || (dev.length && dev.every((w) => w.closed)) ? 'done' : dev.some((w) => w.closed) ? 'active' : dev.length ? 'planned' : 'todo' },
    cond: { ...conds(r.key), exit: r.key === 'poc' ? actionsAll : [] },
    accept: { scen, rows: by('accept').map(({ wave, row, title, closed }) => ({ wave, row, title, closed })), tag: done },
  };
  const spN = /^\d+$/.test(r.sp) ? Number(r.sp) : null, itemsN = numOf(r.items);
  const spEst = r.key === 'poc' ? null : spN ?? (itemsN && accRatio ? Math.round((itemsN * accRatio) / 5) * 5 : null);
  r.est = { items: r.items, sp: spEst, spFromItems: !spN && !!spEst, waves: r.waves, usd: spEst && priceEst ? Math.round((spEst * priceEst) / 10) * 10 : null };
  r.progress = r.key === current.key && current.spTotal ? current.spDone / current.spTotal : null;
}

// ---- the weekly limit and the forecast (owner, 2026-12-06: from the weekly limit, not from the pace) ----
const recTo = cost.recordedUntil ? Date.parse(cost.recordedUntil) : +now;
// a reading after the end of the #180 ledger would count only part of the money spent before it
const cap = L.limitCapacity(sessions, snaps.filter((x) => Date.parse(x.at) <= recTo));
const usedRec = L.usdBetween(sessions, +lastReset, recTo);
const rate = cost.usdPerDay7 / DAY;
const usedEst = usedRec + rate * Math.max(0, +now - Math.max(recTo, +lastReset));
const exhaustAt = cap && usedEst < cap ? +now + (cap - usedEst) / rate : cap ? +now : null;
const wkPrice = spend.weeks.filter((w) => !w.current && w.perSp).slice(1).map((w) => w.perSp).sort((x, y) => x - y);
const medP = wkPrice.length ? wkPrice[Math.floor(wkPrice.length / 2)] : null;
const lo = priceEst && medP ? priceEst * (wkPrice[0] / medP) : priceEst, hi = priceEst && medP ? priceEst * (wkPrice.at(-1) / medP) : priceEst;
const ahead = releases.filter((r) => r.status !== 'done' && r.key !== 'poc').map((r) => ({ key: r.key, n: r.n, name: r.name, status: r.status,
  sp: r.key === current.key ? current.spTotal - current.spDone : r.est.sp, unknown: r.key !== current.key && r.est.sp == null }));
const fc = L.limitForecast(ahead, { cap, left: Math.max(0, (cap ?? 0) - usedEst), price: priceEst, lo, hi, nextReset: reset });
const weeksUse = spend.weeks.map((w) => { const u = split.filter((d) => `${d.day}T12:00:00Z` >= w.start && `${d.day}T12:00:00Z` < w.end).reduce((a, d) => a + d.total, 0);
  return { start: w.start, end: w.end, current: w.current, usd: u, pct: cap ? u / cap : null, partial: w.partial, sp: w.sp }; });
const limitBox = { cap, pctRec: cap ? usedRec / cap : null, pctEst: cap ? usedEst / cap : null, usedRec, usedEst, recordedUntil: cost.recordedUntil,
  snapshot: limit, snapshots: snaps.length, exhaustAt: exhaustAt && new Date(exhaustAt).toISOString(), nextReset: new Date(reset).toISOString(),
  idleDays: exhaustAt && exhaustAt < reset ? (reset - exhaustAt) / DAY : 0, perDay: cost.usdPerDay7,
  price: { mid: priceEst, lo, hi }, spPerWeek: cap && priceEst ? { mid: cap / priceEst, lo: cap / hi, hi: cap / lo } : null,
  forecast: fc.map((r) => ({ ...r, eta: r.eta && { early: new Date(r.eta.early).toISOString(), mid: new Date(r.eta.mid).toISOString(), late: new Date(r.eta.late).toISOString(), weeks: r.eta.weeks } })),
  weeks: weeksUse };

// ---- what an answer unblocks ----
const openPlan = waveRows.filter((r) => !r.closed && !r.file.startsWith('poc-'));
for (const q of questions) {
  q.impact = L.questionImpact(q, openPlan, releases);
  if (q.impact.release === current.key) q.impact.sp = current.spTotal - current.spDone; // what is left of the release in work
}
questions.sort((a, b) => (a.blocking === b.blocking ? 0 : a.blocking ? -1 : 1) || (a.impact.kind === 'rows' ? 0 : 1) - (b.impact.kind === 'rows' ? 0 : 1)
  || KEYS.indexOf(a.release) - KEYS.indexOf(b.release) || b.impact.sp - a.impact.sp || (b.days ?? 0) - (a.days ?? 0));

// ---- what each release cost so far ----
const relOfPr = (p) => { const k = L.planRowOf(p.body); return k ? waveRows.find((w) => `${w.file} ${w.row}` === k)?.rel ?? null : null; };
const relSpent = L.releaseSpend(split.filter((d) => d.priced), merged, relOfPr);
for (const r of releases) r.spent = relSpent[r.key] ? Math.round(relSpent[r.key]) : null;

// ---- since the owner's last visit: the page compares with what it saw then ----
const recent = merged.filter((p) => now - new Date(p.merged_at) <= 10 * DAY).map((p) => ({ n: p.number, t: p.title.slice(0, 90), at: p.merged_at, cat: p.cat, sp: p.spFact,
  row: L.planRowOf(p.body), rel: relOfPr(p) }));

// ---- quality ----
const recentRecs = prRecs.filter((r) => now - new Date(r.at) <= 14 * DAY && Number.isInteger(r.rounds));
const quality = {
  rounds: { n: recentRecs.length, one: recentRecs.filter((r) => r.rounds <= 1).length, two: recentRecs.filter((r) => r.rounds === 2).length, more: recentRecs.filter((r) => r.rounds > 2).length },
  bugsOpen: bugs.filter((b) => !b.closed).length,
  weeks: spend.weeks.map((w) => ({ start: w.start, current: w.current, opened: bugs.filter((b) => b.opened >= w.start && b.opened < w.end).length,
    closed: bugs.filter((b) => b.closed && b.closed >= w.start && b.closed < w.end).length, fixShare: w.sp ? w.spF.fix / w.sp : 0 })),
};
// ---- data quality ----
const lastWeek = sessions.filter((x) => now - x.start <= 7 * DAY);
const recent14 = merged.filter((p) => now - new Date(p.merged_at) <= 14 * DAY);
const dataq = { ledgerLagH: (+now - recTo) / 36e5, gaps7: lastWeek.filter((x) => x.usd == null).length, sessions7: lastWeek.length,
  snapshotAgeD: (+now - Date.parse(limit.at)) / DAY, snapshots: snaps.length,
  kindExplicit: { n: recent14.filter((p) => /^[ \t]*(?:[-*][ \t]*)?Вид роботи:/mu.test(p.body)).length, of: recent14.length } };

// ---- focus: what only the owner can unblock, most urgent first ----
const LOG = 'docs/decisions/log';
const logs = readdirSync(LOG).filter((f) => f.endsWith('.md')).map((f) => ({ file: f, md: R(join(LOG, f)) }));
const logged = L.ownerLogAnswers(logs.filter((x) => x.md.includes('**Схвалено')));
const prsOf = (file) => [...new Set([...sh('git', ['log', '--format=%s', '--', file]).matchAll(/#\d+/gu), ...R(file).matchAll(/#\d+/gu)].map((m) => m[0]))];
const decAll = logs.flatMap((x) => L.unapprovedDecisions(x.md).map((d) => ({ ...d, file: x.file })));
const decisions = { total: decAll.length, since: decAll.map((d) => d.date).sort()[0] ?? null,
  files: logs.filter((x) => now - Date.parse(x.file.slice(0, 10)) <= 7 * DAY).map((x) => ({ file: x.file, date: x.file.slice(0, 10),
    title: (x.md.match(/^# (.+)$/mu)?.[1] ?? x.file).replace(/^Рішення \d{4}-\d{2}-\d{2}:\s*/u, ''), items: L.unapprovedDecisions(x.md).map((d) => ({ who: d.who, w: d.w, text: d.text.slice(0, 700) })) }))
    .filter((x) => x.items.length).sort((a, b) => b.date.localeCompare(a.date) || a.file.localeCompare(b.file)) };
const focus = [];
const qLinks = (qs) => qs.map((q) => q.id);
if (runway.ownerRows.length) {
  for (const file of [...new Set(runway.ownerRows.map((r) => r.file))]) {
    const rows = runway.ownerRows.filter((r) => r.file === file), sp = rows.reduce((a, r) => a + r.sp, 0);
    focus.push({ kind: 'wave', file, title: `Питання в плані ${file.replace(/\.md$/, '').replace('wave-', 'хвилі ')}`,
      note: `Від них залежать ${sp} SP: рядки ${rows.map((r) => r.row).join(', ')}. Саме вони визначають, коли агенти зупиняться.`,
      questions: L.waveQuestions(R(join('docs/plans', file))).map((q) => ({ ...q, logged: L.findLoggedAnswer(logged, { prs: prsOf(join('docs/plans', file)), title: q.title }) })), href: `https://github.com/${REPO}/blob/main/docs/plans/${file}` });
  }
}
const soonKeys = releases.filter((r) => ['active', 'closing', 'preparing'].includes(r.status)).slice(0, 3).map((r) => r.key);
const soon = questions.filter((q) => q.blocking && soonKeys.includes(q.release));
if (soon.length) focus.push({ kind: 'qs', title: `${soon.length} блокуючих питань найближчих релізів (${[...new Set(soon.map((q) => q.release))].join(', ')})`, qs: qLinks(soon),
  note: `Без відповіді пункти не входять у хвилю. Найдовше чекає ${Math.max(...soon.map((q) => q.days ?? 0))} дн.` });
for (const r of releases.filter((x) => x.phases.prep.cardPending)) {
  const file = `docs/plans/release-${r.key}.md`;
  focus.push({ kind: 'card', key: r.key, name: r.name, title: `Затвердити картку релізу «${r.name}»`, note: `Без неї не почнеться приймання і тег release-${r.key}.`,
    scenarios: existsSync(file) ? L.acceptanceScenarios(R(file)).length : 0, logged: logged.find((a) => /картк/u.test(a.title) && a.title.includes(r.name)) ?? null, href: `https://github.com/${REPO}/blob/main/${file}` });
}
const own = actions.filter((a) => a.owner);
if (own.length && !pocTag) focus.push({ kind: 'poc', title: `Закрити PoC: умов виходу на вас — ${own.length}`, items: own.map((a) => ({ cond: a.cond, what: a.what })),
  scenarios: existsSync('docs/plans/release-poc.md') ? L.acceptanceScenarios(R('docs/plans/release-poc.md')) : [],
  href: `https://github.com/${REPO}/blob/main/docs/plans/release-poc.md` });
const rest = questions.filter((q) => !soon.includes(q));
if (rest.length) focus.push({ kind: 'rest', title: `Ще ${rest.filter((q) => q.blocking).length} блокуючих питань пізніших релізів і ${rest.filter((q) => !q.blocking).length} уточнюючих`,
  note: 'Не горять: потрібні до старту чи випуску своїх релізів.' });

// ---- risks and cloud ----
const s2 = block('defects').filter((l) => /^\| S[12] \|/.test(l)).map(L.cells).map((c) => ({ sev: c[0], issue: c[1], days: Number(c[2]), title: c[3] }));
const risks = { defects: block('defects').find((l) => /^Відкритих:/u.test(l)) ?? '', s2, debt: block('tech-debt').find((l) => /^Відкрито:/u.test(l)) ?? '',
  debtDelta: block('tech-debt').find((l) => /^Зміна за тиждень/u.test(l)) ?? '', stale: openPrs.filter((p) => p.hours >= 12).sort((a, b) => b.hours - a.hours), openPrs: openPrs.length };
const cloudRel = releases.find((r) => r.key === 'cloud');
const cloud = cloudRel && { status: tags.has('release-cloud') ? 'deployed' : 'not-deployed', release: { n: cloudRel.n, name: cloudRel.name, scope: cloudRel.scope, items: cloudRel.items },
  infraReady: existsSync('infra/start/server.tf'), qStart: questions.filter((q) => q.release === 'cloud' && q.type === 'Р').map((q) => q.id),
  qTag: questions.filter((q) => q.release === 'cloud' && q.type === 'В').map((q) => q.id) };

// ---- scope moved this week: requirement items per release now and 7 days ago (req-check on an old checkout) ----
const scope = (() => {
  const tmp = mkdtempSync(join(tmpdir(), 'dash-scope-')), old = sh('git', ['rev-list', '-1', `--before=${new Date(+now - 7 * DAY).toISOString()}`, 'HEAD']).trim();
  try {
    sh('git', ['worktree', 'add', '--detach', join(tmp, 'old'), old]);
    const cov = (root, out) => { execFileSync('node', ['tools/req-check/index.mjs', ...(root ? ['--root', root] : []), '--coverage-json', out], { stdio: 'ignore', maxBuffer: 256 << 20 }); return JSON.parse(R(out)); };
    const a = cov(join(tmp, 'old'), join(tmp, 'a.json')), b = cov(null, join(tmp, 'b.json'));
    const feats = (fa, fb) => { const m = new Map(fa.map((f) => [f.id, f.items.total])); return fb.map((f) => ({ id: f.id, title: f.title, was: m.get(f.id) ?? 0, now: f.items.total })).filter((f) => f.was !== f.now).sort((x, y) => Math.abs(y.now - y.was) - Math.abs(x.now - x.was)).slice(0, 8); };
    return { since: sh('git', ['log', '-1', '--format=%cI', old]).trim(), releases: b.releases.map((r) => ({ release: r.release, was: a.releases.find((x) => x.release === r.release)?.items.total ?? 0, now: r.items.total })),
      poc: feats(a.features, b.features), next: a.next?.key === b.next?.key ? { name: b.next.slice, features: feats(a.next.features, b.next.features) } : null };
  } catch (e) { return { error: String(e.message).split('\n')[0] }; }
  finally { try { sh('git', ['worktree', 'remove', '--force', join(tmp, 'old')]); } catch { /* already gone */ } rmSync(tmp, { recursive: true, force: true }); }
})();
// ---- what is new in the product: screenshots committed in docs/validation/screenshots this week ----
const shots = sh('git', ['log', `--since=${new Date(+now - 7 * DAY).toISOString()}`, '--diff-filter=AM', '--name-only', '--format=@%cI%x09%s', '--', 'docs/validation/screenshots'])
  .split('\n@').map((b) => b.replace(/^@/u, '').trim()).filter(Boolean).map((b) => { const [head, ...files] = b.split('\n').filter(Boolean); const [at, subject] = head.split('\t');
    return { at, subject, pr: subject.match(/\(#(\d+)\)\s*$/u)?.[1] ?? null, files: files.filter((f) => existsSync(f)) }; }).filter((x) => x.files.length);
// ---- forecast history: one point a day, carried over from the previous state.json (--prev) ----
let prev = null;
try { prev = args.prev && existsSync(args.prev) ? JSON.parse(R(args.prev)) : null; } catch { /* a damaged published file: start the history again */ }
const today = now.toISOString().slice(0, 10);
const fcHistory = [...L.cleanFcHistory(prev?.fcHistory, KEYS).filter((h) => h.date !== today),
  { date: today, rel: Object.fromEntries(limitBox.forecast.filter((r) => r.eta).map((r) => [r.key, r.eta.mid.slice(0, 10)])) }].slice(-120);
writeFileSync(args.out, `${JSON.stringify({ schema: 1, asOf: now.toISOString(), sha, repo: REPO, focus, runway, questions, actions, pocTag, current, releases,
  relPrice: { priceEst, days: estDays.map((x) => x.d.day), factVsEst: accuracy.est ? accuracy.fact / accuracy.est : null, accRatio }, cost, risks,
  pace: { sp7, spFact7, merged7 }, cloud, spend, limit: limitBox, recent, quality, dataq, decisions, answers, shots, fcHistory, stuck, waste, estimates, scope })}\n`);
console.log(`state.json: ${questions.length} questions, ${merged.length} merged PRs, ${sessions.length} sessions, current release ${current.key}`);
