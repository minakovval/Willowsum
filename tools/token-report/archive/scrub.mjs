// Створено: 2026-12-18
// PRC-02, A11 (АН-13, Q-076): scrubbing of agent transcripts before they leave the lead's container. Pure functions.
// Every transcript line is a JSON object; every string inside it (values and keys) is scrubbed AFTER JSON decoding,
// so a secret split by JSON escapes (\n inside a key block, \u0041, \") is still seen whole. A line that is not JSON
// is an error: the file is not archived (fail closed). README.md next to this file.

const TOKEN = "[A-Za-z0-9_\\-]";

/** Ordered rules: specific shapes first, the generic key=value rule after them, addresses last. */
export const RULES = [
  { kind: "private-key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g },
  { kind: "bearer", re: /\b(Bearer|Basic)[ \t]+[A-Za-z0-9+/=._~-]{8,}/gi, keep: 1 },
  // `Authorization: token <t>` (GitHub style) and other schemes after an Authorization header
  { kind: "bearer", re: /\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?[A-Za-z]+)[ \t]+[^\s"'`]{8,}/gi, keep: 1 },
  { kind: "github-token", re: new RegExp(`\\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_${TOKEN}{20,})`, "g") },
  { kind: "anthropic-key", re: new RegExp(`\\bsk-ant-${TOKEN}{16,}`, "g") },
  { kind: "api-key", re: new RegExp(`\\bsk-(?:proj-|live-|test-)?${TOKEN}{20,}`, "g") },
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { kind: "service-token", re: /\b(?:xox[abposr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35,}|npm_[A-Za-z0-9]{36}|glpat-[A-Za-z0-9_-]{20,}|[rs]k_(?:live|test)_[A-Za-z0-9]{16,})/g },
  { kind: "aws-key-id", re: /\b(?:AKIA|ASIA|AIDA|AROA)[A-Z0-9]{16}\b/g },
  { kind: "ocid", re: /\bocid1\.[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]*\.[a-z0-9]{16,}/gi },
  { kind: "key-fingerprint", re: /\b(?:[0-9a-f]{2}:){15}[0-9a-f]{2}\b/gi },
  // credentials inside a URL: scheme://user:password@host (keeps scheme and user)
  { kind: "url-credential", re: /\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@"'`]*:)[^\s/@"'`]+(?=@)/gi, keep: 1 },
  { kind: "email", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g },
  {
    kind: "secret-value",
    // key = value where the key names a secret; the value is any run of 6+ non-space, non-quote characters
    re: /\b((?:[A-Za-z0-9_-]*(?:secret|token|passw(?:or)?d|pwd|pass[_-]?phrase|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth)[A-Za-z0-9_-]*)["']?\s*[:=]\s*["']?)(?!\[REDACTED:)([^\s"'`,;]{6,})/gi,
    keep: 1,
  },
  { kind: "ipv4", re: /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g },
  { kind: "ipv6", re: /(?<![\w:.])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,7}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?|::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6}))(?![\w:])/gi },
];

export const placeholder = (kind) => `[REDACTED:${kind}]`;

/** Key names whose string value is a secret whatever its shape (`{"api_key": "…"}` in a tool input or result). */
const SECRET_KEY = /secret|token|passw(?:or)?d|pwd|pass[_-]?phrase|api[_-]?key|access[_-]?key|private[_-]?key|credential|^auth|authorization|cookie/i;

/** Rules that also run over text with line breaks removed (a token wrapped across lines of tool output). */
const JOINABLE = new Set(["github-token", "anthropic-key", "api-key", "jwt", "service-token", "aws-key-id", "ocid"]);

/** Redact rule matches that span a line break: match on the text without `\n[ \t]*`, map back, replace in place. */
function scrubJoined(text, counts) {
  if (!text.includes("\n")) return text;
  const pos = [];
  let joined = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\r" && text[i + 1] === "\n") continue;
    if (text[i] === "\n") {
      while (text[i + 1] === " " || text[i + 1] === "\t") i++;
      continue;
    }
    pos.push(i);
    joined += text[i];
  }
  const spans = [];
  for (const { kind, re } of RULES) {
    if (!JOINABLE.has(kind)) continue;
    for (const m of joined.matchAll(re)) spans.push([pos[m.index], pos[m.index + m[0].length - 1] + 1, kind]);
  }
  spans.sort((a, b) => b[0] - a[0]);
  let out = text;
  let floor = Infinity;
  for (const [a, b, kind] of spans) {
    if (b > floor) continue;
    counts[kind] = (counts[kind] ?? 0) + 1;
    out = `${out.slice(0, a)}${placeholder(kind)}${out.slice(b)}`;
    floor = a;
  }
  return out;
}

const B64 = /[A-Za-z0-9+/_-]{16,}={0,2}/g;

/** A base64 run whose decoded text (mostly printable) holds a secret is replaced whole. */
function scrubBase64(text, counts) {
  return text.replace(B64, (run) => {
    if (run.startsWith("[REDACTED")) return run;
    const buf = Buffer.from(run.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (buf.length < 12) return run;
    let printable = 0;
    for (const c of buf) if ((c >= 32 && c < 127) || c === 9 || c === 10 || c === 13) printable++;
    if (printable / buf.length < 0.9) return run;
    const dec = buf.toString("latin1");
    if (scrubText(dec, {}, false) === dec) return run;
    counts["base64-secret"] = (counts["base64-secret"] ?? 0) + 1;
    return placeholder("base64-secret");
  });
}

/** Scrub one decoded string; returns the text and how many replacements were made per kind. */
export function scrubText(text, counts = {}, deep = true) {
  let out = deep ? scrubBase64(text, counts) : text;
  for (const { kind, re, keep } of RULES) {
    out = out.replace(re, (...m) => {
      counts[kind] = (counts[kind] ?? 0) + 1;
      return keep ? `${m[1]}${keep === 1 && kind === "bearer" ? " " : ""}${placeholder(kind)}` : placeholder(kind);
    });
  }
  return scrubJoined(out, counts);
}

function walk(v, counts) {
  if (typeof v === "string") return scrubText(v, counts);
  if (Array.isArray(v)) return v.map((x) => walk(x, counts));
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => {
        if (typeof x === "string" && x !== "" && SECRET_KEY.test(k) && !/^\[REDACTED:[a-z0-9-]+\]$/.test(x)) {
          counts["secret-value"] = (counts["secret-value"] ?? 0) + 1;
          return [scrubText(k, counts), placeholder("secret-value")];
        }
        return [scrubText(k, counts), walk(x, counts)];
      }),
    );
  return v;
}

/**
 * Scrub a whole transcript (JSONL text). Returns `{ ok: true, lines, counts }` with the scrubbed JSON lines, or
 * `{ ok: false, error }` — a line that is not valid JSON, or a scrubbed line that still changes when scrubbed again
 * (a rule that could not settle), is an error and nothing from the file may be written.
 */
export function scrubTranscript(text) {
  const counts = {};
  const lines = [];
  const rows = text.split("\n");
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].trim() === "") continue;
    let obj;
    try {
      obj = JSON.parse(rows[i]);
    } catch (e) {
      return { ok: false, error: `line ${i + 1}: not JSON (${e.message.slice(0, 60)})` };
    }
    const line = JSON.stringify(walk(obj, counts));
    if (JSON.stringify(walk(JSON.parse(line), {})) !== line) return { ok: false, error: `line ${i + 1}: scrubbing did not settle` };
    lines.push(line);
  }
  return { ok: true, lines, counts };
}
