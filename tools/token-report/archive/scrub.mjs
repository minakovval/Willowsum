// Створено: 2026-12-18
// PRC-02, A11 (АН-13, Q-076): scrubbing of agent transcripts before they leave the lead's container. Pure functions.
// Every transcript line is a JSON object; every string inside it (values and keys) is scrubbed AFTER JSON decoding,
// so a secret split by JSON escapes (\n inside a key block, \u0041, \") is still seen whole. A line that is not JSON
// is an error: the file is not archived (fail closed). README.md next to this file.

const TOKEN = "[A-Za-z0-9_\\-]";

/** Ordered rules: specific shapes first, the generic key=value rule after them, addresses last. */
export const RULES = [
  { kind: "private-key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g },
  { kind: "bearer", re: /\b(Bearer|Basic)[ \t]+[A-Za-z0-9+/=._~-]{8,}/g, keep: 1 },
  { kind: "github-token", re: new RegExp(`\\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_${TOKEN}{20,})`, "g") },
  { kind: "anthropic-key", re: new RegExp(`\\bsk-ant-${TOKEN}{16,}`, "g") },
  { kind: "api-key", re: new RegExp(`\\bsk-(?:proj-|live-|test-)?${TOKEN}{20,}`, "g") },
  { kind: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { kind: "aws-key-id", re: /\b(?:AKIA|ASIA|AIDA|AROA)[A-Z0-9]{16}\b/g },
  { kind: "ocid", re: /\bocid1\.[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]*\.[a-z0-9]{16,}/gi },
  { kind: "key-fingerprint", re: /\b(?:[0-9a-f]{2}:){15}[0-9a-f]{2}\b/gi },
  { kind: "email", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g },
  {
    kind: "secret-value",
    // key = value where the key names a secret and the value is a long hex/base64/url-safe string
    re: /\b((?:[A-Za-z0-9_-]*(?:secret|token|passw(?:or)?d|pwd|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth)[A-Za-z0-9_-]*)["']?\s*[:=]\s*["']?)([A-Za-z0-9+/_=-]{20,})/gi,
    keep: 1,
  },
  { kind: "ipv6", re: /(?<![\w:.])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,7}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?|::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6}))(?![\w:])/gi },
  { kind: "ipv4", re: /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g },
];

export const placeholder = (kind) => `[REDACTED:${kind}]`;

/** Scrub one decoded string; returns the text and how many replacements were made per kind. */
export function scrubText(text, counts = {}) {
  let out = text;
  for (const { kind, re, keep } of RULES) {
    out = out.replace(re, (...m) => {
      counts[kind] = (counts[kind] ?? 0) + 1;
      return keep ? `${m[1]}${keep === 1 && kind === "bearer" ? " " : ""}${placeholder(kind)}` : placeholder(kind);
    });
  }
  return out;
}

function walk(v, counts) {
  if (typeof v === "string") return scrubText(v, counts);
  if (Array.isArray(v)) return v.map((x) => walk(x, counts));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [scrubText(k, counts), walk(x, counts)]));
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
