#!/bin/bash
# usage: mq.sh N [N...] — merge PRs one after another (mg.sh each), one result line per PR; logs in $LEAD_LOG_DIR/mg-N.log; then adds the merged ones to #179 and posts token records on each merged PR
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
mkdir -p "$LEAD_LOG_DIR"
for n in "$@"; do need_pr "$n"; done
for n in "$@"; do
  bash "$LEAD_DIR/mg.sh" "$n" > "$LEAD_LOG_DIR/mg-$n.log" 2>&1
  echo "== $n: $(tail -1 "$LEAD_LOG_DIR/mg-$n.log")"
done
# #179 «Стан роботи»: list what merged (never fails the merges above)
node "$LEAD_DIR/state-merged.mjs" "$@" || echo "== #179 not updated"
# token records (and gh-facts) of each merged PR, as a comment on that PR, for the daily metrics PR (never fails either)
bash "$LEAD_DIR/pr-tokens.sh" "$@" || true
