#!/usr/bin/env bash
# Tests for the scripts that decide what gets published (.github/scripts/): deployable-ref.sh, live-commit.sh and
# check-data-commit.sh. Builds a throw-away git repository and a throw-away "published site" (a local web server that
# serves version.json), then plays the situations the workflows meet. Also the intranet mirror's monitoring probe
# (scripts/mirror/safetravel-sync.sh --check) on a throw-away state directory.
#
#   bash tests/deploy-scripts.test.sh        needs bash, git, curl, python3; no network
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
W=$(mktemp -d)
SERVER=""
cleanup() { [ -z "$SERVER" ] || kill "$SERVER" 2>/dev/null || true; rm -rf "$W"; }
trap cleanup EXIT
export NO_PROXY=127.0.0.1 no_proxy=127.0.0.1 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null

pass=0; fail=0
ok() { echo "PASS  $1"; pass=$((pass + 1)); }
no() { echo "FAIL  $1 — $2"; fail=$((fail + 1)); }
expect() { if [ "$2" = "$3" ]; then ok "$1"; else no "$1" "got '$2', wanted '$3'"; fi; }

# ---- a repository like ours: site code, data, the scripts
O=$W/origin
git init -q -b main "$O"
git -C "$O" config user.name t; git -C "$O" config user.email t@example.invalid
git -C "$O" config uploadpack.allowAnySHA1InWant true      # GitHub serves any reachable commit by id; so does this one
mkdir -p "$O/web/data" "$O/data" "$O/.github/scripts" "$O/docs"
cp "$ROOT"/.github/scripts/{deployable-ref,live-commit,check-data-commit}.sh "$O/.github/scripts/"
echo 'console.log(1)' > "$O/web/app.js"; echo '{"n":1}' > "$O/web/data/meta.json"; echo db1 > "$O/data/safetravel.db"; echo doc > "$O/docs/a.md"
commit() { git -C "$O" add -A; git -C "$O" commit -q -m "$1"; git -C "$O" rev-parse HEAD; }
C0=$(commit "site: first version")

# ---- the published site
mkdir -p "$W/site"
PORT=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
python3 -m http.server --bind 127.0.0.1 --directory "$W/site" "$PORT" >/dev/null 2>&1 &
SERVER=$!
SITE=http://127.0.0.1:$PORT
for _ in $(seq 1 50); do curl -s -o /dev/null "$SITE/" && break; sleep 0.1; done
publish() { printf '{"code": "x", "commit": "%s"}\n' "$1" > "$W/site/version.json"; }
# ...and a stand-in for the two GitHub API answers the script asks for (same local server, canned files)
export GITHUB_REPOSITORY=o/r GITHUB_API_URL=$SITE/api
API=$W/site/api/repos/o/r
mkdir -p "$API/actions/workflows/deploy-pages.yml" "$API/compare"
ran() { if [ -n "${1:-}" ]; then printf '{"workflow_runs": [{"head_sha": "%s"}]}\n' "$1" > "$API/actions/workflows/deploy-pages.yml/runs"; else rm -f "$API/actions/workflows/deploy-pages.yml/runs"; fi; }
# what GitHub's compare answers for two commits of the test repository (b seen from a)
relate() {
  local a=$1 b=$2 s
  if [ "$a" = "$b" ]; then s=identical
  elif git -C "$O" merge-base --is-ancestor "$a" "$b" 2>/dev/null; then s=ahead
  elif git -C "$O" merge-base --is-ancestor "$b" "$a" 2>/dev/null; then s=behind
  else s=diverged; fi
  printf '{"status": "%s"}\n' "$s" > "$API/compare/$a...$b"
}

# run deployable-ref.sh the way a workflow does: a fresh shallow checkout of main
decide() { # -> "ok mode commit head-after file-content"
  rm -rf "$W/work" "$W/out" "$API/compare"; mkdir -p "$API/compare"
  local l r
  l=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get("commit", ""))' "$W/site/version.json" 2>/dev/null || true)
  r=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["workflow_runs"][0]["head_sha"])' "$API/actions/workflows/deploy-pages.yml/runs" 2>/dev/null || true)
  if [[ "$l" =~ ^[0-9a-f]{40}$ ]] && [[ "$r" =~ ^[0-9a-f]{40}$ ]] && git -C "$O" cat-file -e "$l" 2>/dev/null; then relate "$l" "$r"; fi
  git clone -q --depth 1 "file://$O" "$W/work"
  ( cd "$W/work" && GITHUB_OUTPUT=$W/out .github/scripts/deployable-ref.sh "$SITE" >"$W/log" 2>&1 )
  local k v okv="" mode="" commit=""
  while IFS='=' read -r k v; do case "$k" in ok) okv=$v ;; mode) mode=$v ;; commit) commit=$v ;; esac; done < "$W/out"
  echo "$okv $mode $commit $(git -C "$W/work" rev-parse HEAD) $(cat "$W/work/web/app.js")"
}

echo "== deployable-ref.sh"
publish "$C0"; ran "$C0"
expect "main is what is live: publish main" "$(decide)" "true main $C0 $C0 console.log(1)"

echo '{"n":2}' > "$O/web/data/meta.json"; echo db2 > "$O/data/safetravel.db"
D1=$(commit "data: refresh")
expect "only data changed since the live version: publish main" "$(decide)" "true main $D1 $D1 console.log(1)"

publish "$D1"
echo 'console.log(2)' > "$O/web/app.js"
C2=$(commit "site: new code, not yet through Deploy Pages")
expect "code changed since the live version: publish the live commit again" "$(decide)" "true checked $D1 $D1 console.log(1)"
if grep -q '::warning title=Publishing the last checked version' "$W/log" && grep -q '  web/app.js' "$W/log"; then ok "…and the run says why, naming the file"; else no "warning text" "$(cat "$W/log")"; fi

echo '{"n":3}' > "$O/web/data/meta.json"
D3=$(commit "data: refresh")
expect "unpublished code plus newer data: still the live commit" "$(decide)" "true checked $D1 $D1 console.log(1)"

echo doc2 > "$O/docs/a.md"
C4=$(commit "docs only")
expect "a docs-only change also waits for Deploy Pages" "$(decide | cut -d' ' -f1-3)" "true checked $D1"

publish "$C4"; ran "$C4"
expect "Deploy Pages published it: publish main again" "$(decide)" "true main $C4 $C4 console.log(2)"

# the two sources can each lag for a moment after a deploy; a stale one must not pull the site back
publish "$D1"; ran "$C4"
expect "version.json still shows the older commit, the run record is newer: publish main (no step back)" "$(decide)" "true main $C4 $C4 console.log(2)"
publish "$C4"; ran "$C0"
expect "the run record lags, version.json is newer: publish main" "$(decide)" "true main $C4 $C4 console.log(2)"
publish "$D1"; ran ""
expect "no run record at all: go by version.json" "$(decide | cut -d' ' -f1-3)" "true checked $D1"
rm -f "$W/site/version.json"; ran "$C4"
expect "version.json unreadable, run record there: go by the run record" "$(decide | cut -d' ' -f1-3)" "true main $C4"

rm -f "$W/site/version.json"; ran ""
expect "neither source readable: publish nothing" "$(decide | cut -d' ' -f1)" "false"
printf '{"code": "dev"}\n' > "$W/site/version.json"
expect "version.json without a commit, no run record: publish nothing" "$(decide | cut -d' ' -f1)" "false"
publish "0123456789abcdef0123456789abcdef01234567"
expect "published commit unknown to the repository: publish nothing" "$(decide | cut -d' ' -f1)" "false"
printf '{"commit": "main; rm -rf /"}\n' > "$W/site/version.json"
expect "version.json with something that is not a commit id: publish nothing" "$(decide | cut -d' ' -f1)" "false"
# a rewritten history: the live commit and the run's commit are no longer on one line
git -C "$O" checkout -q -b side "$C0"; echo side > "$O/docs/a.md"; SIDE=$(commit "side branch"); git -C "$O" checkout -q main
publish "$SIDE"; ran "$C4"
expect "live commit and run commit on different histories: publish nothing" "$(decide | cut -d' ' -f1)" "false"
publish "$C4"; ran "$C4"

echo "== check-data-commit.sh"
check() { ( cd "$O" && .github/scripts/check-data-commit.sh "$1" "$2" >"$W/log" 2>&1 && echo pass || echo refused ); }
expect "data commit that only touches data" "$(check "$C0" "$D1")" "pass"
expect "ordinary commit that touches code" "$(check "$D1" "$C2")" "pass"

echo 'console.log("injected")' > "$O/web/app.js"; echo '{"n":4}' > "$O/web/data/meta.json"
B5=$(commit "data: refresh")
expect "data commit that also changes site code" "$(check "$C4" "$B5")" "refused"
if grep -q '  web/app.js' "$W/log" && ! grep -q 'web/data/meta.json' "$W/log"; then ok "…naming the file outside data/ only"; else no "error text" "$(cat "$W/log")"; fi

echo doc3 > "$O/docs/a.md"
C6=$(commit "docs: unrelated later push")
expect "a later unrelated push, checked from the live version: still refused" "$(check "$C4" "$C6")" "refused"
expect "(checked from the previous push only, it would have slipped through)" "$(check "$B5" "$C6")" "pass"

echo 'console.log(2)' > "$O/web/app.js"
C7=$(commit "revert the code change of the data commit")
expect "the change was reverted: passes" "$(check "$C4" "$C7")" "pass"
if grep -q '::notice::data commit' "$W/log"; then ok "…with a notice"; else no "notice text" "$(cat "$W/log")"; fi

