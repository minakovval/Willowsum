import { BRANCH } from "./approved.mjs";
import { validateManifest } from "./diff-lib.mjs";

/**
 * S3 (docs/plans/release-ui-base.md): the approved set of branch `screenshots-approved`, read through the GitHub API as DATA.
 * No git, no checkout of the branch: the branch tip is resolved to a commit sha once, then `manifest.json` and `APPROVED.json` are
 * read at exactly that sha. File names to read are fixed here; nothing from the branch picks a path, and nothing from it is run.
 * Never throws for expected conditions: a missing branch is «no baseline yet», a bad manifest or an API error is reported as a state.
 *
 * `api(method, url)` → JSON and `raw(url)` → Buffer; both throw an Error with `.status` on an HTTP error.
 * Returns `{state: "none"}` | `{state: "ok", manifest, sourceCommit, pr, commit}` | `{state: "invalid" | "error", reason}`.
 */
const SHA_RE = /^[0-9a-f]{40}$/;
export const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;

export async function fetchApproved({ api, raw }) {
  let commit;
  try {
    const ref = await api("GET", `/git/ref/heads/${BRANCH}`);
    if (ref?.object?.type !== "commit" || !SHA_RE.test(ref.object.sha ?? "")) return { state: "invalid", reason: "гілка вказує не на коміт" };
    commit = ref.object.sha;
  } catch (e) {
    if (e.status === 404) return { state: "none" };
    return { state: "error", reason: `не вдалося прочитати гілку: ${e.message}` };
  }
  const read = async (file) => {
    const bytes = await raw(`/contents/${file}?ref=${commit}`);
    if (bytes.length > MAX_MANIFEST_BYTES) throw new Error(`${file} is too large`);
    return JSON.parse(bytes.toString("utf8"));
  };
  let manifest;
  try {
    manifest = validateManifest(await read("manifest.json"));
  } catch (e) {
    if (e.status === 404) return { state: "invalid", reason: "у гілці немає manifest.json" };
    if (e.status !== undefined) return { state: "error", reason: `не вдалося прочитати manifest.json: ${e.message}` };
    // JSON.parse quotes bytes of the input in its message: never pass that text on to the comment.
    const why = e instanceof SyntaxError ? "не JSON" : e.message.slice(0, 120);
    return { state: "invalid", reason: `manifest.json затвердженого набору хибний (${why})` };
  }
  let sourceCommit = null;
  let pr = null;
  try {
    const meta = await read("APPROVED.json");
    if (SHA_RE.test(meta?.sourceCommit ?? "")) sourceCommit = meta.sourceCommit;
    if (Number.isInteger(meta?.pr) && meta.pr > 0) pr = meta.pr;
  } catch {
    // the metadata only decorates the comment; the comparison does not need it
  }
  return { state: "ok", manifest, sourceCommit, pr, commit };
}
