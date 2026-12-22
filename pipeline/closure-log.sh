#!/usr/bin/env bash
#
# Where the closure log lives between runs: a branch of its own.
#
#   closure-log.sh pull   put the branch's log in data/closure-log.jsonl
#   closure-log.sh push   commit data/closure-log.jsonl to the branch
#
# `main` takes changes through pull requests only, and the log is written by a
# daily job nobody reviews. So the job commits to `closure-log`, which holds this
# one file; the copy on `main` is the seed the branch started from.

set -euo pipefail

BRANCH="${CLOSURE_LOG_BRANCH:-closure-log}"
FILE=data/closure-log.jsonl
# Our own ref, so nothing here depends on which branches the clone fetches.
REF=refs/closure-log/head

# "No such branch" and "could not ask" must not look alike: treating the second
# as the first would restart the archive from the seed.
fetch_branch() {
  local rc=0
  git ls-remote --exit-code origin "refs/heads/$BRANCH" > /dev/null || rc=$?
  case "$rc" in
    0) git fetch --quiet --no-tags --depth=1 origin "+refs/heads/$BRANCH:$REF" || exit 1 ;;
    2) return 1 ;;
    *)
      echo "error: cannot reach origin to look for '$BRANCH' (git exit $rc)" >&2
      exit 1
      ;;
  esac
}

case "${1:-}" in
  pull)
    if ! fetch_branch; then
      echo "==> no '$BRANCH' branch yet - starting from the committed log"
      exit 0
    fi
    git show "$REF:$FILE" > "$FILE.tmp"
    mv "$FILE.tmp" "$FILE"
    echo "==> closure log as of $(git log -1 --format=%cs "$REF") ($(wc -l < "$FILE") events)"
    ;;
  push)
    parent=()
    if git rev-parse --quiet --verify "$REF" > /dev/null; then
      parent=(-p "$REF")
    fi
    blob="$(git hash-object -w "$FILE")"
    if [[ ${#parent[@]} -gt 0 && "$(git rev-parse "$REF:$FILE")" == "$blob" ]]; then
      echo "==> no change to the log"
      exit 0
    fi
    # Built without touching the checkout or its index. The parent is what `pull`
    # read, so if anyone else has written since, the push is refused rather than
    # losing their events.
    tree="$(printf '100644 blob %s\t%s\n' "$blob" "$(basename "$FILE")" | git mktree)"
    tree="$(printf '040000 tree %s\t%s\n' "$tree" "$(dirname "$FILE")" | git mktree)"
    commit="$(git commit-tree "$tree" "${parent[@]}" \
      -m "Log the construction plan as it stands on $(date -u +%F)")"
    for attempt in 1 2 3 4; do
      if git push origin "$commit:refs/heads/$BRANCH"; then
        git update-ref "$REF" "$commit"
        exit 0
      fi
      sleep "${CLOSURE_LOG_RETRY_S:-$((2 ** attempt))}"
    done
    echo "error: could not push the log after four attempts" >&2
    exit 1
    ;;
  *)
    echo "usage: $0 pull|push" >&2
    exit 2
    ;;
esac
