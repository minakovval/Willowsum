// Створено: 2026-12-18
// ПРЛ-17 (release-dev-rules.md): which git tags CI sets on a push to `main`. Pure decision logic; the entry point is
// tools/req-check/release-tags.mjs, the workflow .github/workflows/ci-tags.yml.
//
//   req-baseline-<ключ>  the card docs/plans/release-<ключ>.md has a «Перед стартом» that `--release-ready <ключ>` passes;
//   wave-N               the push changed docs/plans/wave-N.md and it holds the heading «## Звіт хвилі N»
//                        (plan-wave §7 «Report»; the same section name the closed waves use: owner log 2026-12-04);
//   release-<ключ>       the push changed docs/plans/release-<ключ>.md and it holds the owner's acceptance line:
//                        a line that starts «Приймання власником:» and says «так», without any «ні» answer
//                        (plan-release §7 п. 4 and release-acceptance.md §3: the tag only after «так» on every scenario);
//                        the line must be new in this push (absent before it), so an edit of a card that already
//                        carries the line — e.g. its generated status table — sets no tag.
//
// An existing tag is never set again (ПРЛ-17 AC1): the answer holds only the tags that do not exist yet.

export const TAG_RE = /^(?:(?:req-baseline|release)-[a-z0-9-]+|wave-[0-9]+)$/;
const KEY_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const WAVE_FILE_RE = /^docs\/plans\/wave-([0-9]+)\.md$/;
const CARD_FILE_RE = /^docs\/plans\/release-([a-z0-9-]+)\.md$/;
const ACCEPT_LINE_RE = /^Приймання власником:/u;
const NO_ANSWER_RE = /«ні|ні, бо/u;

/** Does the wave file hold the end-of-wave report of wave `n`? */
export const hasWaveReport = (text, n) => new RegExp(`^##\\s+Звіт хвилі ${n}\\s*$`, 'mu').test((text ?? '').replace(/\r\n?/g, '\n'));

/** Does the card hold the owner's «так» line (and no «ні» in it)? */
export const hasOwnerAcceptance = (text) =>
  (text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .some((l) => ACCEPT_LINE_RE.test(l.trim()) && l.includes('«так»') && !NO_ANSWER_RE.test(l));

/**
 * @param {{existingTags: Iterable<string>, changedFiles: string[], read: (path: string) => string | null, readBefore?: (path: string) => string | null, readyKeys: string[]}} input
 *   `read` gives the file at the pushed commit, `readBefore` before the push (null: absent); `readyKeys` are the cards whose `--release-ready` passed.
 * @returns {{tag: string, why: string}[]} the tags to create, in a fixed order, each valid against TAG_RE.
 */
export function decideTags({ existingTags, changedFiles, read, readBefore = () => null, readyKeys }) {
  const have = new Set(existingTags);
  const out = [];
  const add = (tag, why) => {
    if (TAG_RE.test(tag) && !have.has(tag) && !out.some((t) => t.tag === tag)) out.push({ tag, why });
  };
  for (const key of [...readyKeys].sort()) if (KEY_RE.test(key)) add(`req-baseline-${key}`, `--release-ready ${key} passed`);
  for (const file of [...changedFiles].sort()) {
    const w = WAVE_FILE_RE.exec(file);
    if (w && hasWaveReport(read(file), w[1])) add(`wave-${Number(w[1])}`, `${file} has «Звіт хвилі ${w[1]}»`);
    const c = CARD_FILE_RE.exec(file);
    if (c && KEY_RE.test(c[1]) && hasOwnerAcceptance(read(file)) && !hasOwnerAcceptance(readBefore(file))) add(`release-${c[1]}`, `${file} has the owner's «так»`);
  }
  return out;
}
