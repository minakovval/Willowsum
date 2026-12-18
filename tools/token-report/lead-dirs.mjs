// Створено: 2026-12-18
// Мікрореліз dev-analytics, рядок A9 (АН-9): the lead's day split by the direction of each step. A step that edited a file
// has the direction of the file (steps.mjs); a step that only coordinated is no longer «Координація без PR» when its turn
// says more: the owner woke the lead → «Спілкування з власником і рішення»; the platform did (restart, compaction) →
// «Відновлення після перезапуску»; the turn is about a PR whose journal record has a direction → that direction.
// Pure functions; directions come from docs/process/directions.json. README.md, «АН-9».
import { sessionDirectionNames } from "../pr-rules/lib/directions.mjs";
import { LEAD } from "./steps.mjs";

/** Sign → name in the directory (the closed list of lead-step directions). */
export const OWNER_TALK = "Спілкування з власником і рішення";
export const RESTART = "Відновлення після перезапуску";
const KNOWN = new Set(sessionDirectionNames());

/** «#N» → the main direction of the PR, from the `dir` of the journal's PR records. */
export function prDirections(records) {
  const out = new Map();
  for (const r of records ?? []) if (r.kind === "pr" && typeof r.dir === "string") out.set(`#${r.pr}`, r.dir);
  return out;
}

/** The direction of a coordination turn, or `LEAD` when nothing says more. */
export function turnDirection(turn, prDir) {
  if (turn.cause === "owner" && KNOWN.has(OWNER_TALK)) return OWNER_TALK;
  if (turn.cause === "platform" && KNOWN.has(RESTART)) return RESTART;
  return (turn.pr && prDir.get(turn.pr)) || LEAD;
}

/**
 * `classified`: steps with `kinds` (classifySteps, lead mode). Every step whose only kind is `LEAD` takes the direction
 * of its turn (`turns` of leadTurns, matched by the message id of the step); a step with a file edit is left as it is.
 */
export function refineLeadSteps(classified, turns, prDir) {
  const turnOf = new Map();
  for (const t of turns) for (const id of t.ids ?? []) turnOf.set(id, t);
  return classified.map((s) => {
    if (s.kinds.length !== 1 || s.kinds[0] !== LEAD) return s;
    const t = turnOf.get(s.id);
    return t ? { ...s, kinds: [turnDirection(t, prDir)] } : s;
  });
}
