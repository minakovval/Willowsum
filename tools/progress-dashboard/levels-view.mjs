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
  prs: (list) => `PR ${list.map((n) => `#${n}`).join(', ')}`,
  notUpdated: (at) => `дані не оновлено з ${at ?? 'невідомо коли'}`,
  updated: (at) => `оновлено ${at}`,
};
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
    mark: b.of > 0 ? STR.partial(b.have ?? 0, b.of) : null, partial: b.of > 0 && (b.have ?? 0) < b.of,
    // D4: a missing fact reads «немає даних», never 0 or a dash; details are plain lines under the row.
    noData: b.value === null || b.value === undefined,
    details: [b.state, b.spread, ...(Array.isArray(b.parts) ? b.parts : []), Array.isArray(b.prs) && b.prs.length ? STR.prs(b.prs) : null].filter((x) => typeof x === 'string' && x) }));
  const state = !rows.length ? 'empty' : rows.some((r) => r.partial) ? 'partial' : 'ok';
  return { state, rows, banners, updated: shortAt(file.builtAt) };
}
