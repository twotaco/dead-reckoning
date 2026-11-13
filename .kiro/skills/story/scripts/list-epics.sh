#!/bin/sh
# Lists the epics in docs/epics/ in one call: file, name, status and the
# first line of the epic's description. Prints "No epics yet." when empty.

root="${1:-.}"
epics="$root/docs/epics"
count=0

for page in "$epics"/*.md; do
  [ -f "$page" ] || continue
  base=$(basename "$page")
  [ "$base" = "README.md" ] && continue
  [ "$base" = "standalone.md" ] && continue

  name=$(grep -m1 '^# ' "$page" | sed 's/^# //')
  status=$(grep -m1 '^Status:' "$page" | sed 's/^Status:[[:space:]]*//')
  summary=$(awk '
    /^## (The epic|Press release)/ { on = 1; next }
    /^## / { on = 0 }
    on && NF { print; exit }
  ' "$page" | sed 's/\*\*//g')

  echo "- $name [${status:-no status}] (docs/epics/$base)"
  [ -n "$summary" ] && echo "  $summary"
  count=$((count + 1))
done

[ "$count" -gt 0 ] || echo "No epics yet."
exit 0
