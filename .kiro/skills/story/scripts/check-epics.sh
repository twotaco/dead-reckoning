#!/bin/sh
# Lists Kiro specs that are in no epic and not marked standalone.
# A spec counts as placed when any page in docs/epics/ (except README.md)
# links to its folder, for example ../../.kiro/specs/my-feature/.
# Prints nothing when every spec is placed. Always exits 0.

root="${1:-.}"
specs="$root/.kiro/specs"
epics="$root/docs/epics"

[ -d "$specs" ] || exit 0

missing=""
for dir in "$specs"/*/; do
  [ -d "$dir" ] || continue
  name=$(basename "$dir")
  found=0
  for page in "$epics"/*.md; do
    [ -f "$page" ] || continue
    [ "$(basename "$page")" = "README.md" ] && continue
    if grep -qF "specs/$name/" "$page" || grep -qF "specs/$name)" "$page"; then
      found=1
      break
    fi
  done
  [ "$found" -eq 1 ] || missing="$missing $name"
done

[ -n "$missing" ] || exit 0

echo "These specs are in no epic and are not listed in docs/epics/standalone.md:"
for name in $missing; do
  echo "  - .kiro/specs/$name/"
done
echo "Use the story skill to place each one in an epic, or list it as standalone."
exit 0
