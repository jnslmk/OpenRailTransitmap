#!/usr/bin/env bash
#
# Where the late-train model lives between runs of its workflow.
#
#   delay-model.sh pull   the branch's model and log to data/, the release's tables to $DELAY_CACHE
#   delay-model.sh store  $DELAY_CACHE's tables to the release
#   delay-model.sh model FILE   only the branch's model, to FILE; nothing if there is no branch yet
#   delay-model.sh push   commit data/likely-late.json and its log to the branch
#
# `main` takes changes through pull requests only, so the model has a branch of its own,
# `delay-model`, as the closure log does. The copy on `main` is the one the first run is
# compared with.
#
# The tables the model learns from are about 250 MB, plus up to 1.3 GB of the current month's
# raw replies. That is too much for git, and the Actions cache is full of OSM extracts and
# forgets after a week. So they are files of one release, `delay-model-data`. Losing them
# costs half an hour: `refresh.py data` gets everything from the archive again.

set -euo pipefail

BRANCH="${DELAY_MODEL_BRANCH:-delay-model}"
RELEASE="${DELAY_MODEL_RELEASE:-delay-model-data}"
CACHE="${DELAY_CACHE:-$HOME/.cache/delay-model}"
MODEL=data/likely-late.json
LOG=data/likely-late-log.jsonl
# Our own ref, so nothing here depends on which branches the clone fetches.
REF=refs/delay-model/head
shopt -s nullglob

# "No such thing" and "could not ask" must not look alike: treating the second as the first
# would start the log and the data over.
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

# "name sha256:digest" of every file in the release, or nothing if there is no release yet.
# `assets broken` names those whose upload was cut short: they cannot be downloaded.
assets() {
  local releases
  releases="$(gh release list --limit 1000 --json tagName --jq '.[].tagName')" || return 1
  if grep -qxF "$RELEASE" <<< "$releases"; then
    local wanted='.assets[] | select(.state == "uploaded") | "\(.name) \(.digest)"'
    if [[ "${1:-}" == broken ]]; then
      wanted='.assets[] | select(.state != "uploaded") | .name'
    fi
    gh api "repos/{owner}/{repo}/releases/tags/$RELEASE" --jq "$wanted"
  fi
}

