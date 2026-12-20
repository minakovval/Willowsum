#!/bin/bash
# usage: pr-tokens.sh N [N...] — after merges: token records (per role and model) of the merged PRs, from this session's
# agents, posted as ONE #180 comment «Облік PR #a,#b» with a jsonl block. The daily task moves these records into
# docs/metrics/token-report.jsonl with one PR a day. Best effort: prints one line and always exits 0.
# WS_SUBAGENTS_DIR overrides the agents folder (default: the newest <session>/subagents under ~/.claude/projects).
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
for n in "$@"; do need_pr "$n"; done
dir="${WS_SUBAGENTS_DIR:-$(ls -dt "$HOME"/.claude/projects/*/*/subagents 2>/dev/null | head -1)}"
[ -n "$dir" ] && [ -d "$dir" ] || { echo "== tokens: no subagents folder, nothing posted"; exit 0; }
prs=""
for n in "$@"; do
  [ -n "$(gh api "repos/$GH_REPO/pulls/$n" --jq '.merged_at // empty' 2>/dev/null)" ] && prs="$prs${prs:+,}#$n"
done
[ -n "$prs" ] || { echo "== tokens: nothing merged"; exit 0; }
w="$(mktemp -d)"
gh api "repos/$GH_REPO/issues/180" --jq .body > "$w/body.md" 2>/dev/null || { echo "== tokens: #180 not read"; exit 0; }
if ! node "$LEAD_REPO_ROOT/tools/token-report/index.mjs" batch --body "$w/body.md" --subagents "$dir" --prs "$prs" \
    --jsonl "$w/rec.jsonl" > "$w/batch.log" 2>&1; then
  echo "== tokens: batch failed for $prs, see $w/batch.log"; exit 0
fi
[ -s "$w/rec.jsonl" ] || { echo "== tokens: no records for $prs"; exit 0; }
{ echo "Облік PR $prs"; echo; echo '```jsonl'; cat "$w/rec.jsonl"; echo '```'; } > "$w/comment.md"
if gh api "repos/$GH_REPO/issues/180/comments" -F body=@"$w/comment.md" > /dev/null 2>&1; then
  echo "== tokens: #180 «Облік PR $prs»"
else
  echo "== tokens: comment not posted, text in $w/comment.md"
fi
exit 0
