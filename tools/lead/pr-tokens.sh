#!/bin/bash
# usage: pr-tokens.sh N [N...] — after merges: token records (per role and model) of each merged PR, from this session's
# agents, posted as a comment «Облік токенів PR #N» with a jsonl block on that PR itself (never on #180: its tables
# live only in its body, token-accounting.md). The daily metrics PR moves these records into
# docs/metrics/token-report.jsonl and the #180 body. Best effort: one line per PR, always exits 0.
# WS_SUBAGENTS_DIR overrides the agents folder (default: the newest <session>/subagents under ~/.claude/projects).
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
for n in "$@"; do need_pr "$n"; done
dir="${WS_SUBAGENTS_DIR:-$(ls -dt "$HOME"/.claude/projects/*/*/subagents 2>/dev/null | head -1)}"
[ -n "$dir" ] && [ -d "$dir" ] || { echo "== tokens: no subagents folder (normal in a project thread: the daily metrics PR takes the costs from the session journal, token-accounting.md)"; exit 0; }
w="$(mktemp -d)"
gh api "repos/$GH_REPO/issues/180" --jq .body > "$w/body.md" 2>/dev/null || { echo "== tokens: #180 not read"; exit 0; }
for n in "$@"; do
  [ -n "$(gh api "repos/$GH_REPO/pulls/$n" --jq '.merged_at // empty' 2>/dev/null)" ] || { echo "== tokens $n: not merged"; continue; }
  if gh api "repos/$GH_REPO/issues/$n/comments?per_page=100" --jq '.[].body' 2>/dev/null | grep -q "^Облік токенів PR #$n\$"; then
    echo "== tokens $n: already posted"; continue
  fi
  # gh-facts (АН-7): CI facts of the merged PR into the cache the daily PR reads
  node "$LEAD_REPO_ROOT/tools/token-report/index.mjs" gh-facts --prs "$n" > "$w/facts-$n.log" 2>&1 || echo "== facts $n: see $w/facts-$n.log"
  cp "$w/body.md" "$w/body-$n.md"
  if ! node "$LEAD_REPO_ROOT/tools/token-report/index.mjs" batch --body "$w/body-$n.md" --subagents "$dir" --prs "#$n" \
      --jsonl "$w/rec-$n.jsonl" > "$w/batch-$n.log" 2>&1; then
    echo "== tokens $n: batch failed, see $w/batch-$n.log"; continue
  fi
  [ -s "$w/rec-$n.jsonl" ] || { echo "== tokens $n: no records (agents not named with PR #$n?)"; continue; }
  { echo "Облік токенів PR #$n"; echo; echo '```jsonl'; cat "$w/rec-$n.jsonl"; echo '```'; } > "$w/comment-$n.md"
  if gh api "repos/$GH_REPO/issues/$n/comments" -F body=@"$w/comment-$n.md" > /dev/null 2>&1; then
    echo "== tokens $n: posted on the PR"
  else
    echo "== tokens $n: comment not posted, text in $w/comment-$n.md"
  fi
done
exit 0
