// Створено: 2026-12-12
// The migration map «slice → plan release key» (owner decision 2026-12-12, PRC-02: the old slices PoC v2, MVP, v1-mobile,
// v1, v2 are renamed to the release keys of docs/plans/releases.md). Data: docs/requirements/release-map.json.
//   slices  decided slices, «ID@old value»: key (the format of migrate-releases.mjs --map)
//   items   decided items of a slice that go to another key than the slice («NFR-01@MVP FR1»: cloud); the key «до-розбору»
//           is the row «До розбору» of the plan
//   open    slices whose key the plan does not decide: «ID@old value»: a note (not a decision, a question to the owner)
// A slice with no entry is `poc` when its release is PoC, itself when its release is already a plan key, else open.
// This module only reads and validates; it never changes a requirement. No I/O except `loadReleaseMap`.
import fs from 'node:fs';
import path from 'node:path';
import { itemsOfSlice } from './items.mjs';
import { readReleasePlan } from './release-plan.mjs';

export const RELEASE_MAP_PATH = 'docs/requirements/release-map.json';
export const TO_REVIEW = 'до-розбору';
const SLICE_RE = /^([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)@(PoC v2|v1-mobile|MVP|v1|v2)$/u;
const ITEM_RE = /^([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)@(PoC v2|v1-mobile|MVP|v1|v2) ((?:FR|AC|EC) \d+)$/u;
const FIELDS = ['$comment', 'slices', 'items', 'open'];

/** The map under `root`; null when the file is absent. */
export function loadReleaseMap(root) {
  const p = path.resolve(root, RELEASE_MAP_PATH);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error(`${RELEASE_MAP_PATH}: ${e.message}`);
  }
}

/** The part of a slice id before «@» is the requirement; the old value is `release` (MVP and «Сейф» are one slice). */
const sliceKey = (s) => `${s.id}@${s.release === 'Сейф' ? 'MVP' : s.release}`;

/**
 * Problems of the map against the plan keys and the model: unknown field, key not in the plan, entry for a slice or
 * item that does not exist, a slice both decided and open, a PoC slice mapped elsewhere, a requirement whose decided
 * slices share a key or go against the plan order. Returns strings (empty = valid).
 */
export function validateReleaseMap(map, planKeys, model) {
  const bad = [];
  if (!map || typeof map !== 'object' || Array.isArray(map)) return [`${RELEASE_MAP_PATH}: must be a JSON object`];
  for (const f of Object.keys(map)) if (!FIELDS.includes(f)) bad.push(`unknown field «${f}» (only ${FIELDS.join(', ')})`);
  const have = new Set([...model.slices.values()].map(sliceKey));
  const itemsOfKey = new Map();
  for (const s of model.slices.values()) {
    const k = sliceKey(s);
    itemsOfKey.set(k, new Set([...(itemsOfKey.get(k) ?? []), ...itemsOfSlice(s).map((it) => `${it.kind} ${it.n}`)]));
  }
  // After migrate-releases --write the slices carry plan keys and the old labels of the map are gone: an entry
  // «ID@old»: key is then true when the requirement has a slice that already carries that key. Only for a requirement
  // with no old value left: before (or without, under --modules) its migration the old label must still name a slice.
  const unmigrated = new Set([...model.slices.values()].filter((s) => s.release !== 'PoC' && !planKeys.includes(s.release)).map((s) => s.id));
  const keyed = new Set([...model.slices.values()].filter((s) => planKeys.includes(s.release) && !unmigrated.has(s.id)).map((s) => `${s.id}@${s.release}`));
  const slices = map.slices ?? {};
  const open = map.open ?? {};
  for (const [s, key] of Object.entries(slices)) {
    if (!SLICE_RE.test(s)) bad.push(`slices «${s}»: not «<ID>@<old value>»`);
    else if (!have.has(s) && !keyed.has(`${s.split('@')[0]}@${key}`)) bad.push(`slices «${s}»: no such slice`);
    if (!planKeys.includes(key)) bad.push(`slices «${s}»: key «${key}» is not in the plan`);
    if (s in open) bad.push(`«${s}» is both decided and open`);
  }
  for (const [s, note] of Object.entries(open)) {
    if (!SLICE_RE.test(s)) bad.push(`open «${s}»: not «<ID>@<old value>»`);
    else if (!have.has(s)) bad.push(`open «${s}»: no such slice`);
    if (typeof note !== 'string' || !note.trim()) bad.push(`open «${s}»: the note is empty`);
  }
  for (const [i, key] of Object.entries(map.items ?? {})) {
    const m = ITEM_RE.exec(i);
    if (!m) bad.push(`items «${i}»: not «<ID>@<old value> FR|AC|EC n»`);
    else if (!have.has(`${m[1]}@${m[2]}`)) bad.push(`items «${i}»: no such slice`);
    else if (!itemsOfKey.get(`${m[1]}@${m[2]}`).has(m[3])) bad.push(`items «${i}»: the slice ${m[1]}@${m[2]} has no item «${m[3]}»`);
    if (key !== TO_REVIEW && !planKeys.includes(key)) bad.push(`items «${i}»: key «${key}» is not in the plan`);
  }
  // Per requirement, decided slices in build order: distinct keys, plan order (poc and keys already in the tree count).
  const byId = new Map();
  for (const s of model.slices.values()) {
    const key = keyOfSlice(map, s, planKeys);
    if (!key.key) continue;
    byId.set(s.id, [...(byId.get(s.id) ?? []), { sid: s.sid, key: key.key }]);
  }
  for (const [id, list] of byId) {
    for (let i = 1; i < list.length; i++) {
      const a = planKeys.indexOf(list[i - 1].key);
      const b = planKeys.indexOf(list[i].key);
      if (a >= 0 && b >= 0 && b <= a) bad.push(`${id}: ${list[i - 1].sid} → ${list[i - 1].key} and ${list[i].sid} → ${list[i].key} are not in plan order with distinct keys`);
    }
  }
  return bad;
}

/**
 * The plan release of a model slice: `{key, status}`; status `poc` (PoC slice), `tree` (the slice already carries a plan
 * key), `decided` (the map), or `open` (key null; `note` from the map when there is one).
 */
export function keyOfSlice(map, slice, planKeys) {
  if (slice.release === 'PoC') return { key: 'poc', status: 'poc' };
  if (planKeys.includes(slice.release)) return { key: slice.release, status: 'tree' };
  const k = sliceKey(slice);
  const key = map?.slices?.[k];
  if (key) return { key, status: 'decided' };
  return { key: null, status: 'open', note: map?.open?.[k] ?? null };
}

/** The plan keys under `root`, or [] when it has no plan (fixture roots). */
export function planKeysOf(root) {
  try {
    return readReleasePlan(root);
  } catch {
    return [];
  }
}

/** «Реліз плану» text of a slice for `--show`: `accounts`, `poc`, or «не визначено (…)» with the note. */
export function describeKey(r) {
  if (r.key) return `${r.key}${r.status === 'decided' ? ' (карта міграції)' : ''}`;
  return `не визначено${r.note ? ` — ${r.note}` : ' (немає в карті міграції)'}`;
}

/** Markdown for `--release-map`: counts per old slice release and per status, the open slices by module, the items. */
export function renderReleaseMap(map, planKeys, model, problems) {
  const L = ['# Карта міграції зрізів на релізи', ''];
  const rows = new Map();
  const openByModule = new Map();
  for (const s of model.slices.values()) {
    const r = keyOfSlice(map, s, planKeys);
    const cell = `${s.release === 'Сейф' ? 'MVP' : s.release}`;
    const row = rows.get(cell) ?? { poc: 0, tree: 0, decided: 0, open: 0 };
    row[r.status]++;
    rows.set(cell, row);
    if (r.status === 'open') {
      const mod = s.id.split('-')[0];
      const o = openByModule.get(mod) ?? new Map();
      o.set(cell, (o.get(cell) ?? 0) + 1);
      openByModule.set(mod, o);
    }
  }
  L.push('| Зріз тепер | poc | вже ключ | вирішено картою | відкрито |', '| --- | ---: | ---: | ---: | ---: |');
  for (const [cell, r] of [...rows].sort()) L.push(`| ${cell} | ${r.poc} | ${r.tree} | ${r.decided} | ${r.open} |`);
  L.push('', '## Відкриті зрізи за модулями', '');
  if (!openByModule.size) L.push('Немає.');
  for (const [mod, o] of [...openByModule].sort()) L.push(`- ${mod}: ${[...o].sort().map(([c, n]) => `${c} ${n}`).join(', ')}`);
  const items = Object.entries(map?.items ?? {});
  L.push('', '## Пункти, що йдуть в інший реліз, ніж їхній зріз', '');
  L.push(items.length ? items.map(([i, k]) => `- ${i} → ${k}`).join('\n') : 'Немає.');
  L.push('', problems.length ? `## Помилки карти (${problems.length})\n\n${problems.map((p) => `- ${p}`).join('\n')}` : 'Помилок карти немає.', '');
  return L.join('\n');
}