echo "x" > "$O/.github/scripts/extra.sh"; echo '{"n":5}' > "$O/web/data/meta.json"
B8=$(commit "data: adds a script")
git -C "$O" rm -q .github/scripts/extra.sh
C9=$(commit "remove the added script")
expect "a file a data commit added, removed again: passes" "$(check "$C7" "$C9")" "pass"
expect "…and is refused while it is there" "$(check "$C7" "$B8")" "refused"

echo "== safetravel-sync.sh --check (mirror monitoring)"
M=$W/mirror
mkdir -p "$M/state" "$M/releases/r1/data" "$M/www"
ln -s ../releases/r1 "$M/www/safetravel"
iso_ago() { python3 -c 'import datetime, sys; print((datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))) - datetime.timedelta(minutes=int(sys.argv[1]))).isoformat(timespec="seconds"))' "$1"; }
# meta.json like pipeline/export.py writes it (source clocks, #56): gen meta.json <minutes ago> [python run on d]
gen() {
  python3 - "$M/releases/r1/data/$1" "$(iso_ago "$2")" "${3:-}" <<'PY'
import json, sys
path, ts, mutate = sys.argv[1:4]
ok = lambda: {"url": "u", "fetched_at": ts, "attempted_at": ts, "rows": 10, "ok": True, "degraded": False}
d = {"generated_at": ts, "sources": {"alerts": ok(), "epidemics": ok(), "flights": dict(ok(), date=ts[:10])}, "degraded": []}
if mutate:
    exec(mutate)
json.dump(d, open(path, "w", encoding="utf-8"))
PY
}
# arrivals.json exactly as pipeline/arrivals.py writes it (every key pipeline/validate.py check_arrivals asks for):
#   arrgen.py <file> <now, Unix s> <minutes old> [python run on d / rows / raw to break it]
# the flight times sit around the data time, so an old file is only old, not also malformed
cat > "$W/arrgen.py" <<'PY'
import datetime, json, sys
path, now, mins = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
mutate = sys.argv[4] if len(sys.argv) > 4 else ''
tz = datetime.timezone(datetime.timedelta(hours=8))
N = datetime.datetime.fromtimestamp(now, tz).replace(second=0, microsecond=0)
G = N - datetime.timedelta(minutes=mins)
iso = lambda dt: dt.isoformat(timespec="seconds")
def row(i, at, ap="TPE", st="on_time"):
    t = G + datetime.timedelta(minutes=at)
    return {"id": "%s|NRT|CI10%d|%s" % (ap, i, t.date()), "airport": ap, "flight": "CI 10%d" % i, "airline": "CI",
            "codeshares": [], "from": "NRT", "from_zh": "成田", "from_en": "Tokyo Narita", "country": "JP", "lat": 35.76,
            "lon": 140.39, "terminal": "1", "gate": "", "checkpoint": None, "apron": "", "scheduled": iso(t)[:16] + "+08:00",
            "estimated": None, "actual": None, "status": st, "status_zh": "準時", "status_en": "On time", "aircraft": ""}
rows = [row(0, -30), row(1, 10), row(2, 60, "TSA")]
ap = lambda zh, en, n: {"name_zh": zh, "name_en": en, "lat": 25.0, "lon": 121.0, "flights": n, "checkpoints": []}
d = {"generated_at": iso(G), "source": "tdx", "endpoint": "FIDS", "tdx_updated": iso(G),
     "window": {"from": iso(G - datetime.timedelta(hours=2)), "to": iso(G + datetime.timedelta(hours=4))},
     "refresh_minutes": {"day": 10, "night": 30, "night_until": 5},
     "quota": {"month": G.strftime("%Y-%m"), "calls_month": 9, "cap_month": 9000, "day": G.strftime("%Y-%m-%d"), "calls_day": 9},
     "airports": {"TPE": ap("桃園", "Taoyuan", 2), "TSA": ap("松山", "Songshan", 1)}, "flights": rows}
raw = None
if mutate:
    exec(mutate)
with open(path, "w", encoding="utf-8") as f:
    f.write(raw if raw is not None else json.dumps(d, ensure_ascii=False))
