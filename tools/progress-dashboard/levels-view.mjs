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
  const row = (cls, title, value = '', mark = null) => rows.push({ cls, title, value, mark });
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
  row('head', R.leadTitle, `${fmtTokens(l.tokens)} · ${fmtPct(l.share)} · ${fmtUsd(l.usd)}`);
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
  const state = !rows.length && !file.resources ? 'empty' : rows.some((r) => r.partial) ? 'partial' : 'ok';
  return { state, rows, banners, updated: shortAt(file.builtAt) };
}
