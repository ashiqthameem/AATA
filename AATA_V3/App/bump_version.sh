#!/bin/bash
# Bump the frontend cache-busting version in every place it appears, atomically.
#
# Why this exists: AATA.html loads AATA_App.js?v=X, and AATA_App.js in turn imports
# AATA_Core.js?v=X, AATA_Widgets.js?v=X and AATA_Screens.js?v=X. The browser caches each module URL
# separately, so editing AATA_Core.js without changing its query string leaves the page
# running the old file — a real bug that was hard to find.
#
# Bumping these by hand means editing four sites across two files. During one session
# that drifted from 3.11.0 to 3.13.0 with the test suite left pinned at 3.11.0, which is
# the same class of failure this script prevents.
#
# Usage:  ./bump_version.sh 3.14.0
#         ./bump_version.sh          # auto-increments the patch number
#
# Tests do NOT need updating: Tests/module_specifiers.js reads the version straight out
# of AATA_App.js, so they follow whatever the app actually loads.

set -euo pipefail
cd "$(dirname "$0")"

current=$(grep -o 'AATA_App\.js?v=[0-9.]*' AATA.html | head -1 | sed 's/.*v=//')
if [ -z "$current" ]; then
  echo "error: could not read the current version from AATA.html" >&2
  exit 1
fi

if [ $# -ge 1 ]; then
  next="$1"
else
  major=${current%%.*}; rest=${current#*.}; minor=${rest%%.*}; patch=${rest#*.}
  next="${major}.${minor}.$((patch + 1))"
fi

if ! printf '%s' "$next" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "error: '$next' is not a MAJOR.MINOR.PATCH version" >&2
  exit 1
fi

# Every file that carries a versioned reference, not just the entry points. Modules import
# each other directly: AATA_Widgets.js imports AATA_Core.js on its own line. That line was once
# outside this script's reach and drifted to 3.11.0 while AATA_App.js moved to 3.18.1 — and
# because the browser keys a module by its full URL, the page then loaded *two* copies of
# AATA_Core. AATA_AI is `new AIEngine()`, a singleton, so each copy got its own engine with its
# own backend session token.
FILES=(AATA.html AATA_App.js AATA_Widgets.js AATA_Screens.js)
PATTERN='(AATA_[A-Za-z]+\.js|AATA\.css)\?v=[0-9.]+'

for file in "${FILES[@]}"; do
  [ -f "$file" ] || { echo "error: $file not found" >&2; exit 1; }
  perl -pi -e "s/(AATA_[A-Za-z]+\.js\?v=)[0-9.]+/\${1}$next/g; s/(AATA\.css\?v=)[0-9.]+/\${1}$next/g" "$file"
done

echo "version $current -> $next"
grep -Eo "$PATTERN" "${FILES[@]}" | sed 's/^/  /'

remaining=$(grep -Eo "$PATTERN" "${FILES[@]}" | grep -v "=$next" || true)
if [ -n "$remaining" ]; then
  echo "error: some references did not update:" >&2
  echo "$remaining" >&2
  exit 1
fi