PY
ARR=$M/releases/r1/data/arrivals.json
# the release's sources-and-licences list (#57), as pipeline/published.py writes it (only the keys --check reads)
srcjson() { python3 - "$M/releases/r1/data/sources.json" "${1:-}" <<'PY'
import json, sys
d = {"sources": {k: {"fetched_at": None} for k in ("cdc", "mofa", "mac", "cwa", "tdx")}, "degraded": [], "files": []}
if sys.argv[2]:
    exec(sys.argv[2])
json.dump(d, open(sys.argv[1], "w"))
PY
}
srcjson
arr() { python3 "$W/arrgen.py" "$ARR" "$(date +%s)" "$1" "${2:-}"; }
# what the pipeline's own contract check says about the same file: "ok" or "errors"
vcheck() { ( cd "$ROOT" && python3 -c 'import json, sys
from pipeline.validate import V, check_arrivals
v = V()
try:
    check_arrivals(v, json.load(open(sys.argv[1], encoding="utf-8")))
except Exception:
    v.err("arrivals.json", "unreadable")
print("errors" if v.errors else "ok")' "$1" 2>/dev/null || echo errors ); }
mcheck() { # prints "<exit code> <first word>" and keeps the full line in $W/log
  local rc=0
  SAFETRAVEL_CONF=/dev/null BASE=$M bash "$ROOT/scripts/mirror/safetravel-sync.sh" --check >"$W/log" 2>&1 || rc=$?
  echo "$rc $(cut -d' ' -f1 "$W/log")"
}
astate() { sed -n 's/^  arrivals \{1,\}[A-Z]\{1,\} \{1,\}\([A-Z]\{1,\}\): .*/\1/p; s/^  arrivals \{1,\}OK .*/OK/p' "$W/log"; }
touch "$M/state/last_success"; gen meta.json 60; arr 5
expect "the test file follows the data contract (pipeline/validate.py check_arrivals)" "$(vcheck "$ARR")" "ok"
expect "site and arrivals fresh: OK" "$(mcheck)" "0 OK"
if grep -q 'arrivals 5 min old' "$W/log"; then ok "…and it reports the arrivals age"; else no "arrivals age" "$(cat "$W/log")"; fi
arr 180
expect "site fresh, arrivals 3 h old (download failing, old copy kept): WARNING" "$(mcheck)" "1 WARNING"
if grep -q 'arrivals board stale' "$W/log" && [ "$(astate)" = STALE ]; then ok "…state STALE, naming the arrivals board"; else no "stale text" "$(cat "$W/log")"; fi
rm "$ARR"
expect "site fresh, arrivals.json missing: WARNING" "$(mcheck)" "1 WARNING"
if [ "$(astate)" = MISSING ]; then ok "…state MISSING"; else no "missing state" "$(cat "$W/log")"; fi
echo 'not json' > "$ARR"
expect "site fresh, arrivals.json unreadable: WARNING" "$(mcheck)" "1 WARNING"
if [ "$(astate)" = INVALID ]; then ok "…state INVALID (not MISSING)"; else no "unreadable state" "$(cat "$W/log")"; fi
rm "$ARR"
expect "ARR_WARN_MIN=0 turns the arrivals check off" "$(ARR_WARN_MIN=0 mcheck)" "0 OK"
arr 2
expect "arrivals recovered: OK again" "$(mcheck)" "0 OK"

echo "== safetravel-sync.sh --check: hostile arrivals.json with a fresh time is INVALID, not OK (#49)"
# badarr <label> <mutation> <text the arrivals line must contain> [also invalid for pipeline/validate.py: yes|no]
badarr() {
  arr 3 "$2"
  local r; r=$(mcheck)
  if [ "$r" = "1 WARNING" ] && [ "$(astate)" = INVALID ] && grep -qF -- "$3" "$W/log" && grep -q "check the airport's own flight information" "$W/log"; then
    ok "arrivals fresh but $1: INVALID — $3"
  else no "arrivals fresh but $1" "got '$r' state '$(astate)': $(grep '^  arrivals' "$W/log")"; fi
  if [ "${4:-yes}" = yes ]; then expect "…and the pipeline's own contract check rejects it too" "$(vcheck "$ARR")" "errors"; fi
}
badarr "a JSON array" 'raw = json.dumps([d])' "is not a JSON object (list)"
badarr "an empty object" 'raw = "{}"' "is not tdx"
badarr "an HTML error page served with 200" 'raw = "<!doctype html><title>502</title>Bad gateway"' "is an HTML page, not JSON"
badarr "a truncated download" 'raw = json.dumps(d)[:400]' "is not valid JSON"
badarr "an empty file" 'raw = ""' "is not valid JSON (empty file)"
badarr "airports missing" 'del d["airports"]' "arrivals.json has no airports"
badarr "airports empty" 'd["airports"] = {}' "arrivals.json has no airports"
badarr "airports a list" 'd["airports"] = [1]' "arrivals.json has no airports"
badarr "flights not a list" 'd["flights"] = {"TPE": rows}' "flights is not a list"
badarr "a row without a flight number" 'rows[1]["flight"] = ""' "1 of 3 flight rows are unusable (first #1: no flight number)"
badarr "a row without an id" 'del rows[0]["id"]' "(first #0: no id)"
badarr "duplicate ids" 'rows[1]["id"] = rows[0]["id"]' "(first #1: duplicate id"
badarr "a row without a time" 'del rows[0]["scheduled"]' "(first #0: scheduled time None not ISO"
badarr "a time without a timezone" 'rows[0]["scheduled"] = rows[0]["scheduled"][:16]' "not ISO with a UTC offset"
badarr "an impossible date" 'rows[0]["scheduled"] = "2026-99-99T99:99+08:00"' "not ISO with a UTC offset" no
badarr "a row for an airport not listed" 'rows[2]["airport"] = "KHH"' "(first #2: airport 'KHH' not listed)"
badarr "a row without an origin airport" 'rows[0]["from"] = ""' "(first #0: origin '' is not an IATA code)"
badarr "an unknown status" 'rows[0]["status"] = "kaboom"' "(first #0: status 'kaboom' unknown)"
badarr "every flight 6 h in the past" 'for r in rows: r["scheduled"] = iso(G - datetime.timedelta(hours=6))[:16] + "+08:00"' "3 of 3 flight rows are unusable (first #0: time"
badarr "every flight 3 days ahead" 'for r in rows: r["scheduled"] = iso(G + datetime.timedelta(days=3))[:16] + "+08:00"' "outside the window"
badarr "airport counts disagree with the rows" 'd["airports"]["TPE"]["flights"] = 40' "airport flight counts do not match the rows: TPE says 40, rows 2"
badarr "no flights at all (busy hour)" 'd["flights"] = []; d["airports"]["TPE"]["flights"] = 0; d["airports"]["TSA"]["flights"] = 0' "lists 0 flights at TPE in its window" no
badarr "every flight cancelled" 'for r in rows: r["status"] = "cancelled"' "lists 2 flights at TPE, 2 of them cancelled" no
badarr "no window" 'del d["window"]' "arrivals.json has no window"
badarr "window reversed" 'd["window"] = {"from": d["window"]["to"], "to": d["window"]["from"]}' "is empty, reversed or longer than 24 h"
badarr "window of yesterday around a fresh time" 'd["window"] = {k: iso(datetime.datetime.fromisoformat(v) - datetime.timedelta(days=1)) for k, v in d["window"].items()}; [r.update(scheduled=iso(datetime.datetime.fromisoformat(r["scheduled"]) - datetime.timedelta(days=1))) for r in rows]' "does not contain its own generated_at"
badarr "generated_at without a timezone" 'd["generated_at"] = d["generated_at"][:19]' "generated_at '"
badarr "generated_at 3 h in the future" 'd["generated_at"] = d["tdx_updated"] = iso(G + datetime.timedelta(hours=3))' "generated_at" no
badarr "tdx_updated not a time" 'd["tdx_updated"] = "yesterday"' "tdx_updated 'yesterday' is not an ISO time"
badarr "source not the expected one" 'd["source"] = "fixture"' "source 'fixture' is not tdx / tdx-anon"
badarr "refresh_minutes missing" 'del d["refresh_minutes"]' "has no refresh_minutes"
badarr "refresh_minutes 0" 'd["refresh_minutes"].update(day=0, night=0)' "refresh_minutes.day 0 is not a whole number of minutes 1-180"
badarr "refresh_minutes negative" 'd["refresh_minutes"].update(day=-10)' "refresh_minutes.day -10"
badarr "refresh_minutes 99999 (never stale)" 'd["refresh_minutes"].update(day=99999, night=99999)' "refresh_minutes.day 99999" no
badarr "night_until not an hour" 'd["refresh_minutes"]["night_until"] = 30' "night_until 30 is not an hour 0-23"
badarr "a huge file" 'd["pad"] = "x" * 3_000_000' "over ARR_MAX_KB=2048 (not read)"
arr 3 'd["refresh_minutes"].update(day=99999); d["generated_at"] = d["tdx_updated"] = iso(G - datetime.timedelta(hours=3)); d["window"] = {"from": iso(G - datetime.timedelta(hours=5)), "to": iso(G + datetime.timedelta(hours=1))}'
mcheck >/dev/null
if grep -qE '^  arrivals .*INVALID: .*99999.*limit (25|65) min.*also stale' "$W/log"; then ok "an absurd refresh_minutes does not stretch the limit: the default cadence is used and the file is also stale"; else no "absurd refresh" "$(grep '^  arrivals' "$W/log")"; fi
arr 3 'd["tdx_updated"] = iso(G - datetime.timedelta(hours=3))'
expect "generated_at fresh but tdx_updated 3 h old: WARNING" "$(mcheck)" "1 WARNING"
if [ "$(astate)" = STALE ] && grep -q 'arrivals 183 min old' "$W/log"; then ok "…STALE, aged by tdx_updated as the board does"; else no "tdx age" "$(grep '^  arrivals' "$W/log")"; fi
arr 3 'd["flights"] = rows[:1]; d["airports"]["TSA"]["flights"] = 0; d["airports"]["TPE"]["flights"] = 1'
expect "a single flight is enough by default" "$(mcheck)" "0 OK"
expect "ARR_MIN_FLIGHTS=5 asks for more" "$(ARR_MIN_FLIGHTS=5 mcheck)" "1 WARNING"
arr 3 'd["flights"] = []; d["airports"]["TPE"]["flights"] = 0; d["airports"]["TSA"]["flights"] = 0'
expect "ARR_MIN_FLIGHTS=0 accepts an empty but well-formed file" "$(ARR_MIN_FLIGHTS=0 mcheck)" "0 OK"
arr 3 'del d["airports"]'
expect "…but not a malformed one" "$(ARR_MIN_FLIGHTS=0 mcheck)" "1 WARNING"
arr 2
expect "valid flights again: OK" "$(mcheck)" "0 OK"
arr 180; touch -d '3 hours ago' "$M/state/last_success"
expect "sync itself 3 h old and arrivals stale: still CRITICAL" "$(mcheck)" "2 CRITICAL"

echo "== safetravel-sync.sh --check: each airport's count against its own rows, not only the total (#49 r6)"
touch "$M/state/last_success"
# every case keeps the TOTAL right (sum of the airports' counts == number of rows); each breaks one per-airport fact
badarr "counts swapped (TPE 1, TSA 2; rows 2 TPE + 1 TSA, total 3)" 'd["airports"]["TPE"]["flights"] = 1; d["airports"]["TSA"]["flights"] = 2' "do not match the rows: TPE says 1, rows 2, TSA says 2, rows 1"
badarr "every row TPE while TSA claims 1 (total 3)" 'rows[2]["airport"] = "TPE"' "TPE says 2, rows 3, TSA says 1, rows 0"
badarr "every row TSA while TPE claims 2 (total 3)" '[r.update(airport="TSA") for r in rows]' "TPE says 2, rows 0, TSA says 1, rows 3"
badarr "TPE 100 / KHH 29 with 129 rows that are all TPE (total 129)" 'd["airports"] = {"TPE": ap("桃園", "Taoyuan", 100), "KHH": ap("高雄", "Kaohsiung", 29)}; d["flights"] = [row(i, -60 + i) for i in range(129)]' "KHH says 29, rows 0, TPE says 100, rows 129"
arr 3 '[r.update(airport="TSA") for r in rows]'
expect "…the same file with ARR_AIRPORT empty: still INVALID (the counts, not the airport)" "$(ARR_AIRPORT= mcheck)" "1 WARNING"
badarr "a row whose airport is missing (total kept by TSA 2)" 'del rows[0]["airport"]; d["airports"]["TPE"]["flights"] = 1; d["airports"]["TSA"]["flights"] = 2' "(first #0: airport None not listed)"
badarr "a row of an airport not listed (total kept)" 'rows[2]["airport"] = "RMQ"' "(first #2: airport 'RMQ' not listed)"
badarr "a count as a string" 'd["airports"]["TPE"]["flights"] = "2"' "airport 'TPE' has no valid flight count"
badarr "a count as a float" 'd["airports"]["TPE"]["flights"] = 2.0' "airport 'TPE' has no valid flight count"
badarr "a count true (== 1 in Python)" 'd["airports"]["TSA"]["flights"] = True' "airport 'TSA' has no valid flight count"
badarr "a negative count balanced by another (TPE 4, TSA -1)" 'd["airports"]["TPE"]["flights"] = 4; d["airports"]["TSA"]["flights"] = -1' "airport 'TSA' has no valid flight count"
badarr "an airport key with a newline (TSA\\n)" 'd["airports"]["TSA\n"] = d["airports"].pop("TSA"); rows[2]["airport"] = "TSA\n"' "airport key 'TSA\\n' is not an IATA code"
badarr "an origin with a newline (NRT\\n)" 'rows[0]["from"] = "NRT\n"' "(first #0: origin 'NRT\\n' is not an IATA code)"
badarr "a time with a newline" 'rows[0]["scheduled"] += "\n"' "not ISO with a UTC offset"
badarr "rows out of time order" 'rows.reverse()' "out of time order"
badarr "a window longer than 24 h around its flights" 'd["window"]["from"] = iso(G - datetime.timedelta(hours=30))' "longer than 24 h"
# the rest of the data contract: what the validator refuses, the mirror does not call usable (#49 r6)
badarr "a row without from_zh" 'del rows[0]["from_zh"]' "(first #0: no from_zh)"
badarr "a gate that is a number" 'rows[0]["gate"] = 5' "(first #0: gate 5 is not text)"
badarr "codeshares not sorted" 'rows[0]["codeshares"] = ["Z 1", "A 1"]' "codeshares"
badarr "a domestic origin (country TW)" 'rows[0]["country"] = "TW"' "a domestic flight (country TW)"
badarr "latitude 200" 'rows[0]["lat"] = 200' "out of range"
badarr "checkpoint E" 'rows[0]["checkpoint"] = "E"' "checkpoint 'E' not A-D"
badarr "an airport without a name" 'd["airports"]["TSA"]["name_en"] = ""' "airport TSA has no name"
badarr "no tdx_updated key" 'del d["tdx_updated"]' "has no tdx_updated"
badarr "no quota" 'del d["quota"]' "has no quota"
badarr "quota day outside its month" 'd["quota"]["day"] = "1999-01-01"' "is not a valid call counter"
arr 3 'd["note"] = "added later"; rows[0]["belt_colour"] = "red"'
expect "a key the contract does not know yet: the mirror still accepts it (its script is updated by hand)" "$(mcheck)" "0 OK"
expect "…while the pipeline's validator refuses it (it must not publish one by mistake)" "$(vcheck "$ARR")" "errors"
# ARR_MIN_FLIGHTS counts the flights of ARR_AIRPORT (the board's airport) that are not cancelled
badarr "TPE's flights all cancelled, TSA's not" 'rows[0]["status"] = rows[1]["status"] = "cancelled"' "lists 2 flights at TPE, 2 of them cancelled (expected at least 1 that are not)" no
arr 3 'rows[0]["status"] = rows[1]["status"] = "cancelled"'
expect "…ARR_AIRPORT empty: every airport's flights count, OK" "$(ARR_AIRPORT= mcheck)" "0 OK"
expect "…ARR_AIRPORT=TSA: OK" "$(ARR_AIRPORT=TSA mcheck)" "0 OK"
badarr "TPE listed with 0 flights, all rows TSA (counts right)" 'd["airports"]["TPE"]["flights"] = 0; d["airports"]["TSA"]["flights"] = 3; [r.update(airport="TSA") for r in rows]' "lists 0 flights at TPE in its window" no
arr 3 'd["airports"]["TPE"]["flights"] = 0; d["airports"]["TSA"]["flights"] = 3; [r.update(airport="TSA") for r in rows]'
expect "…ARR_MIN_FLIGHTS=0 accepts it (structure only)" "$(ARR_MIN_FLIGHTS=0 mcheck)" "0 OK"
# a correct multi-airport snapshot still passes, whatever ARR_AIRPORT says
MULTI='d["airports"]["KHH"] = ap("高雄", "Kaohsiung", 1); rows.insert(2, row(3, 20, "KHH"))'
arr 3 "$MULTI"
expect "a correct TPE + TSA + KHH snapshot: OK" "$(mcheck)" "0 OK"
expect "…and the pipeline's validator agrees" "$(vcheck "$ARR")" "ok"
expect "…with ARR_AIRPORT empty: OK" "$(ARR_AIRPORT= mcheck)" "0 OK"
expect "…with ARR_AIRPORT=KHH: OK" "$(ARR_AIRPORT=KHH mcheck)" "0 OK"
arr 2

echo "== safetravel-sync.sh: a time that is not a real moment is never read as another one (#46 r7)"
# the cases every reader must agree on (also web/js/util.js isoTime and pipeline/isotime.py)
sed '/^case "${1:-}" in/,$d' "$ROOT/scripts/mirror/safetravel-sync.sh" > "$W/sync-lib.sh"   # the functions only
r=$( ( SAFETRAVEL_CONF=/dev/null BASE=$W/m2; . "$W/sync-lib.sh"; trap - ERR; set +e
  python3 - "$ROOT/tests/fixtures/iso-times.json" <<'PY'
import json, os, sys
exec(os.environ['SAFETRAVEL_ISO_TIME_PY'])
n = bad = 0
for v, want in json.load(open(sys.argv[1], encoding='utf-8'))['cases']:
    got = iso_time(v)
    got = None if got is None else round(got * 1000)
    n += 1
    if got != want:
        bad += 1
        print('DIFF', repr(v), got, want)
print('%s, %d differ' % ('over 100 cases' if n > 100 else '%d cases' % n, bad))
PY
) 2>&1 | tail -n 1 )
expect "iso_time agrees with tests/fixtures/iso-times.json" "$r" "over 100 cases, 0 differ"
# "yesterday 24:00" is not a time. A lenient reader takes it for today 00:00, so half an hour after midnight a record
# dated that way looked 30 minutes old and passed for a fresh download. The clock below is today 00:30 (Taipei).
T0=$(python3 -c 'import datetime
tz = datetime.timezone(datetime.timedelta(hours=8))
n = datetime.datetime.now(tz).replace(hour=0, minute=0, second=0, microsecond=0)
print(int(n.timestamp()), (n - datetime.timedelta(days=1)).date().isoformat())')
YDAY=${T0#* }; T0=${T0% *}; CN=$((T0 + 1800))
genat() { # genat <Unix s> [python run on d]: meta.json with every time at that moment
  python3 - "$M/releases/r1/data/meta.json" "$1" "${2:-}" <<'PY'
import datetime, json, sys
path, at, mutate = sys.argv[1:4]
ts = datetime.datetime.fromtimestamp(int(at), datetime.timezone(datetime.timedelta(hours=8))).isoformat(timespec="seconds")
ok = lambda: {"url": "u", "fetched_at": ts, "attempted_at": ts, "rows": 10, "ok": True, "degraded": False}
d = {"generated_at": ts, "sources": {"alerts": ok(), "epidemics": ok(), "flights": dict(ok(), date=ts[:10])}, "degraded": []}
if mutate:
    exec(mutate)
json.dump(d, open(path, "w", encoding="utf-8"))
PY
}
arrat() { python3 "$W/arrgen.py" "$ARR" "$CN" 3 "${1:-}"; }
r7check() { touch -d "@$(( CN - 120 ))" "$M/state/last_success"; SAFETRAVEL_CHECK_NOW=$CN mcheck; }
rm -f "$M/state/status.json" "$M/state/clock"
genat $((T0 - 600)); arrat
expect "r7 start, clock at 00:30: OK" "$(r7check)" "0 OK"
for case in "alerts|fetched_at|${YDAY}T24:00:00+08:00" "epidemics|fetched_at|${YDAY}T24:00:00+08:00" \
            "alerts|attempted_at|${YDAY}T24:00:00+08:00" "alerts|fetched_at|${YDAY}T23:50:00+23:59" \
            "alerts|fetched_at|${YDAY}T15:50:00-00:00" "alerts|fetched_at|2026-02-30T11:00:00+08:00" \
            "alerts|fetched_at|${YDAY}T23:50:00+08:00 "; do
  IFS='|' read -r k f v <<<"$case"
  genat $((T0 - 600)) "d['sources']['$k']['$f'] = '$v'"
  r=$(r7check)
  if [ "$r" = "1 WARNING" ] && grep -qE "^  cdc +WARNING .*Taiwan CDC $k: the download record does not confirm a successful download" "$W/log"; then
    ok "$k.$f '$v': cdc WARNING, not a fresh download"
  else no "$k.$f '$v'" "$r $(grep '^  cdc' "$W/log")"; fi
done
genat $((T0 - 600)) "d['sources']['flights']['fetched_at'] = '${YDAY}T24:00:00+08:00'"
r=$(r7check); if [ "$r" = "1 WARNING" ] && grep -qE '^  flights +WARNING ' "$W/log"; then ok "flights.fetched_at 'yesterday 24:00': flights WARNING"; else no "flights 24:00" "$r $(grep '^  flights' "$W/log")"; fi
genat $((T0 - 600)) "d['generated_at'] = '${YDAY}T24:00:00+08:00'"
r=$(r7check); if [ "$r" = "1 WARNING" ] && grep -qE '^  data +WARNING .*not a real time with a UTC offset' "$W/log"; then ok "meta.json generated_at 'yesterday 24:00': data WARNING (was '0 h old')"; else no "meta 24:00" "$r $(grep '^  data' "$W/log")"; fi
genat $((T0 - 600))
arrat "d['generated_at'] = d['tdx_updated'] = '${YDAY}T24:00:00+08:00'"
r=$(r7check); if [ "$r" = "1 WARNING" ] && [ "$(astate)" = INVALID ] && grep -q "generated_at" "$W/log"; then ok "arrivals.json generated_at 'yesterday 24:00': INVALID (was a 30-minute-old snapshot)"; else no "arrivals 24:00" "$r $(grep '^  arrivals' "$W/log")"; fi
expect "…and the pipeline's own contract check rejects it too" "$(vcheck "$ARR")" "errors"
arrat "rows[1]['scheduled'] = '${YDAY}T24:00+08:00'"
r=$(r7check); if [ "$r" = "1 WARNING" ] && [ "$(astate)" = INVALID ] && grep -q "not ISO with a UTC offset" "$W/log"; then ok "a flight scheduled 'yesterday 24:00': INVALID"; else no "flight 24:00" "$r $(grep '^  arrivals' "$W/log")"; fi
expect "…and the pipeline's own contract check rejects it too" "$(vcheck "$ARR")" "errors"
arrat "d['window']['to'] = '2026-02-30T10:00:00+08:00'"
r=$(r7check); if [ "$r" = "1 WARNING" ] && [ "$(astate)" = INVALID ]; then ok "a window ending on 02-30: INVALID"; else no "window 02-30" "$r $(grep '^  arrivals' "$W/log")"; fi
arrat; genat $((T0 - 600))
expect "r7 end, real times again at 00:30: OK" "$(r7check)" "0 OK"
touch "$M/state/last_success"; gen meta.json 60; arr 2
expect "…and back on the real clock: OK" "$(mcheck)" "0 OK"

echo "== safetravel-sync.sh: the sync keeps the last good arrivals.json; a step back is refused; recovery clears (#49)"
sed '/^case "${1:-}" in/,$d' "$ROOT/scripts/mirror/safetravel-sync.sh" > "$W/sync-lib.sh"   # the functions only
mkdir -p "$W/site/data" "$M/tmp"
PUB=$W/site/data/arrivals.json
fetch() { ( SAFETRAVEL_CONF=/dev/null BASE=$M SITE_URL=$SITE HTTP_TIMEOUT=5; . "$W/sync-lib.sh"; trap - ERR; set +e
            fetch_arrivals; cp "$STATE/arrivals.json" "$LIVE/data/arrivals.json" 2>/dev/null ) >"$W/flog" 2>&1; }
gdt() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["generated_at"])' "$1" 2>/dev/null; }
touch "$M/state/last_success"; rm -f "$M/state/arrivals.json" "$M/state/arrivals.newest" "$M/state/arrivals.rejected"
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 4; good=$(gdt "$PUB")
fetch
expect "a good download is taken" "$(gdt "$M/state/arrivals.json")" "$good"
expect "…and --check says OK" "$(mcheck)" "0 OK"
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 1 'for r in rows: r["status"] = "cancelled"'
fetch
expect "a fresh but unusable download (every flight cancelled): the last good copy stays" "$(gdt "$M/state/arrivals.json")" "$good"
if grep -q 'keeping the previous copy' "$W/flog"; then ok "…the sync says so"; else no "keep text" "$(cat "$W/flog")"; fi
expect "…--check still WARNING while the good copy is in date (the refused download is named)" "$(mcheck)" "1 WARNING"
if grep -qE '^  arrivals .*latest download rejected .*2 of them cancelled .*\(last good copy kept\)' "$W/log"; then ok "…naming the refused download and its reason"; else no "rejected text" "$(grep '^  arrivals' "$W/log")"; fi
printf '<html>Service Unavailable</html>' > "$PUB"
fetch
expect "an HTML error page: the last good copy stays" "$(gdt "$M/state/arrivals.json")" "$good"
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 30
fetch
expect "an older snapshot than the one published (a step back): refused" "$(gdt "$M/state/arrivals.json")" "$good"
if grep -q 'than the copy of .* already published (a step back)' "$W/flog"; then ok "…as a step back"; else no "step-back text" "$(cat "$W/flog")"; fi
cp "$PUB" "$ARR"
expect "a release that serves an older snapshot than one already published: WARNING" "$(mcheck)" "1 WARNING"
if [ "$(astate)" = INVALID ] && grep -q 'a step back' "$W/log"; then ok "…INVALID, a step back"; else no "step-back check" "$(grep '^  arrivals' "$W/log")"; fi
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 0; new=$(gdt "$PUB")
fetch
expect "a good download again is taken" "$(gdt "$M/state/arrivals.json")" "$new"
expect "…and --check clears by itself" "$(mcheck)" "0 OK"
if [ ! -e "$M/state/arrivals.rejected" ] && ! grep -q 'rejected' "$W/log"; then ok "…with no leftover rejection note"; else no "rejection note left" "$(cat "$W/log")"; fi
rm -f "$PUB" "$M/state/arrivals.json" "$M/state/arrivals.newest" "$M/state/arrivals.rejected"

echo "== safetravel-sync.sh --check: one status per source (#49)"
touch "$M/state/last_success"; arr 2; gen meta.json 60
mcheck >/dev/null
for k in sync clock data cdc flights provenance arrivals version; do
  if grep -qE "^  $k +OK " "$W/log"; then ok "all fresh: source line '$k' OK"; else no "source line $k" "$(cat "$W/log")"; fi
done
gen meta.json 60 'd["sources"]["alerts"].update(ok=False, error="download_failed", reason="HTTP 503", degraded=True, fetched_at="2026-12-18T21:17:00+08:00"); d["degraded"] = ["alerts"]'
expect "Taiwan CDC update failed, old snapshot reused: WARNING" "$(mcheck)" "1 WARNING"
if head -n 1 "$W/log" | grep -q "cdc WARNING: Taiwan CDC alerts: reusing the snapshot downloaded 12/18 21:17 (latest update failed: download_failed)" \
   && grep -qE '^  arrivals +OK' "$W/log"; then ok "…naming the source, the kept snapshot's time and the error; the other sources stay OK"; else no "cdc text" "$(cat "$W/log")"; fi
gen meta.json 60 'd["sources"]["flights"].update(ok=False, error="fallback", reason="static", degraded=True)'
expect "route map flights on the static fallback: WARNING" "$(mcheck)" "1 WARNING"
if grep -qE '^  flights +WARNING' "$W/log"; then ok "…on the flights line"; else no "flights line" "$(cat "$W/log")"; fi
gen meta.json 60
expect "CDC and flights recovered: OK again by itself" "$(mcheck)" "0 OK"
# #41 r5: OK only for a record that positively confirms a current download (web/js/util.js cdcRecordCheck)
FUT='import datetime; f = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=2)).isoformat(timespec="seconds"); '
for case in 'del d["sources"]["alerts"]["ok"]|does not confirm a successful download' \
            'd["sources"]["alerts"]["ok"] = "true"|does not confirm a successful download' \
            'd["sources"]["alerts"]["ok"] = None|does not confirm a successful download' \
            'd["sources"]["alerts"]["fetched_at"] = d["sources"]["alerts"]["fetched_at"][:10]|does not confirm a successful download' \
            'd["sources"]["alerts"]["degraded"] = "no"|does not confirm a successful download' \
            "${FUT}"'d["sources"]["alerts"].update(fetched_at=f, attempted_at=f)|later than this host.s clock' \
            "${FUT}"'d["sources"]["epidemics"]["attempted_at"] = f|later than this host.s clock' \
            'd["degraded"] = ["alerts"]|reusing the snapshot'; do
  gen meta.json 60 "${case%%|*}"
  r=$(mcheck)
  if [ "$r" = "1 WARNING" ] && grep -qE "^  cdc +WARNING .*${case##*|}" "$W/log"; then ok "#41 r5 cdc record [${case%%|*}]: WARNING (${case##*|})"; else no "#41 r5 cdc [${case%%|*}]" "$r $(grep '^  cdc' "$W/log")"; fi
done
gen meta.json 60 'd["sources"]["alerts"]["fetched_at"] = "2026-01-01T00:00:00+08:00"'
r=$(mcheck)
if [ "$r" = "1 WARNING" ] && grep -qE '^  cdc +WARNING .*(over 26 h ago|does not confirm)' "$W/log"; then ok "#41 r5 cdc: an old download (ok true) is not OK"; else no "#41 r5 cdc old" "$r $(grep '^  cdc' "$W/log")"; fi
gen meta.json 60 'import datetime; f = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=3)).isoformat(timespec="seconds"); d["sources"]["alerts"].update(fetched_at=f, attempted_at=f)'
expect "#41 r5 cdc: a download time 3 min ahead (within the 5 min clock tolerance) is still OK" "$(mcheck)" "0 OK"
# Round 8 (#56): every signal of a degraded CDC source counts. meta.json `degraded` in a shape that cannot be read as
# "alerts is fine" marks it reused (web/js/util.js degradedLists), and alerts.json's own copy of the record (`source`)
# is judged next to meta.json's: a mirror whose two files are not of one publish is not OK.
for case in 'd["degraded"] = "alerts"' 'd["degraded"] = True' 'd["degraded"] = {"alerts": True}' 'd["degraded"] = ["Alerts"]' \
            'd["degraded"] = ["cdc"]' 'd["degraded"] = [1]' 'd["degraded"] = ["alerts"]; del d["sources"]["alerts"]["degraded"]'; do
  gen meta.json 60 "$case"
  r=$(mcheck)
  if [ "$r" = "1 WARNING" ] && grep -qE '^  cdc +WARNING .*reusing the snapshot' "$W/log"; then ok "r8 cdc: meta.json [$case] → reused, WARNING"; else no "r8 cdc degraded shape [$case]" "$r $(grep '^  cdc' "$W/log")"; fi
done
for case in 'd["degraded"] = None' 'd["degraded"] = False' 'del d["degraded"]' 'd["degraded"] = []'; do
  gen meta.json 60 "$case"
  expect "r8 cdc: meta.json [$case] is not a degradation: OK" "$(mcheck)" "0 OK"
done
ownrec() {  # alerts.json with its own record: ownrec <minutes old> [python run on the record r / the document d]
  python3 - "$M/releases/r1/data/alerts.json" "$(iso_ago "$1")" "${2:-}" <<'PY'
import json, sys
path, ts, mutate = sys.argv[1:4]
r = {"fetched_at": ts, "attempted_at": ts, "ok": True, "degraded": False}
d = {"generated_at": ts, "source": r, "countries": {}, "country_count": 0}
if mutate:
    exec(mutate)
json.dump(d, open(path, "w", encoding="utf-8"))
PY
}
cp "$M/releases/r1/data/alerts.json" "$W/alerts.keep" 2>/dev/null || true
gen meta.json 60
ownrec 60; expect "r8 cdc: alerts.json's own record agrees with meta.json: OK" "$(mcheck)" "0 OK"
for case in 'r.update(ok=False, degraded=True)|reusing the snapshot' 'r["degraded"] = True|reusing the snapshot' 'r["ok"] = False|reusing the snapshot' \
            'r["ok"] = "true"|does not confirm a successful download' 'del r["fetched_at"]|does not confirm a successful download' \
            'r["fetched_at"] = "2026-02-30T11:00:00+08:00"|does not confirm a successful download' 'd["source"] = "ok"|does not confirm a successful download' \
            'r["fetched_at"] = "2026-01-01T00:00:00+08:00"; r["attempted_at"] = r["fetched_at"]|over 26 h ago'; do
  ownrec 60 "${case%%|*}"
  r=$(mcheck)
  if [ "$r" = "1 WARNING" ] && grep -qE "^  cdc +WARNING .*alerts.json source.*${case##*|}" "$W/log"; then ok "r8 cdc: meta.json fine, alerts.json own record [${case%%|*}] → WARNING (${case##*|})"; else no "r8 cdc own record [${case%%|*}]" "$r $(grep '^  cdc' "$W/log")"; fi
done
ownrec 60 'del d["source"]'; expect "r8 cdc: an alerts.json without its own record is judged by meta.json alone: OK" "$(mcheck)" "0 OK"
if [ -f "$W/alerts.keep" ]; then cp "$W/alerts.keep" "$M/releases/r1/data/alerts.json"; else rm -f "$M/releases/r1/data/alerts.json"; fi
gen meta.json 60
expect "r8 cdc: back to one publish: OK" "$(mcheck)" "0 OK"
gen meta.json 60
expect "#41 r5 cdc: a confirmed record again: OK" "$(mcheck)" "0 OK"

echo "== safetravel-sync.sh --check: arrivals freshness follows the board's own cadence (#49)"
# a fixed clock: 14:00 Taipei (day cadence) and 03:00 Taipei (night cadence); arrivals.json refresh_minutes day 10 / night 30
DAY=$(python3 -c 'import datetime; print(int(datetime.datetime(2026, 12, 19, 14, 0, tzinfo=datetime.timezone(datetime.timedelta(hours=8))).timestamp()))')
NIGHT=$((DAY - 11 * 3600))
arr_at() { python3 "$W/arrgen.py" "$ARR" "$1" "$2" "${3:-}"; }   # arr_at <now epoch> <minutes old> [mutation]
cmeta() { python3 - "$M/releases/r1/data/meta.json" "$1" <<'PY'
import datetime, json, sys
t = datetime.datetime.fromtimestamp(int(sys.argv[2]) - 3600, datetime.timezone(datetime.timedelta(hours=8))).isoformat(timespec="seconds")
ok = {"url": "u", "fetched_at": t, "attempted_at": t, "rows": 1, "ok": True, "degraded": False}
json.dump({"generated_at": t, "sources": {"alerts": ok, "epidemics": ok, "flights": dict(ok, date=t[:10])}, "degraded": []}, open(sys.argv[1], "w"))
PY
}
cnow() { touch -d "@$(( $1 - 120 ))" "$M/state/last_success"; SAFETRAVEL_CHECK_NOW=$1 mcheck; }
cmeta "$DAY"; arr_at "$DAY" 20
expect "day, refresh every 10 min, data 20 min old (limit 25): OK" "$(cnow "$DAY")" "0 OK"
if grep -q 'arrivals 20 min old (limit 25 min, day cadence 10 min)' "$W/log"; then ok "…stating the board's limit"; else no "limit text" "$(cat "$W/log")"; fi
arr_at "$DAY" 30
expect "day, data 30 min old (over 2 x 10 + 5): WARNING" "$(cnow "$DAY")" "1 WARNING"
cmeta "$NIGHT"; arr_at "$NIGHT" 30
expect "night (03:00), refresh every 30 min, data 30 min old (limit 65): OK" "$(cnow "$NIGHT")" "0 OK"
arr_at "$NIGHT" 70
expect "night, data 70 min old: WARNING" "$(cnow "$NIGHT")" "1 WARNING"
expect "ARR_WARN_MIN=90 overrides the board's rule" "$(ARR_WARN_MIN=90 cnow "$NIGHT")" "0 OK"
arr_at "$NIGHT" 5
expect "night, fresh again: WARNING clears by itself" "$(cnow "$NIGHT")" "0 OK"
# the night hour comes from the file's refresh_minutes.night_until, as on the board (not a fixed 05:00)
SIX=$((DAY - 8 * 3600))
cmeta "$SIX"; arr_at "$SIX" 40 'd["refresh_minutes"]["night_until"] = 7'
expect "06:00 with night_until 7: still the night cadence, 40 min old (limit 65): OK" "$(cnow "$SIX")" "0 OK"
if grep -q 'night cadence 30 min' "$W/log"; then ok "…on the night cadence"; else no "night_until text" "$(grep '^  arrivals' "$W/log")"; fi
arr_at "$SIX" 40
expect "06:00 with the usual night_until 5: day cadence, 40 min old (limit 25): WARNING" "$(cnow "$SIX")" "1 WARNING"
cmeta "$DAY"; arr_at "$DAY" 0 'd["generated_at"] = d["tdx_updated"] = iso(G + datetime.timedelta(minutes=4))'
expect "a data time 4 min ahead (clock skew allowance 5 min): OK" "$(cnow "$DAY")" "0 OK"

echo "== safetravel-sync.sh --check: mirror version against the public site (#49)"
touch "$M/state/last_success"; gen meta.json 60; arr 2
printf '{"code": "c", "commit": "%s"}\n' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > "$M/releases/r1/version.json"
vstatus() { python3 - "$M/state/status.json" "$1" "$2" <<'PY'
import datetime, json, sys
seen = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=int(sys.argv[3]))).isoformat(timespec="seconds")
json.dump({"commit": "a" * 40, "published_commit": sys.argv[2] * 40, "published_seen_at": seen}, open(sys.argv[1], "w"))
PY
}
vstatus a 300
expect "serving the commit the public site publishes: OK" "$(mcheck)" "0 OK"
vstatus b 10
expect "public site moved on 10 min ago (sync catching up): OK" "$(mcheck)" "0 OK"
if grep -q 'public site at bbbbbbb for 10 min (catching up)' "$W/log"; then ok "…saying it is catching up"; else no "catch-up text" "$(cat "$W/log")"; fi
vstatus b 45
expect "public site at another commit for 45 min: WARNING" "$(mcheck)" "1 WARNING"
if grep -q 'version WARNING: serving aaaaaaa, public site at bbbbbbb for 45 min (mirror differs from the public site' "$W/log"; then ok "…naming both commits"; else no "version text" "$(cat "$W/log")"; fi
expect "VERSION_WARN_MIN=60 tolerates it longer" "$(VERSION_WARN_MIN=60 mcheck)" "0 OK"
vstatus a 1
expect "caught up: OK again" "$(mcheck)" "0 OK"
rm -f "$M/state/status.json" "$M/releases/r1/version.json"

echo "== safetravel-sync.sh: round 5 audit — every way monitoring could read OK while the board is not usable (#49 r5)"
touch "$M/state/last_success"; gen meta.json 60; arr 2; srcjson
rm -f "$M/state/status.json" "$M/state/clock" "$M/state/arrivals.history"
expect "r5 start: all fresh, OK" "$(mcheck)" "0 OK"
# data line: meta.json from the future, or a time without its UTC offset (its meaning would depend on the host's TZ)
gen meta.json 60 'import datetime; d["generated_at"] = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=3)).isoformat(timespec="seconds")'
r=$(mcheck); if [ "$r" = "1 WARNING" ] && grep -qE "^  data +WARNING .*later than this host's clock" "$W/log"; then ok "meta.json generated_at 3 h ahead: data WARNING (was 'data -3 h old' OK)"; else no "meta future" "$r $(grep '^  data' "$W/log")"; fi
gen meta.json 60 'd["generated_at"] = d["generated_at"][:19]'
for tz in UTC Asia/Taipei; do
  r=$(TZ=$tz mcheck); if [ "$r" = "1 WARNING" ] && grep -qE '^  data +WARNING .*not a real time with a UTC offset' "$W/log"; then ok "meta.json generated_at without an offset, host TZ=$tz: data WARNING, the same on every host"; else no "meta naive $tz" "$r $(grep '^  data' "$W/log")"; fi
done
# flights line: the same record rule as cdc (ok true, readable times, not ahead of this host, not over DATA_WARN_HOURS)
FUT='import datetime; f = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=3)).isoformat(timespec="seconds"); '
for case in 'del d["sources"]["flights"]["ok"]|does not confirm a successful download' \
            'd["sources"]["flights"]["ok"] = "true"|does not confirm a successful download' \
            'd["sources"]["flights"]["fetched_at"] = "2026-12-01T00:00:00+08:00"|over 26 h ago' \
            "${FUT}"'d["sources"]["flights"].update(fetched_at=f, attempted_at=f)|later than this host.s clock' \
            'd["degraded"] = ["flights"]|latest update failed'; do
  gen meta.json 60 "${case%%|*}"
  r=$(mcheck)
  if [ "$r" = "1 WARNING" ] && grep -qE "^  flights +WARNING .*${case##*|}" "$W/log"; then ok "flights record [${case%%|*}]: WARNING (${case##*|})"; else no "flights record [${case%%|*}]" "$r $(grep '^  flights' "$W/log")"; fi
done
gen meta.json 60
expect "flights record confirmed again: OK by itself" "$(mcheck)" "0 OK"
# provenance line: data/sources.json (the sources-and-licences list) and the sources it marks as reusing older data
srcjson 'd["degraded"] = ["mofa", "cwa"]'
r=$(mcheck); if [ "$r" = "1 WARNING" ] && grep -qE '^  provenance +WARNING .*older data reused for mofa, cwa' "$W/log"; then ok "sources.json marks travel warnings and weather as reused: provenance WARNING naming them"; else no "provenance degraded" "$r $(grep '^  provenance' "$W/log")"; fi
rm "$M/releases/r1/data/sources.json"
r=$(mcheck); if [ "$r" = "1 WARNING" ] && grep -qE '^  provenance +WARNING .*missing or unreadable' "$W/log"; then ok "sources.json missing from the release: provenance WARNING"; else no "provenance missing" "$r $(grep '^  provenance' "$W/log")"; fi
srcjson
expect "sources.json back: OK by itself" "$(mcheck)" "0 OK"
# arrivals: a valid file for another airport is not the Taoyuan board
arr 3 'd["airports"] = {"KHH": ap("高雄", "Kaohsiung", 3)}; [r.update(airport="KHH") for r in rows]'
r=$(mcheck); if [ "$r" = "1 WARNING" ] && [ "$(astate)" = INVALID ] && grep -q 'does not list TPE' "$W/log"; then ok "a well-formed, fresh arrivals.json for another airport (KHH only): INVALID, does not list TPE"; else no "other airport" "$r $(grep '^  arrivals' "$W/log")"; fi
expect "…ARR_AIRPORT= (empty) accepts any airport" "$(ARR_AIRPORT= mcheck)" "0 OK"
arr 3 'd["flights"] = []; d["airports"]["TPE"]["flights"] = 0; d["airports"]["TSA"]["flights"] = 0'
expect "…TPE listed with 0 flights is still 'listed' (ARR_MIN_FLIGHTS=0 accepts it)" "$(ARR_MIN_FLIGHTS=0 mcheck)" "0 OK"
arr 2
# every non-OK arrivals state tells operations plainly to use the airport's official flight information, with the link
for st in STALE MISSING INVALID; do
  case $st in STALE) arr 180 ;; MISSING) rm -f "$ARR" ;; INVALID) arr 3 'raw = "<html>502</html>"' ;; esac
  mcheck >/dev/null
  if [ "$(astate)" = "$st" ] && grep -qE "^  arrivals .*check the airport's own flight information \(Taoyuan: https://www.taoyuan-airport.com/\) until this clears" "$W/log"; then ok "arrivals $st: the line names the airport's official flight information and its address"; else no "official text $st" "$(grep '^  arrivals' "$W/log")"; fi
