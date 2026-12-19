import { buildHash, filterPrs, parseHash, recordsLink, NO_DATA } from './levels-lib.mjs';
// What the new page draws (Д-53: no arithmetic on data beyond choosing a state). Pure, so it is tested in node.
// Д-52: Ukrainian strings; the terms are the same as in the data cards.
export const STR = {
  levels: { today: 'Сьогодні', week: 'Тиждень', review: 'Розбір' },
  empty: 'Блоки цього рівня ще не додано.',
  nothing: 'Відхилень немає.',
  missing: 'Дані рівня недоступні.',
  partial: (have, of) => `є для ${have} із ${of}`,
  stale: (id, age) => `джерело «${id}» старіше за поріг (${age === null ? 'час невідомий' : `${age} хв`})`,
  noData: 'немає даних',
  norm: 'у нормі',
  prs: (list) => `PR ${list.map((n) => `#${n}`).join(', ')}`,
  notUpdated: (at) => `дані не оновлено з ${at ?? 'невідомо коли'}`,
  updated: (at) => `оновлено ${at}`,
  periods: { day: 'День', week: 'Тиждень' },
  d5: { threshold: (t) => `поріг ${String(t).replace('.', ',')}`, over: 'вище порога', ok: 'у межах порога' },
  res: {
    where: 'Куди пішли ресурси?', undistributed: 'не розподілено', few: 'мало даних', prs: (n) => `PR: ${n}`,
    limitTitle: 'Чи тримаємо межу на процес?', processShare: 'Частка групи «Процес розробки»', limit: (v) => `поріг ${fmtPct(v)}`,
    over: 'вище порога', ok: 'у межах', micro: 'Мікрореліз dev-analytics і dev-dashboard (поза межею)', coord: 'Координація без PR',
    leadTitle: 'Скільки коштує ведучий?', byPr: 'За PR', byCause: 'За причинами', byDir: 'За напрямами', compactions: 'Стискань контексту', restarts: 'Перезапусків', unknown: 'невідомо',
    days: 'За днями', noData: 'Дані про ресурси недоступні.', total: 'Разом',
  },
};
const fmtNum = (n) => String(n).replace('.', ',');
export const fmtPct = (v) => `${fmtNum(Math.round(v * 10) / 10)} %`;
export function fmtTokens(n) {
  const a = Math.abs(n);
  if (a >= 1e9) return `${fmtNum(Math.round(n / 1e8) / 10)} млрд`;
  if (a >= 1e6) return `${fmtNum(Math.round(n / 1e5) / 10)} млн`;
  if (a >= 1e3) return `${fmtNum(Math.round(n / 100) / 10)} тис.`;
  return String(n);
}
const fmtUsd = (x) => `≈ $${fmtNum(x.toFixed(2))}`;
const num = (tokens, usd, share) => `${fmtTokens(tokens)} · ${fmtPct(share)} · ${fmtUsd(usd)}`;

