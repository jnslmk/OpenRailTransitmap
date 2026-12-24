#!/usr/bin/env bash
# Data steps for each month given, two months at a time (about 1.5 GB of memory each).
#   run.sh 2026-10 2026-11
set -euo pipefail
cd "$(dirname "$0")"
export CACHE="${DELAY_CACHE:-$HOME/.cache/delay-propagation}"
export REPO=https://huggingface.co/datasets/piebro/deutsche-bahn-data/resolve/main
mkdir -p "$CACHE/monthly" "$CACHE/change" "$CACHE/tables"

fetch() { # folder on Hugging Face, local folder, month
  local file="$CACHE/$2/data-$3.parquet"
  [ -s "$file" ] || { curl -sfL --retry 5 -o "$file.part" "$REPO/$1/data-$3.parquet" && mv "$file.part" "$file"; }
}
month() {
  set -euo pipefail
  fetch monthly_processed_data monthly "$1"
  fetch monthly_processed_data_change change "$1"
  py() { uv run --no-project --with duckdb python "$@"; }
  compgen -G "$CACHE/tables/stops-$1*.parquet" >/dev/null || py extract.py "$1"
  [ -s "$CACHE/tables/pairs-$1.parquet" ] || py turnarounds.py "$1"
  compgen -G "$CACHE/tables/samples-$1.*.parquet" >/dev/null || py samples.py "$1"
  compgen -G "$CACHE/tables/hist-$1.*.parquet" >/dev/null || py history.py "$1"
}
export -f fetch month
printf '%s\n' "$@" | xargs -P2 -I{} bash -c 'month {}'