done
arr 2
# python3 missing on the host: UNKNOWN on the first line, exit 3 (not a shell error)
mkdir -p "$W/nopy"; for t in bash cat head date sed cut readlink basename dirname env; do ln -sf "$(command -v $t)" "$W/nopy/$t"; done
rc=0; PATH=$W/nopy SAFETRAVEL_CONF=/dev/null BASE=$M "$W/nopy/bash" "$ROOT/scripts/mirror/safetravel-sync.sh" --check >"$W/log" 2>/dev/null || rc=$?
if [ "$rc" = 3 ] && head -n 1 "$W/log" | grep -q '^UNKNOWN - SafeTravel mirror: python3 is missing'; then ok "python3 missing: 'UNKNOWN - … python3 is missing' on stdout, exit 3"; else no "no python3" "rc=$rc $(head -n 1 "$W/log")"; fi

echo "== status.json: readable times, an expiry, and the same verdict as --check (#49 r5)"
wst() { ( SAFETRAVEL_CONF=/dev/null BASE=$M; . "$W/sync-lib.sh"; trap - ERR; set +e; COMMIT=$(printf 'a%.0s' $(seq 40)); PUBLISHED=${1:-}; write_status "${2:-ok}" "${3:-published r1}" ) >/dev/null 2>&1; }
sj() { python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); print(eval(sys.argv[2]))' "$M/state/status.json" "$1" 2>&1; }
rm -f "$M/state/status.json"; wst "$(printf 'a%.0s' $(seq 40))"
TSRE='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[+-][0-9]{2}:[0-9]{2}$'
bad=""; for k in last_attempt last_success published_seen_at published_checked_at; do v=$(sj "d.get('$k')"); [[ "$v" =~ $TSRE ]] || bad="$bad $k=$v"; done
if [ -z "$bad" ]; then ok "status.json times are ISO 8601 with a colon in the offset (+08:00): Python before 3.11 and jq can read them"; else no "status.json time format" "$bad"; fi
# the version check reads published_seen_at back: with +0800 it was unreadable on Python < 3.11 and turned WARNING at once
expect "…and the version check can read published_seen_at back with Python's strict parser" "$(sj "__import__('datetime').datetime.strptime(d['published_seen_at'][:19], '%Y-%m-%dT%H:%M:%S') is not None and d['published_seen_at'][-3] == ':'")" "True"
va=$(sj "(__import__('datetime').datetime.fromisoformat(d['health']['valid_until']) - __import__('datetime').datetime.fromisoformat(d['health']['checked_at'])).total_seconds() // 60")
if python3 -c 'import sys; v = float(sys.argv[1]); sys.exit(0 if 0 < v <= 30 else 1)' "$va" 2>/dev/null; then ok "status.json health.valid_until: within WARN_AFTER_MIN of checked_at (here +${va%.*} min): a monitor reading the file knows when it stops counting"; else no "valid_until" "$va"; fi
cmeta "$DAY"; arr_at "$DAY" 20; touch -d "@$((DAY - 60))" "$M/state/last_success"
( export SAFETRAVEL_CHECK_NOW=$DAY; wst ) ; vu=$(sj "d['health']['valid_until']")
expect "…an arrivals copy 20 min old at 14:00 (limit 25): valid until it turns STALE at 14:06" "$vu" "2026-12-19T14:06:00+08:00"
expect "…and at that moment --check says STALE" "$(SAFETRAVEL_CHECK_NOW=$((DAY + 6 * 60)) mcheck | cut -d' ' -f1)" "1"
touch "$M/state/last_success"; gen meta.json 60; arr 2; srcjson
# exit code of --check == status.json health.status, in every state
agree() { # agree <label>: write status.json now and compare with --check run at the same moment
  local n r; n=$(date +%s); ( export SAFETRAVEL_CHECK_NOW=$n; wst "$(printf 'a%.0s' $(seq 40))" ); r=$(SAFETRAVEL_CHECK_NOW=$n mcheck)
  local s; s=$(sj "d['health']['status'] + ' ' + str(d['health']['sources']['arrivals'].get('state'))")
  local a; a=$(astate)
  if [ "${r#* }" = "${s%% *}" ] && [ "${s##* }" = "$a" ]; then ok "--check and status.json agree [$1]: $r / $s"; else no "agree [$1]" "--check '$r' arrivals '$a', status.json '$s'"; fi
}
agree "all fresh"; arr 180; agree "arrivals STALE"; rm -f "$ARR"; agree "arrivals MISSING"; arr 3 'raw = "{"'; agree "arrivals INVALID"; arr 2
arr 3 'rows[2]["airport"] = "TPE"'; agree "arrivals per-airport counts wrong, total right (#49 r6)"
if [ "$(astate)" = INVALID ]; then ok "…and both call it INVALID"; else no "per-airport agree" "$(grep '^  arrivals' "$W/log")"; fi
arr 2
gen meta.json 60 'd["degraded"] = ["alerts"]'; agree "cdc reused"; gen meta.json 60
touch -d '3 hours ago' "$M/state/last_success"; agree "sync 3 h old (CRITICAL)"; touch "$M/state/last_success"
# the sync line names a failed last attempt; the version line does not claim "same as the public site" when that
# could not be read for VERSION_WARN_MIN
wst "" error "cannot read the published version (http://x/version.json); still serving the current release"
r=$(mcheck); if grep -qE '^  sync +OK +synced 0 min ago; last attempt failed: cannot read the published version' "$W/log"; then ok "sync line names the failed last attempt (status.json result error)"; else no "sync failed attempt" "$(grep '^  sync' "$W/log")"; fi
printf '{"code": "c", "commit": "%s"}\n' aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa > "$M/releases/r1/version.json"
python3 - "$M/state/status.json" <<'PY'
import datetime, json, sys
d = json.load(open(sys.argv[1])); t = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=45)).isoformat(timespec="seconds")
d.update(commit="a" * 40, published_commit="a" * 40, published_seen_at=t, published_checked_at=t); json.dump(d, open(sys.argv[1], "w"))
PY
r=$(mcheck); if [ "$r" = "1 WARNING" ] && grep -qE '^  version +WARNING +serving aaaaaaa; the public version could not be read for 45 min' "$W/log"; then ok "public version unreadable for 45 min: version WARNING, no 'same as the public site'"; else no "version unread" "$r $(grep '^  version' "$W/log")"; fi
expect "…FOLLOW=branch never reads it: no warning for that" "$(FOLLOW=branch mcheck)" "0 OK"
wst "$(printf 'a%.0s' $(seq 40))"
expect "…read again: OK by itself" "$(mcheck)" "0 OK"
rm -f "$M/state/status.json" "$M/releases/r1/version.json"

