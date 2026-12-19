// «Дашборд розробки» D7 (docs/plans/release-dev-dashboard.md, «Чинні 18 блоків»): the blocks of the current page that have no
// own row in D2…D6 and move by the table: «Аркуш перегляду партії» and «Що нового в продукті» go to «Розбір» (Q-084, блок В),
// «Хмара» becomes one line among the releases (В3). Pure functions of state.json; a build-time module, the page does not import it.
// A fact the state does not have is `value: null` with state NO_DATA, never 0. Only numbers and fixed titles leave this code (П8).
import { NO_DATA } from './levels-lib.mjs';

const ok = (v) => typeof v === 'number' && Number.isFinite(v);
const block = (id, title, question, href, o) => ({ id, title, question, owner: 'власник', href, ...o });
const nodata = (id, title, question, href, unit) => block(id, title, question, href, { value: null, unit, state: NO_DATA });

/** → the line «Хмара» of the releases: «не розгорнуто, через N релізів», or «розгорнуто»; no cloud release in the state → no data. */
export function cloudBlock(state) {
  const T = 'Хмара', Q = 'Релізи: стан і прогноз', c = state?.cloud;
  const n = c?.release?.n;
  if (!c || !ok(n)) return nodata('d28-cloud', T, Q, '#week', 'релізів');
  if (c.status === 'deployed') return block('d28-cloud', T, Q, '#week', { value: 0, unit: 'релізів до розгортання', state: 'розгорнуто', owner: 'розробка' });
  const cur = (Array.isArray(state.releases) ? state.releases : []).find((r) => r && r.key === state.current?.key);
  if (!ok(cur?.n)) return { ...nodata('d28-cloud', T, Q, '#week', 'релізів'), parts: ['не розгорнуто'], owner: 'розробка' };
  const left = Math.max(0, n - cur.n);
  return block('d28-cloud', T, Q, '#week', { value: left, unit: 'релізів до розгортання', state: 'не розгорнуто', owner: 'розробка', parts: [`не розгорнуто, через ${left} релізів`] });
}

/** → the blocks of «Розбір» that lead to the owner's batch sheet and to the product news (the owner page keeps the buttons, Д-17). */
export function reviewBlocks(state) {
  const open = state?.batch?.counts?.open, shots = state?.shots;
  return [
    ok(open) ? block('d7-batch', 'Аркуш перегляду партії', 'Що в партії чекає вашого «ОК»?', 'owner.html#batch', { value: open, unit: 'пунктів чекають «ОК»' })
      : nodata('d7-batch', 'Аркуш перегляду партії', 'Що в партії чекає вашого «ОК»?', 'owner.html#batch', 'пунктів чекають «ОК»'),
    Array.isArray(shots) ? block('d7-news', 'Що нового в продукті', 'Що змінилося в продукті за тиждень?', 'owner.html#news', { value: shots.length, unit: 'оновлень за тиждень' })
      : nodata('d7-news', 'Що нового в продукті', 'Що змінилося в продукті за тиждень?', 'owner.html#news', 'оновлень за тиждень'),
  ];
}
