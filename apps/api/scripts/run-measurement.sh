#!/usr/bin/env bash
set -euo pipefail

# Improvement_Run measurement: plays the Demo_Set and the Slip_Scenes at two commits, three runs each,
# so the before and after scorecards can be compared.
#
# Usage: bash apps/api/scripts/run-measurement.sh <before-commit> <after-commit> <out-dir> [slip-scene ...]
#   before-commit  the Slip_Scenes without the instruction change
#   after-commit   the same, with the instruction change
#   out-dir        where before-scorecard/ and after-scorecard/ are written
#   slip-scene     scene names in apps/api/scripts/scenes (without .json)
#
# Each commit is played in its own temporary checkout, so the current checkout's branch and files are
# never switched. Each scorecard folder records the commit it was played on in commit-id.txt.
# Needs `gcloud auth print-access-token` (the Mates run on Gemini) and AWS credentials (the Judge is on Bedrock).

if [ $# -lt 3 ]; then
  sed -n 7,11p "$0"
  exit 1
fi

BEFORE_COMMIT="$1"
AFTER_COMMIT="$2"
OUT="$(mkdir -p "$3" && cd "$3" && pwd)"
shift 3
SLIP_SCENES="$*"
RUNS=3
REPO="$(git rev-parse --show-toplevel)"

measure() {
  local label="$1" commit="$2"
  local dir="$OUT/$label-scorecard"
  local tree
  tree="$(mktemp -d)"
  mkdir -p "$dir"
  git -C "$REPO" worktree add --detach "$tree" "$commit"
  (
    cd "$tree"
    git rev-parse --short HEAD > "$dir/commit-id.txt"
    echo "=== $label: $(cat "$dir/commit-id.txt") ==="
    npm ci --prefer-offline --no-audit --no-fund
    npm run build
    npm run scene:eval -- --scene demo --runs "$RUNS" --out "$dir"
    for scene in $SLIP_SCENES; do
      npm run scene:eval -- --scene "$scene" --runs "$RUNS" --out "$dir"
    done
  )
  git -C "$REPO" worktree remove --force "$tree"
}

measure before "$BEFORE_COMMIT"
measure after "$AFTER_COMMIT"

echo "Before: $OUT/before-scorecard (commit $(cat "$OUT/before-scorecard/commit-id.txt"))"
echo "After:  $OUT/after-scorecard (commit $(cat "$OUT/after-scorecard/commit-id.txt"))"