echo "== safetravel-sync.sh: the sync — clock, a bad first copy, the flight-count record (#49 r5)"
rm -f "$M/state/arrivals."* "$M/state/clock"
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 0 'd["generated_at"] = d["tdx_updated"] = iso(G + datetime.timedelta(hours=3))'
fetch
expect "no copy yet, first download 3 h ahead: published anyway (nothing better)" "$(mcheck | cut -d' ' -f2)" "WARNING"
expect "…but it does not become the step-back reference" "$(cat "$M/state/arrivals.newest" 2>/dev/null || echo none)" "none"
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 1; good=$(gdt "$PUB"); fetch
expect "…the next good download replaces it (was refused as 'a step back' for 3 h)" "$(gdt "$M/state/arrivals.json")" "$good"
expect "…and --check is OK by itself" "$(mcheck)" "0 OK"
echo $(( $(date +%s) + 7200 )) > "$M/state/arrivals.newest"    # a newest time 2 h ahead (left by a wrong clock)
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 0; good=$(gdt "$PUB"); fetch
expect "a recorded newest time 2 h ahead is not believed: a good download is still taken" "$(gdt "$M/state/arrivals.json")" "$good"
expect "…and --check does not call it a step back" "$(mcheck)" "0 OK"
rm -f "$M/state/arrivals.newest"
# clock: GitHub's Date header against this host's clock
if grep -qE '^  clock +OK +within [0-9]+ s of GitHub' "$W/log"; then ok "clock measured at the download: within a few seconds, OK"; else no "clock ok" "$(grep '^  clock' "$W/log")"; fi
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 0
( export SAFETRAVEL_CHECK_NOW=$(( $(date +%s) - 3600 )); fetch )
r=$(mcheck); if [ "$r" = "1 WARNING" ] && grep -qE "^  clock +WARNING +this host's clock is 60 min behind GitHub's .*fix the time sync \(NTP\)" "$W/log"; then ok "host clock 1 h behind: clock WARNING (good downloads look 'in the future')"; else no "clock behind" "$r $(grep '^  clock' "$W/log")"; fi
if grep -q 'a wrong clock upstream or on this host: see the clock line' "$W/flog"; then ok "…the refused download points at the clock line"; else no "clock hint" "$(cat "$W/flog")"; fi
( export SAFETRAVEL_CHECK_NOW=$(( $(date +%s) + 3600 )); fetch )
mcheck >/dev/null; if grep -qE "^  clock +WARNING +this host's clock is 60 min ahead of GitHub's" "$W/log"; then ok "host clock 1 h ahead: clock WARNING"; else no "clock ahead" "$(grep '^  clock' "$W/log")"; fi
( export SAFETRAVEL_CHECK_NOW=$(( $(date +%s) + 200 )); fetch )
mcheck >/dev/null; if grep -qE '^  clock +OK' "$W/log"; then ok "3 min apart (inside the 5 min tolerance): clock OK"; else no "clock tolerance" "$(grep '^  clock' "$W/log")"; fi
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 0; fetch
expect "clock fixed: OK again by itself" "$(mcheck)" "0 OK"
# the flight-count record behind --arrivals-history (choosing ARR_MIN_FLIGHTS from this mirror's own data)
rm -f "$M/state/arrivals.history" "$M/state/arrivals.json" "$M/state/arrivals.newest"
for m in 40 30 20; do python3 "$W/arrgen.py" "$PUB" "$(date +%s)" "$m"; fetch; done
fetch   # the same snapshot again: no new line
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 10 'rows[2]["status"] = "cancelled"'; fetch
expect "each new good snapshot adds one line (data time, flights not cancelled, of them at TPE)" "$(cut -f2,3 "$M/state/arrivals.history" | tr '\t\n' ',;')" "3,2;3,2;3,2;2,2;"
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 5 'for r in rows: r["status"] = "cancelled"'; fetch
expect "…a refused download adds nothing" "$(wc -l < "$M/state/arrivals.history" | tr -d ' ')" "4"
( SAFETRAVEL_CONF=/dev/null BASE=$M ARR_HISTORY_MAX=2 SITE_URL=$SITE HTTP_TIMEOUT=5; python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 2; . "$W/sync-lib.sh"; trap - ERR; set +e; fetch_arrivals ) >/dev/null 2>&1
expect "…kept to ARR_HISTORY_MAX lines" "$(wc -l < "$M/state/arrivals.history" | tr -d ' ')" "2"
SAFETRAVEL_CONF=/dev/null BASE=$M bash "$ROOT/scripts/mirror/safetravel-sync.sh" --arrivals-history 3 >"$W/log" 2>&1
if grep -q '^hour  snapshots  lowest  median  highest' "$W/log" && grep -q 'lowest count recorded: 2. ARR_MIN_FLIGHTS now: 1' "$W/log" \
   && grep -q 'ARR_MIN_FLIGHTS=3 would have refused 2 of these 2 good snapshots' "$W/log" && grep -q 'less than 7 days recorded' "$W/log" \
   && grep -q '^flights not cancelled at TPE in the file' "$W/log"; then
  ok "--arrivals-history 3: counts at TPE per hour (the airport ARR_MIN_FLIGHTS counts), the lowest, what ARR_MIN_FLIGHTS=3 would have refused, and 'not enough days yet'"