case "${1:-}" in
  pull)
    if fetch_branch; then
      tmp="$(mktemp -d)"
      trap 'rm -rf "$tmp"' EXIT
      git show "$REF:$MODEL" > "$tmp/model"
      git show "$REF:$LOG" > "$tmp/log"
      mkdir -p data
      mv "$tmp/model" "$MODEL"
      mv "$tmp/log" "$LOG"
      echo "==> model as of $(git log -1 --format=%cs "$REF")"
    else
      echo "==> no '$BRANCH' branch yet - starting from the committed model"
    fi
    broken="$(assets broken)"
    while read -r name; do
      if [[ -n "$name" ]]; then
        echo "==> $name was only partly uploaded and will be made again"
        gh release delete-asset "$RELEASE" "$name" --yes
      fi
    done <<< "$broken"
    there="$(assets)"
    if [[ -z "$there" ]]; then
      echo "==> no tables yet - they will be made from the archive"
      exit 0
    fi
    mkdir -p "$CACHE/tables" "$CACHE/raw-parts"
    gh release download "$RELEASE" --pattern '*.parquet' --dir "$CACHE/tables" --clobber
    if grep -q '^raw-parts-' <<< "$there"; then
      gh release download "$RELEASE" --pattern 'raw-parts-*.tar' --dir "$CACHE" --clobber
      for tar in "$CACHE"/raw-parts-*.tar; do
        tar -xf "$tar" -C "$CACHE/raw-parts"
        rm "$tar"
      done
    fi
    echo "==> $(wc -l <<< "$there") files from the release"
    ;;
  model)
    file="${2:?usage: $0 model FILE}"
    if fetch_branch; then
      mkdir -p "$(dirname "$file")"
      git show "$REF:$MODEL" > "$file.part"
      mv "$file.part" "$file"
      echo "==> model as of $(git log -1 --format=%cs "$REF")"
    else
      echo "==> no '$BRANCH' branch yet"
    fi
    ;;
  store)
    files=("$CACHE"/tables/{moments,usual,fetches}-*.parquet)
    if [[ ${#files[@]} -eq 0 ]]; then
      echo "error: no tables in $CACHE" >&2
      exit 1
    fi
    there="$(assets)"
    if [[ -z "$there" ]] && ! gh release view "$RELEASE" > /dev/null 2>&1; then
      gh release create "$RELEASE" --prerelease --latest=false --title 'Data for the late-train model' \
        --notes 'Working files of `.github/workflows/delay-model.yml`, replaced by every run. Derived from Deutsche Bahn timetable data collected by [piebro/deutsche-bahn-data](https://huggingface.co/datasets/piebro/deutsche-bahn-data), CC BY 4.0.'
    fi
    tmp="$(mktemp -d "$CACHE/store.XXXXXX")"
    trap 'rm -rf "$tmp"' EXIT
    for month in "$CACHE"/raw-parts/*/; do
      month="$(basename "$month")"
      # Always the same bytes for the same files, so that an unchanged month is not sent again.
      tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \
        -cf "$tmp/raw-parts-$month.tar" -C "$CACHE/raw-parts" "$month"
      files+=("$tmp/raw-parts-$month.tar")
    done
    changed=()
    for file in "${files[@]}"; do
      sum="$(sha256sum "$file")"
      grep -qxF "$(basename "$file") sha256:${sum%% *}" <<< "$there" || changed+=("$file")
    done
    if [[ ${#changed[@]} -gt 0 ]]; then
      gh release upload "$RELEASE" "${changed[@]}" --clobber
    fi
    # Months that have left the window, and raw replies whose month is finished.
    names="$(printf '%s\n' "${files[@]##*/}")"
    gone=0
    while read -r name _; do
      if [[ -n "$name" ]] && ! grep -qxF "$name" <<< "$names"; then
        gh release delete-asset "$RELEASE" "$name" --yes
        gone=$((gone + 1))
      fi
    done <<< "$there"
    echo "==> ${#changed[@]} files sent, $gone deleted, ${#files[@]} in all"
    ;;
  push)
    for file in "$MODEL" "$LOG"; do
      if [[ ! -s "$file" ]]; then
        echo "error: no $file" >&2
        exit 1
      fi
    done
    parent=()
    if git rev-parse --quiet --verify "$REF" > /dev/null; then
      parent=(-p "$REF")
    fi
    # Built without touching the checkout or its index. The parent is what `pull` read, so if
    # anyone else has written since, the push is refused rather than losing their model.
    tree="$(
      for file in "$LOG" "$MODEL"; do
        printf '100644 blob %s\t%s\n' "$(git hash-object -w "$file")" "$(basename "$file")"
      done | git mktree
    )"
    tree="$(printf '040000 tree %s\tdata\n' "$tree" | git mktree)"
    if [[ ${#parent[@]} -gt 0 && "$(git rev-parse "$REF^{tree}")" == "$tree" ]]; then
      echo "==> no change to the model"
      exit 0
    fi
    commit="$(git commit-tree "$tree" "${parent[@]}" -m "Refresh the late-train model on $(date -u +%F)")"
    for attempt in 1 2 3 4; do
      if git push origin "$commit:refs/heads/$BRANCH"; then
        git update-ref "$REF" "$commit"
        exit 0
      fi
      sleep "${DELAY_MODEL_RETRY_S:-$((2 ** attempt))}"
    done
    echo "error: could not push the model after four attempts" >&2
    exit 1
    ;;
  *)
    echo "usage: $0 pull|model FILE|store|push" >&2
    exit 2
    ;;
esac
