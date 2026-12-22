#!/usr/bin/env bash
#
# Where the closure log lives between runs: a branch of its own.
#
#   closure-log.sh pull   put the branch's log in data/closure-log/
#   closure-log.sh push   commit data/closure-log/ to the branch
#   closure-log.sh split  FILE DIR: cut a single-file log into the monthly ones
#
# `main` takes changes through pull requests only, and the log is written by a
# daily job nobody reviews. So the job commits to `closure-log`, which holds only
# this log; the copy on `main` is the seed the branch started from.
#
# The log is one file per month, `data/closure-log/YYYY-MM.jsonl`, named after
# the day each event was logged; read in name order they are the log. One file
# would have passed GitHub's 100 MB limit in 2027. Plain text, not compressed:
# git stores a day's additions to a text file as a small delta, but would keep
# every day's rewrite of a compressed one whole. A branch still holding the
# single file, `data/closure-log.jsonl`, is split as it is read, and the next
# push replaces it.

set -euo pipefail

BRANCH="${CLOSURE_LOG_BRANCH:-closure-log}"
DIR=data/closure-log
# The layout before the monthly files.
SINGLE=data/closure-log.jsonl
shopt -s nullglob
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

# split_by_month FILE DIR
split_by_month() {
  mkdir -p "$2"
  awk -v dir="$2" '
    /^\{"t":"[0-9][0-9][0-9][0-9]-[0-9][0-9]-/ {
      file = dir "/" substr($0, 7, 7) ".jsonl"
      if (file != last) { if (last != "") close(last); last = file }
      print >> file
      next
    }
    { printf "error: line %d is not an event\n", NR > "/dev/stderr"; exit 1 }
  ' "$1"
  # Every byte, in the order it was written.
  if ! cat -- "$2"/*.jsonl /dev/null | cmp -s - "$1"; then
    echo "error: splitting $1 by month would change the log" >&2
    return 1
  fi
}

# The branch's log as one stream, whichever layout it is in.
branch_log() {
  if git cat-file -e "$REF:$SINGLE" 2> /dev/null; then
    git show "$REF:$SINGLE"
  else
    local paths path
    paths="$(git ls-tree --name-only "$REF" "$DIR/")"
    if [[ -z "$paths" ]]; then
      echo "error: '$BRANCH' holds no closure log" >&2
      return 1
    fi
    while read -r path; do
      git show "$REF:$path"
    done <<< "$paths"
  fi
}

case "${1:-}" in
  pull)
    if ! fetch_branch; then
      echo "==> no '$BRANCH' branch yet - starting from the committed log"
      exit 0
    fi
    # Written aside and moved in, so a failure leaves the log that was there.
    mkdir -p data
    tmp="$(mktemp -d data/closure-log.XXXXXX)"
    trap 'rm -rf "$tmp"' EXIT
    branch_log > "$tmp/log"
    if [[ ! -s "$tmp/log" ]]; then
      echo "error: '$BRANCH' holds an empty closure log" >&2
      exit 1
    fi
    split_by_month "$tmp/log" "$tmp/months"
    rm -rf "$DIR" "$SINGLE"
    mv "$tmp/months" "$DIR"
    echo "==> closure log as of $(git log -1 --format=%cs "$REF") ($(wc -l < "$tmp/log") events)"
    ;;
  push)
    files=("$DIR"/*.jsonl)
    if [[ ${#files[@]} -eq 0 ]]; then
      echo "error: no log in $DIR" >&2
      exit 1
    fi
    parent=()
    if git rev-parse --quiet --verify "$REF" > /dev/null; then
      parent=(-p "$REF")
      # The log only grows: what was read must be where the new one starts.
      tmp="$(mktemp -d)"
      trap 'rm -rf "$tmp"' EXIT
      branch_log > "$tmp/old"
      cat -- "${files[@]}" > "$tmp/new"
      if ! cmp -s -n "$(wc -c < "$tmp/old")" "$tmp/old" "$tmp/new"; then
        echo "error: the log in $DIR would drop or change events on '$BRANCH'" >&2
        exit 1
      fi
    fi
    # Built without touching the checkout or its index. The parent is what `pull`
    # read, so if anyone else has written since, the push is refused rather than
    # losing their events.
    tree="$(
      for file in "${files[@]}"; do
        printf '100644 blob %s\t%s\n' "$(git hash-object -w "$file")" "$(basename "$file")"
      done | git mktree
    )"
    tree="$(printf '040000 tree %s\t%s\n' "$tree" "$(basename "$DIR")" | git mktree)"
    tree="$(printf '040000 tree %s\t%s\n' "$tree" "$(dirname "$DIR")" | git mktree)"
    if [[ ${#parent[@]} -gt 0 && "$(git rev-parse "$REF^{tree}")" == "$tree" ]]; then
      echo "==> no change to the log"
      exit 0
    fi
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
  split)
    split_by_month "$2" "$3"
    ;;
  *)
    echo "usage: $0 pull|push|split FILE DIR" >&2
    exit 2
    ;;
esac
