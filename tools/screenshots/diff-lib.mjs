/**
 * S1 part 2 (docs/plans/release-ui-base.md): the pure parts of the before/after step — validation of a manifest that comes from
 * an artifact (untrusted data), comparison of two manifests by shot id, the PR comment and the static before/after sheet.
 * No network, no files, no browser: `pr-diff.mjs` does the I/O, `approved.mjs` reuses the validation for the approved branch.
 */

export const COMMENT_MARKER = "<!-- willowsum-screenshots-diff -->";
export const ARTIFACT_NAME = "screenshots";
export const DIFF_ARTIFACT_NAME = "screenshots-diff";
/** The only files an artifact may hold besides the images `FILE_RE` allows. */
export const FIXED_FILES = ["manifest.json", "sheet.html", "library.html"];
export const MAX_SHOTS = 2000;
export const MAX_LISTED = 50;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const FILE_RE = /^(pages|components)\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.png$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const KINDS = new Set(["page", "gallery", "component"]);
/** Release ds, row B2 part 3: the design version of a shot (optional; artifacts made before it have none). */
const DESIGN_RE = /^v[0-9]{1,2}$/;

/** Does a path inside an artifact zip belong to the format of `tools/screenshots/README.md`? */
export const allowedArtifactPath = (name) => FIXED_FILES.includes(name) || FILE_RE.test(name) || name === "pages/" || name === "components/";

const fail = (msg) => {
  throw new Error(`manifest: ${msg}`);
};

/**
 * The manifest of an artifact reduced to the fields this step needs, each checked. Anything else in the file is dropped, so no
 * text of the artifact reaches a comment or a file name unchecked. Throws on a bad shape.
 */
export function validateManifest(m) {
  if (m === null || typeof m !== "object" || Array.isArray(m)) fail("not an object");
  if (m.version !== 1) fail("version must be 1");
  const vp = m.viewport;
  if (!vp || !Number.isInteger(vp.width) || !Number.isInteger(vp.height) || vp.width < 1 || vp.height < 1) fail("bad viewport");
  if (typeof m.browser !== "string" || !/^[\x20-\x7e]{1,200}$/.test(m.browser)) fail("bad browser");
  if (!Array.isArray(m.shots) || m.shots.length > MAX_SHOTS) fail("bad shots");
  const ids = new Set();
  const files = new Set();
  const shots = m.shots.map((s, i) => {
    if (s === null || typeof s !== "object") fail(`shot ${i}: not an object`);
    if (!KINDS.has(s.kind)) fail(`shot ${i}: bad kind`);
    if (typeof s.id !== "string" || !ID_RE.test(s.id)) fail(`shot ${i}: bad id`);
    if (typeof s.file !== "string" || !FILE_RE.test(s.file)) fail(`shot ${i}: bad file`);
    if ((s.kind === "component") !== s.file.startsWith("components/")) fail(`shot ${i}: kind and file disagree`);
    if (typeof s.sha256 !== "string" || !SHA_RE.test(s.sha256)) fail(`shot ${i}: bad sha256`);
    if (!Number.isInteger(s.width) || !Number.isInteger(s.height) || s.width < 1 || s.height < 1) fail(`shot ${i}: bad size`);
    if (s.design !== undefined && (typeof s.design !== "string" || !DESIGN_RE.test(s.design))) fail(`shot ${i}: bad design`);
    if (ids.has(`${s.kind}:${s.id}`)) fail(`shot ${i}: duplicate id`);
    if (files.has(s.file)) fail(`shot ${i}: duplicate file`);
    ids.add(`${s.kind}:${s.id}`);
    files.add(s.file);
    const shot = { kind: s.kind, id: s.id, file: s.file, sha256: s.sha256, width: s.width, height: s.height };
    return s.design === undefined ? shot : { ...shot, design: s.design };
  });
  return { version: 1, viewport: { width: vp.width, height: vp.height }, browser: m.browser, shots };
}

/**
 * Before/after by shot id (the key of the README): the same id with another hash is changed, an id only in `head` is added,
 * only in `base` is removed. Hashes of shots made by different browsers or windows are not comparable: no verdict then.
 * Both manifests must already be validated.
 */
export function compareManifests(base, head) {
  if (base.browser !== head.browser || base.viewport.width !== head.viewport.width || base.viewport.height !== head.viewport.height) {
    return { comparable: false, reason: "browser-or-window", changed: [], added: [], removed: [], unchanged: 0 };
  }
  const key = (s) => `${s.kind}:${s.id}`;
  const before = new Map(base.shots.map((s) => [key(s), s]));
  const after = new Map(head.shots.map((s) => [key(s), s]));
  const changed = [];
  const added = [];
  const removed = [];
  let unchanged = 0;
  for (const [k, s] of after) {
    const b = before.get(k);
    if (!b) added.push({ after: s });
    else if (b.sha256 !== s.sha256) changed.push({ before: b, after: s });
    else unchanged++;
  }
  for (const [k, s] of before) if (!after.has(k)) removed.push({ before: s });
  const byId = (a, b) => (a.after ?? a.before).id.localeCompare((b.after ?? b.before).id, "en", { numeric: true });
  return { comparable: true, reason: null, changed: changed.sort(byId), added: added.sort(byId), removed: removed.sort(byId), unchanged };
}

const list = (items, label) => {
  if (items.length === 0) return [];
  const shown = items.slice(0, MAX_LISTED).map((x) => `\`${(x.after ?? x.before).id}\``);
  const more = items.length > MAX_LISTED ? `, ще ${items.length - MAX_LISTED}` : "";
  return [`- ${label} (${items.length}): ${shown.join(", ")}${more}`];
};