// D3 (Д-20, Д-22, Д-30, Д-35): the rows of the «Тиждень» resource part for one period; strings only, no arithmetic on data.
// → { periods: [{ id, label, on }], rows: [{ cls: 'head' | 'group' | 'dir' | 'row', title, value, mark }] }
export function resourcesView(res, periodId) {
  if (!res || !Array.isArray(res.periods) || !res.periods.length) return { periods: [], rows: [], missing: STR.res.noData };
  const p = res.periods.find((x) => x.id === periodId) ?? res.periods[res.periods.length - 1];
  const R = STR.res, rows = [];
  const row = (cls, title, value = '', mark = null, link = null) => rows.push({ cls, title, value, mark, link });
  row('head', `${R.where} ${p.from === p.to ? p.from : `${p.from} — ${p.to}`}`, `${R.total}: ${fmtTokens(p.tokens)} · ${fmtUsd(p.usd)}`);
  for (const g of p.groups) {
    row('group', g.name, num(g.tokens, g.usd, g.share));
    for (const d of g.directions) row('dir', d.name, num(d.tokens, d.usd, d.share), d.fewData ? `${R.few} (${R.prs(d.prs)})` : R.prs(d.prs));
  }
  row('group', R.undistributed, `${fmtTokens(p.undistributed.tokens)} · ${fmtPct(p.undistributed.share)} · ${fmtUsd(p.undistributed.usd)}`);
  const pr = p.process;
  row('head', R.limitTitle, `${fmtPct(pr.share)} (${R.limit(pr.limit)}) · ${pr.over ? R.over : R.ok}`, R.processShare);
  row('row', R.micro, `${fmtTokens(pr.microTokens)} · ${fmtPct(pr.microShare)}`);
  row('row', R.coord, `${fmtTokens(pr.coordTokens)} · ${fmtPct(pr.coordShare)}`);
  if (p.id === 'week') for (const d of pr.days) row('dir', d.date, `${fmtPct(d.share)} · ${d.over ? R.over : R.ok}`, `${R.days}: ${fmtTokens(d.processTokens)} із ${fmtTokens(d.tokens)}`);
  const l = p.lead;
  row('head', R.leadTitle, `${fmtTokens(l.tokens)} · ${fmtPct(l.share)} · ${fmtUsd(l.usd)}`, null, recordsLink({ lead: true })); // Д-46
  for (const [title, list] of [[R.byPr, l.byPr], [R.byCause, l.byCause], [R.byDir, l.byDirection]]) {
    row('group', title);
    for (const x of list) row('dir', x.name, `${fmtTokens(x.tokens)} · ${fmtPct(x.share)}`);
  }
  row('row', R.compactions, l.compactions ?? R.unknown);
  row('row', R.restarts, l.restarts ?? R.unknown);
  return { periods: res.periods.map((x) => ({ id: x.id, label: STR.periods[x.id] ?? x.id, on: x.id === p.id })), rows, missing: null };
}
// D5 (Д-26, Д-33): the chart of an indicator by weeks with the marks of the changes; coordinates are made here (Д-53), the page only draws.
// `series`: numbers or null per week; a mark is "<week index> <date> <kind>". → { line: 'x,y x,y …', marks: [{ x, label }] } or null.
export function chartView(b, w = 200, h = 40) {
  const s = b && Array.isArray(b.series) ? b.series : [];
  if (s.length < 2 || !s.some((x) => typeof x === 'number')) return null;
  const top = Math.max(...s.filter((x) => typeof x === 'number'), 1), step = w / (s.length - 1);
  const pt = (i, x) => `${Math.round(i * step * 10) / 10},${Math.round((h - (x / top) * h) * 10) / 10}`;
  const marks = (Array.isArray(b.marks) ? b.marks : []).map((m) => /^(\d+) (\d{4}-\d{2}-\d{2}) (.+)$/u.exec(String(m))).filter((m) => m && +m[1] < s.length)
    .map((m) => ({ x: Math.round(+m[1] * step * 10) / 10, label: `${m[3]} ${m[2]}` }));
  return { line: s.map((x, i) => (typeof x === 'number' ? pt(i, x) : null)).filter(Boolean).join(' '), marks, w, h };
}
const shortAt = (iso) => (iso ? String(iso).replace('T', ' ').slice(0, 16) + ' UTC' : null);

// → { state: 'missing' | 'empty' | 'partial' | 'ok', rows, banners, updated }
export function viewModel(level, file, meta, now) {
  const banners = [];
  const m = meta && typeof meta === 'object' ? meta : null;
  if (!m) banners.push(STR.notUpdated(null));
  else {
    const age = (+now - Date.parse(m.builtAt ?? '')) / 6e4;
    if (m.ok === false || !(age <= m.pageMaxAgeMin)) banners.push(STR.notUpdated(shortAt(m.ok === false ? m.lastGoodAt : m.builtAt)));
    for (const s of Array.isArray(m.sources) ? m.sources : []) if (s.stale) banners.push(STR.stale(s.id, s.ageMin));
  }
  if (!file || !Array.isArray(file.blocks)) return { state: 'missing', rows: [], banners, updated: null };
  const rows = file.blocks.map((b) => ({ title: String(b.title ?? b.id ?? ''), value: b.value ?? null, unit: b.unit ?? '',
    link: recordsLink(b), // Д-46: one press to the records the number is made of
    href: typeof b.href === 'string' && /^[\w.-]+\.html#[\w-]+$/u.test(b.href) ? b.href : null,
    mark: b.of > 0 ? STR.partial(b.have ?? 0, b.of) : null, partial: b.of > 0 && (b.have ?? 0) < b.of,
    // D4: a missing fact reads «немає даних», never 0 or a dash; details are plain lines under the row.
    noData: b.value === null || b.value === undefined,
    norm: b.state === STR.norm,
    // D5 (Д-32): the threshold is always shown, an exceeded one is marked; Д-26/Д-33: a chart with the change marks.
    over: b.over === true, thresholdText: b.threshold === null || b.threshold === undefined ? null : STR.d5.threshold(b.threshold), chart: chartView(b),
    details: [b.state, b.spread, ...(Array.isArray(b.parts) ? b.parts : []), Array.isArray(b.prs) && b.prs.length ? STR.prs(b.prs) : null].filter((x) => typeof x === 'string' && x) }));
  // Д-16: on «Сьогодні» a block in the norm is one line: its details are not drawn.
  if (level === 'today') for (const r of rows) if (r.norm) r.details = [];
  const state = !rows.length && !file.resources && !file.breakdown ? 'empty' : rows.some((r) => r.partial) ? 'partial' : 'ok';
  return { state, rows, banners, updated: shortAt(file.builtAt) };
}