else no "--arrivals-history" "$(cat "$W/log")"; fi
rm -f "$M/state/arrivals.history"
r=$(SAFETRAVEL_CONF=/dev/null BASE=$M bash "$ROOT/scripts/mirror/safetravel-sync.sh" --arrivals-history 2>&1)
if [[ "$r" == "no record yet"* ]]; then ok "--arrivals-history with no record yet says so"; else no "history empty" "$r"; fi
# a download whose per-airport counts do not match its rows (the total does) is refused like any INVALID file (#49 r6)
rm -f "$M/state/arrivals."*
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 4; good=$(gdt "$PUB"); fetch
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 1 'rows[2]["airport"] = "TPE"'; fetch
expect "a download with per-airport counts that do not match its rows (total right): the last good copy stays" "$(gdt "$M/state/arrivals.json")" "$good"
expect "…it adds no line to the flight-count record (--arrivals-history never sees it as good)" "$(wc -l < "$M/state/arrivals.history" | tr -d ' ')" "1"
r=$(mcheck); if [ "$r" = "1 WARNING" ] && grep -qE '^  arrivals .*latest download rejected .*do not match the rows: TPE says 2, rows 3, TSA says 1, rows 0 .*\(last good copy kept\)' "$W/log"; then ok "…--check names the refused download and the airports whose counts are wrong"; else no "per-airport rejected" "$r $(grep '^  arrivals' "$W/log")"; fi
python3 "$W/arrgen.py" "$PUB" "$(date +%s)" 0; good=$(gdt "$PUB"); fetch
expect "…the next correct download clears it" "$(mcheck)" "0 OK"
rm -f "$PUB" "$M/state/arrivals."* "$M/state/clock"; arr 2; touch "$M/state/last_success"

