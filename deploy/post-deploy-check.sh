#!/usr/bin/env bash
# Post-deploy check for https://fushift.fun/zlatnik/. Read-only (HTTP GET/HEAD only). Exits 1 if any check fails.
set -uo pipefail
BASE=${BASE:-https://fushift.fun/zlatnik}
MAX_AGE_MIN=${MAX_AGE_MIN:-60}
fail=0
ok()  { echo "PASS $*"; }
bad() { echo "FAIL $*"; fail=1; }

code=$(curl -sI -o /dev/null -w '%{http_code}' "$BASE/")
if [ "$code" = "200" ]; then ok "page $BASE/ -> $code"; else bad "page $BASE/ -> $code (expected 200)"; fi

code=$(curl -sI -o /dev/null -w '%{http_code}' "$BASE/fetch.php")
if [ "$code" = "403" ]; then ok "fetch.php over the web -> $code"; else bad "fetch.php over the web -> $code (expected 403)"; fi

tmp=$(mktemp)
code=$(curl -s -o "$tmp" -w '%{http_code}' "$BASE/data/data.json")
if [ "$code" = "200" ]; then
  if python3 - "$tmp" "$MAX_AGE_MIN" <<'PY'
import json, sys
from datetime import datetime, timezone
d = json.load(open(sys.argv[1]))
gen = datetime.fromisoformat(d["generatedAt"])
age = (datetime.now(timezone.utc) - gen).total_seconds() / 60
print(f"generatedAt {d['generatedAt']}, age {age:.0f} min, resorts {len(d.get('resorts', {}))}")
sys.exit(0 if age <= float(sys.argv[2]) else 1)
PY
  then ok "data/data.json fresh"; else bad "data/data.json older than $MAX_AGE_MIN min or unreadable"; fi
else
  bad "data/data.json -> HTTP $code"
fi
command rm -f "$tmp"

[ $fail = 0 ] && echo "POST-DEPLOY OK" || echo "POST-DEPLOY FAILED"
exit $fail