// ---------- D6: «Розбір» (Д-40…Д-47); strings only, no arithmetic on data ----------
export const BD = {
  tabs: { directions: 'Напрями', prs: 'Перелік PR', lead: 'День ведучого', session: 'Сесії', indicator: 'Показники', pr: 'PR' },
  missing: 'Дані розбору недоступні.', none: 'Записів немає.', back: 'До переліку',
  filters: { group: 'Група', dir: 'Напрям', work: 'Вид роботи', period: 'Період', round2: 'Лише друге коло', all: 'Усі', week: 'Тиждень', whole: 'Увесь період' },
  cols: { pr: 'PR', date: 'Дата', tokens: 'Токени', lines: 'Рядки', ciMin: 'CI, хв', rounds: 'Кола' },
  roles: { a: 'автор', r: 'рецензія', s: 'безпека', f: 'виправлення', c: 'підтвердження' },
  archive: (n) => `архів журналів: запис pr-${n}`, noArchive: 'архіву журналів немає (рев\'ю безпеки не архівується)',
  threshold: 'Поріг', definition: 'Визначення', formula: 'Формула', source: 'Джерело', history: 'Історія значень',
};
const nd = (v, f = (x) => String(x)) => (v === null || v === undefined ? NO_DATA : f(v));
const mins = (v) => nd(v, (x) => `${fmtNum(x)} хв`);
const tk = (v) => nd(v, fmtTokens);
const roleName = (r) => BD.roles[r] ?? r;
const parts = (list) => (Array.isArray(list) ? (list.length ? list.map((x) => `${x.name} ${fmtPct(x.share)}`).join(', ') : BD.none) : NO_DATA);

