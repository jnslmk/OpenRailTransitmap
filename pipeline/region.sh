# The active region, for fetch.sh and extract.sh to source: REGION, or the
# committed default. Minimal YAML read - the file is a fixed, known shape.
REGIONS_FILE="${REGIONS_FILE:-config/regions.yaml}"
ACTIVE="${REGION:-$(grep -E '^active:' "$REGIONS_FILE" | awk '{print $2}')}"