echo "== safetravel-sync.sh status.json (what monitoring reads over HTTPS)"
sed '/^case "${1:-}" in/,$d' "$ROOT/scripts/mirror/safetravel-sync.sh" > "$W/sync-lib.sh"   # the functions only
gen meta.json 60 'd["sources"]["alerts"].update(ok=False, error="download_failed", reason="x", degraded=True); d["degraded"] = ["alerts"]'
( SAFETRAVEL_CONF=/dev/null BASE=$M; . "$W/sync-lib.sh"; trap - ERR; set +e; COMMIT=$(printf 'a%.0s' $(seq 40)); PUBLISHED=$(printf 'b%.0s' $(seq 40)); write_status ok "published r1" ) >"$W/log" 2>&1
st=$(python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); h = d["health"]["sources"]; print(d["provenance"], d["published_commit"][:3], d["health"]["status"], " ".join(k + "=" + h[k]["status"] for k in sorted(h)))' "$M/state/status.json" 2>&1)
expect "status.json: per-source health, the public commit and the provenance list" "$st" "data/sources.json bbb WARNING arrivals=OK cdc=WARNING clock=OK data=OK flights=OK provenance=OK sync=OK version=OK"
expect "status.json: the arrivals entry carries its state (OK / STALE / INVALID / MISSING)" "$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["health"]["sources"]["arrivals"]["state"])' "$M/state/status.json" 2>&1)" "OK"
gen meta.json 60; rm -f "$M/state/status.json"