/**
 * S3: the section «against the approved set». `ctx.approved`: undefined (not asked) | `{state: "none"}` (no branch yet) |
 * `{state: "invalid" | "error", reason}` | `{state: "ok", diff, sourceCommit, pr}`. Only validated ids, numbers and fixed texts are written.
 */
export function approvedLines(ctx) {
  const a = ctx.approved;
  if (!a) return [];
  const head = ["", "#### Порівняно із затвердженими знімками (гілка `screenshots-approved`, лише показ)", ""];
  if (a.state === "none") return [...head, "Затверджених знімків ще немає: порівняти нема з чим (гілку створює ведучий або власник)."];
  if (a.state !== "ok") return [...head, `Порівняння із затвердженими не виконано: ${String(a.reason).replace(/[\r\n`]/g, " ").slice(0, 200)}.`];
  const d = a.diff;
  const from = a.sourceCommit ? ` (знімки \`main\` ${a.sourceCommit.slice(0, 12)}${a.pr ? `, PR #${a.pr}` : ""})` : "";
  if (!d.comparable) return [...head, `Затверджені знімки зроблені іншим браузером або вікном, тож хеші не порівнюються${from}.`];
  const n = d.changed.length + d.added.length + d.removed.length;
  if (n === 0) return [...head, `Відрізняється від затверджених: нічого (${d.unchanged} знімків однакові)${from}.`];
  return [...head, ...list(d.changed, "відрізняються від затверджених"), ...list(d.added, "нових порівняно із затвердженими"), ...list(d.removed, "є в затверджених, немає в PR"), "", `Без змін: ${d.unchanged}${from}. Не блокує.`];
};

/**
 * The text of the one PR comment. Only validated ids and numbers are written, links are built from numbers and the repository.
 * `ctx`: `{ diff | null, reason, headSha, baseSha, repoUrl, headRunId, diffRunId }`; `diff` null = no base to compare with.
 */
export function commentBody(ctx) {
  const run = (id) => `${ctx.repoUrl}/actions/runs/${id}`;
  const lines = [COMMENT_MARKER, "### Знімки застосунку: до / після", ""];
  const d = ctx.diff;
  if (!d) {
    lines.push(`Порівняти нема з чим: ${ctx.reason}.`);
  } else if (!d.comparable) {
    lines.push("Знімки `main` і цього PR зроблені іншим браузером або вікном, тож їх хеші не порівнюються. Пересоберіть PR на свіжому `main`.");
  } else if (d.changed.length + d.added.length + d.removed.length === 0) {
    lines.push(`Жодна сторінка не змінилась (${d.unchanged} знімків однакові).`);
  } else {
    lines.push(...list(d.changed, "змінені"), ...list(d.added, "нові"), ...list(d.removed, "зникли"));
    lines.push("", `Без змін: ${d.unchanged}.`);
  }
  lines.push("");
  if (ctx.diffRunId && d?.comparable && d.changed.length + d.added.length + d.removed.length > 0) {
    lines.push(`Аркуш «до / після»: артефакт \`${DIFF_ARTIFACT_NAME}\` у [запуску](${run(ctx.diffRunId)}) (картинки лише там, у репозиторій не потрапляють).`);
  }
  if (ctx.headRunId) lines.push(`Знімки PR: артефакт \`${ARTIFACT_NAME}\` у [запуску](${run(ctx.headRunId)}).`);
  if (ctx.baseRunId) lines.push(`Знімки \`main\`: артефакт \`${ARTIFACT_NAME}\` у [запуску](${run(ctx.baseRunId)}).`);
  lines.push(...approvedLines(ctx));
  lines.push("", `Знімки коміту \`${ctx.headSha.slice(0, 12)}\`${ctx.baseSha ? `, порівняно з \`${ctx.baseSha.slice(0, 12)}\` (спільний предок із \`main\`)` : ""}. Лише звіт: нічого не блокує.`);
  return `${lines.join("\n")}\n`;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** The static sheet: for every changed, new or removed shot the picture from `before/` and from `after/` (relative paths, no script). */
export function diffSheetHtml(diff) {
  const cell = (dir, s) => (s ? `<a href="${dir}/${esc(s.file)}"><img src="${dir}/${esc(s.file)}" alt="${esc(dir)} ${esc(s.id)}" loading="lazy"></a>` : "<em>немає</em>");
  const row = (title, x) => {
    const id = (x.after ?? x.before).id;
    return `<section><h3>${esc(title)} <code>${esc(id)}</code></h3><div class="pair"><figure><figcaption>до</figcaption>${cell("before", x.before)}</figure><figure><figcaption>після</figcaption>${cell("after", x.after)}</figure></div></section>`;
  };
  const rows = [...diff.changed.map((x) => row("змінена", x)), ...diff.added.map((x) => row("нова", x)), ...diff.removed.map((x) => row("зникла", x))];
  return `<!doctype html>
<html lang="uk"><head><meta charset="utf-8"><title>Знімки: до / після</title>
<style>body{font:14px system-ui,sans-serif;margin:16px;background:#f4f4f4;color:#111}.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}
figure{margin:0;background:#fff;border:1px solid #ccc;padding:6px}img{width:100%;height:auto;display:block}</style></head>
<body><h1>Знімки: до / після (${rows.length})</h1>
${rows.join("\n") || "<p>Без змін.</p>"}
</body></html>
`;
}