export function filterOptions(bd) {
  const u = (k) => [...new Set((bd?.prs ?? []).map((p) => p[k]).filter((x) => typeof x === 'string'))].sort((a, b) => a.localeCompare(b, 'uk'));
  return { group: u('group'), dir: u('dir'), work: u('work') };
}
// → { tabs: [{ id, label, href, on }], title, rows: [{ cls, title, value, mark, link }], missing }
export function breakdownView(bd, state) {
  const s = state?.level === 'review' ? state : parseHash('#review');
  const tabs = ['directions', 'prs', 'lead', 'session', 'indicator'].map((id) => ({ id, label: BD.tabs[id], href: buildHash({ level: 'review', view: id }), on: id === s.view || (id === 'prs' && s.view === 'pr') }));
  if (!bd || typeof bd !== 'object') return { tabs, title: BD.tabs[s.view], rows: [], missing: BD.missing };
  const rows = [], row = (cls, title, value = '', mark = null, link = null) => rows.push({ cls, title, value, mark, link });
  let title = BD.tabs[s.view] ?? BD.tabs.directions;
  const list = (items, each) => { if (!items.length) row('row', BD.none); else items.forEach(each); };
  if (s.view === 'directions') {
    const ds = (bd.directions ?? []).filter((d) => !s.dir || d.name === s.dir);
    list(ds, (d) => {
      row('group', d.name, `${tk(d.tokens)}`, d.group, buildHash({ level: 'review', view: 'prs', dir: d.name, period: 'all' }));
      row('dir', 'PR · кроки ведучого · сесії', `${tk(d.prTokens)} · ${tk(d.leadTokens)} · ${tk(d.sessionTokens)}`, `PR: ${d.prs.length}`);
      row('dir', 'За ролями', (d.roles ?? []).length ? d.roles.map((r) => `${roleName(r.role)} ${fmtTokens(r.tokens)}`).join(', ') : NO_DATA);
      row('dir', 'Час (медіана) · рядки', `${mins(d.durMedianMin)} · ${nd(d.lines)}`);
      row('dir', 'Якість: друге коло · переробка', `${nd(d.secondRound)} із ${d.qualityPrs} · ${nd(d.reworkShare, fmtPct)}`);
    });
  } else if (s.view === 'prs') {
    const f = filterPrs(bd.prs, s, bd.anchor);
    row('head', `${BD.tabs.prs}: ${f.length}`, `${BD.cols.tokens} · ${BD.cols.lines} · ${BD.cols.ciMin} · ${BD.cols.rounds}`);
    list(f, (p) => row('row', `#${p.pr} ${p.date ?? NO_DATA}`, `${tk(p.tokens)} · ${nd(p.lines)} · ${nd(p.ciMin)} · ${nd(p.rounds)}`, [p.dir ?? NO_DATA, p.work ?? NO_DATA].join(' · '), buildHash({ level: 'review', view: 'pr', pr: p.pr })));
  } else if (s.view === 'pr') {
    const p = (bd.prs ?? []).find((x) => x.pr === s.pr);
    title = `#${s.pr}`;
    if (!p) row('row', NO_DATA);
    else {
      row('head', `PR #${p.pr}`, `${p.date ?? NO_DATA}`, [p.dir, p.group, p.work].filter(Boolean).join(' · ') || NO_DATA, buildHash({ level: 'review', view: 'prs' }));
      row('group', 'Часова лінія');
      if (!p.timeline.length) row('dir', NO_DATA); for (const e of p.timeline) row('dir', e.kind, e.at.replace('T', ' ').slice(0, 16));
      row('dir', 'Синхронізації · конфлікти', `${nd(p.syncs)} · ${nd(p.conflicts)}`);
      row('group', 'Запуски за ролями (токени · тривалість)');
      if (p.roles === null) row('dir', NO_DATA); else for (const r of p.roles) row('dir', roleName(r.role), `${fmtTokens(r.tokens)} · ${mins(r.ms)}`, r.archive ? BD.archive(p.pr) : BD.noArchive);
      row('group', 'Кола і CI');
      row('dir', 'Кола · причина другого', `${nd(p.rounds)} · ${nd(p.round2)}`);
      row('dir', 'CI: запуски · хвилини', `${nd(p.ciRuns)} · ${nd(p.ciMin)}`);
      row('dir', 'Рецензії: зауваження', p.remarks ? p.remarks.map((r) => `${r.kind} ${r.count}`).join(', ') : NO_DATA);
      row('group', 'Розмір');
      row('dir', 'Рядки · SP', `${nd(p.lines)} · ${nd(p.sp)}`);
      for (const d of p.dirLines) row('dir', d.name, String(d.lines), null, buildHash({ level: 'review', view: 'directions', dir: d.name }));
    }
  } else if (s.view === 'lead') {
    const ds = (bd.leadDays ?? []).filter((d) => !s.day || d.date === s.day);
    list(ds, (d) => {
      row('group', d.date, tk(d.tokens));
      row('dir', 'За PR', parts(d.byPr)); row('dir', 'За причиною', parts(d.byCause)); row('dir', 'За напрямом', parts(d.byDirection));
      row('dir', 'Стискань · перезапусків · очікування', `${nd(d.compactions)} · ${nd(d.restarts)} · ${mins(d.waitMin)}`);
    });
  } else if (s.view === 'session') {
    list((bd.sessions ?? []).filter((x) => !s.session || x.id === s.session), (x) => {
      row('group', `${x.date} · ${x.name ?? NO_DATA}`, tk(x.tokens), x.id);
      row('dir', 'Напрям', parts(x.directions));
      row('dir', 'Пов\'язані PR', x.prs.length ? x.prs.map((n) => `#${n}`).join(', ') : NO_DATA, null, x.prs.length ? buildHash({ level: 'review', view: 'prs', ids: x.prs, period: 'all' }) : null);
    });
  } else {
    list((bd.indicators ?? []).filter((x) => !s.indicator || x.id === s.indicator), (x) => {
      row('group', x.name, `${BD.threshold}: ${nd(x.threshold)}`, x.id);
      row('dir', BD.definition, nd(x.definition)); row('dir', BD.formula, nd(x.formula)); row('dir', BD.source, nd(x.source));
      row('dir', BD.history, x.history ? x.history.map((h) => `${h.date}: ${h.value}`).join('; ') : NO_DATA);
    });
  }
  return { tabs, title, rows, missing: null };
}