echo "== safetravel-sync.sh check_release (what a new mirror release must hold)"
sed '/^case "${1:-}" in/,$d' "$ROOT/scripts/mirror/safetravel-sync.sh" > "$W/sync-lib.sh"   # the functions only
R=$W/release
mkdir -p "$R/data/epidemics" "$R/slides"
for f in index.html trip.html slide.html arrivals.html m.html help.html app.js styles.css data/static.html data/sources.html; do echo x > "$R/$f"; done
for f in data/meta.json data/epidemics.json data/alerts.json data/world.json slides/slides.json; do echo '{}' > "$R/$f"; done
echo '{"CD": 1}' > "$R/data/epidemics/CD.json"
python3 - "$R/data" <<'PY'
import hashlib, json, os, sys
d = sys.argv[1]
h = lambda p: hashlib.sha256(open(os.path.join(d, p), 'rb').read()).hexdigest()
json.dump({"files": [{"path": "data/meta.json", "sha256": h("meta.json")},
                     {"path": "data/epidemics/", "files": {"CD.json": {"sha256": h("epidemics/CD.json")}}},
                     {"path": "data/arrivals.json"}]}, open(os.path.join(d, "sources.json"), "w"))
PY
rel() { ( SAFETRAVEL_CONF=/dev/null BASE=$W/m2; . "$W/sync-lib.sh"; trap - ERR; set +e; check_release "$R" ) >"$W/log" 2>&1 && echo ok || echo refused; }
expect "release with sources.json matching its files: accepted" "$(rel)" "ok"
if ! grep -q 'differs from data/sources.json' "$W/log"; then ok "…without a warning"; else no "no warning" "$(cat "$W/log")"; fi
echo '{"CD": 2}' > "$R/data/epidemics/CD.json"
expect "a file that differs from sources.json: still accepted (GitHub's copy is served)" "$(rel)" "ok"
if grep -q 'differs from data/sources.json: epidemics/CD.json' "$W/log"; then ok "…and named in a warning"; else no "warning text" "$(cat "$W/log")"; fi
mv "$R/data/sources.html" "$W/sources.html.keep"
expect "release without the readable list data/sources.html: refused (#57)" "$(rel)" "refused"
mv "$W/sources.html.keep" "$R/data/sources.html"
rm "$R/data/sources.json"
expect "release without data/sources.json: refused" "$(rel)" "refused"
if grep -q 'release is missing data/sources.json' "$W/log"; then ok "…naming it"; else no "missing text" "$(cat "$W/log")"; fi

echo
echo "deploy scripts: $((pass + fail)) checks, $pass passed, $fail failed"
[ "$fail" = 0 ]
