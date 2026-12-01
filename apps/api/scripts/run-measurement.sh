#!/usr/bin/env bash
set -euo pipefail

# Improvement_Run measurement for improve/2026-11-28.
# Runs scene evals at two commits (scenes-only, then with instruction change)
# so the before/after scorecards can be compared.

BEFORE_COMMIT="6552913"   # Slip_Scene fixtures only
AFTER_COMMIT="b360d38"    # + shared-instruction change
BRANCH="improve/2026-11-28"

SLIP_SCENES="reports-already-reported reports-already-reported-other narrates-every-update narrates-every-update-other"
RUNS=3

OUT="${1:-scene-measurement}"
BEFORE_DIR="$OUT/before-scorecard"
AFTER_DIR="$OUT/after-scorecard"

mkdir -p "$BEFORE_DIR" "$AFTER_DIR"

echo "=== BEFORE SCORECARD (commit $BEFORE_COMMIT) ==="
git checkout "$BEFORE_COMMIT"
SHA=$(git rev-parse --short HEAD)
echo "$SHA" > "$BEFORE_DIR/commit-id.txt"
echo "Checked out $SHA"

npm run build

echo "Running demo set (8 scenes × $RUNS runs)..."
npm run scene:eval -- --scene demo --runs "$RUNS" --out "$BEFORE_DIR"

for scene in $SLIP_SCENES; do
  echo "Running $scene ($RUNS runs)..."
  npm run scene:eval -- --scene "$scene" --runs "$RUNS" --out "$BEFORE_DIR"
done

echo "Before scorecard complete. Commit: $SHA"

echo ""
echo "=== AFTER SCORECARD (commit $AFTER_COMMIT) ==="
git checkout "$AFTER_COMMIT"
SHA=$(git rev-parse --short HEAD)
echo "$SHA" > "$AFTER_DIR/commit-id.txt"
echo "Checked out $SHA"

npm run build

echo "Running demo set (8 scenes × $RUNS runs)..."
npm run scene:eval -- --scene demo --runs "$RUNS" --out "$AFTER_DIR"

for scene in $SLIP_SCENES; do
  echo "Running $scene ($RUNS runs)..."
  npm run scene:eval -- --scene "$scene" --runs "$RUNS" --out "$AFTER_DIR"
done

echo "After scorecard complete. Commit: $SHA"

git checkout "$BRANCH"

echo ""
echo "=== MEASUREMENT COMPLETE ==="
echo "Before: $BEFORE_DIR (commit $(cat "$BEFORE_DIR/commit-id.txt"))"
echo "After:  $AFTER_DIR (commit $(cat "$AFTER_DIR/commit-id.txt"))"
