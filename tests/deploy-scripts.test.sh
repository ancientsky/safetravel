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
# arrivals.json like pipeline/arrivals.py writes it (shape only), <minutes ago> [python expression run on d to break it]
arr() {
  python3 - "$M/releases/r1/data/arrivals.json" "$(iso_ago "$1")" "${2:-}" <<'PY'
import json, sys
path, ts, mutate = sys.argv[1:4]
rows = [{"id": "TPE|NRT|%d" % i, "airport": "TPE", "flight": "CI 10%d" % i, "from": "NRT", "country": "JP",
         "scheduled": ts[:16] + "+08:00", "estimated": None, "actual": None, "status": "on_time"} for i in range(3)]
d = {"generated_at": ts, "source": "tdx", "window": {"from": ts, "to": ts},
     "airports": {"TPE": {"name_zh": "桃園", "name_en": "Taoyuan", "flights": 2, "checkpoints": []},
                  "TSA": {"name_zh": "松山", "name_en": "Songshan", "flights": 1, "checkpoints": []}},
     "flights": rows}
rows[2]["airport"] = "TSA"
if mutate:
    exec(mutate)
json.dump(d, open(path, "w", encoding="utf-8"), ensure_ascii=False)
PY
}
mcheck() { # prints "<exit code> <first word>" and keeps the full line in $W/log
  local rc=0
  SAFETRAVEL_CONF=/dev/null BASE=$M bash "$ROOT/scripts/mirror/safetravel-sync.sh" --check >"$W/log" 2>&1 || rc=$?
  echo "$rc $(cut -d' ' -f1 "$W/log")"
}
touch "$M/state/last_success"; gen meta.json 60; arr 5
expect "site and arrivals fresh: OK" "$(mcheck)" "0 OK"
if grep -q 'arrivals 5 min old' "$W/log"; then ok "…and it reports the arrivals age"; else no "arrivals age" "$(cat "$W/log")"; fi
arr 180
expect "site fresh, arrivals 3 h old (download failing, old copy kept): WARNING" "$(mcheck)" "1 WARNING"
if grep -q 'arrivals board stale' "$W/log"; then ok "…naming the arrivals board"; else no "stale text" "$(cat "$W/log")"; fi
rm "$M/releases/r1/data/arrivals.json"
expect "site fresh, arrivals.json missing: WARNING" "$(mcheck)" "1 WARNING"
echo 'not json' > "$M/releases/r1/data/arrivals.json"
expect "site fresh, arrivals.json unreadable: WARNING" "$(mcheck)" "1 WARNING"
rm "$M/releases/r1/data/arrivals.json"
expect "ARR_WARN_MIN=0 turns the arrivals check off" "$(ARR_WARN_MIN=0 mcheck)" "0 OK"
arr 2
expect "arrivals recovered: OK again" "$(mcheck)" "0 OK"
# fresh generated_at, unusable flight content (#49): each is a WARNING that names the problem
badarr() { # badarr <label> <mutation> <text the line must contain>
  arr 3 "$2"
  expect "arrivals fresh but $1: WARNING" "$(mcheck)" "1 WARNING"
  if grep -qF -- "$3" "$W/log" && grep -q "check the airport's own flight information" "$W/log"; then ok "…saying: $3"; else no "$1 text" "$(cat "$W/log")"; fi
}
badarr "airports missing" 'del d["airports"]' "arrivals.json has no airports"
badarr "airports empty" 'd["airports"] = {}' "arrivals.json has no airports"
badarr "flights not a list" 'd["flights"] = {"TPE": rows}' "flights is not a list"
badarr "a row without a flight number" 'rows[1]["flight"] = ""' "1 of 3 flight rows lack a flight number"
badarr "a row without a time" 'del rows[0]["scheduled"]' "1 of 3 flight rows lack"
badarr "a row for an airport not listed" 'rows[2]["airport"] = "KHH"' "1 of 3 flight rows lack"
badarr "airport counts disagree with the rows" 'd["airports"]["TPE"]["flights"] = 40' "airport flight counts (41) do not match the 3 flight rows"
badarr "no flights at all" 'd["flights"] = []; d["airports"]["TPE"]["flights"] = 0; d["airports"]["TSA"]["flights"] = 0' "lists 0 flights in its window"
badarr "no window" 'del d["window"]' "arrivals.json has no window"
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

echo "== safetravel-sync.sh --check: one status per source (#49)"
touch "$M/state/last_success"; arr 2; gen meta.json 60
mcheck >/dev/null
for k in sync data cdc flights arrivals version; do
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

echo "== safetravel-sync.sh --check: arrivals freshness follows the board's own cadence (#49)"
# a fixed clock: 14:00 Taipei (day cadence) and 03:00 Taipei (night cadence); arrivals.json refresh_minutes day 10 / night 30
DAY=$(python3 -c 'import datetime; print(int(datetime.datetime(2026, 12, 19, 14, 0, tzinfo=datetime.timezone(datetime.timedelta(hours=8))).timestamp()))')
NIGHT=$((DAY - 11 * 3600))
arr_at() { # arr_at <now epoch> <minutes old>: a valid arrivals.json whose tdx_updated is that old
  python3 - "$M/releases/r1/data/arrivals.json" "$1" "$2" <<'PY'
import datetime, json, sys
path, now, mins = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
tz = datetime.timezone(datetime.timedelta(hours=8))
t = datetime.datetime.fromtimestamp(now - mins * 60, tz).isoformat(timespec="seconds")
rows = [{"id": "x", "airport": "TPE", "flight": "CI 101", "scheduled": t[:16] + "+08:00"}]
json.dump({"generated_at": t, "tdx_updated": t, "refresh_minutes": {"day": 10, "night": 30}, "window": {"from": t, "to": t},
           "airports": {"TPE": {"flights": 1}}, "flights": rows}, open(path, "w"))
PY
}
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
if grep -q 'version WARNING: serving aaaaaaa, public site at bbbbbbb for 45 min (mirror behind' "$W/log"; then ok "…naming both commits"; else no "version text" "$(cat "$W/log")"; fi
expect "VERSION_WARN_MIN=60 tolerates it longer" "$(VERSION_WARN_MIN=60 mcheck)" "0 OK"
vstatus a 1
expect "caught up: OK again" "$(mcheck)" "0 OK"
rm -f "$M/state/status.json" "$M/releases/r1/version.json"

echo "== safetravel-sync.sh status.json (what monitoring reads over HTTPS)"
sed '/^case "${1:-}" in/,$d' "$ROOT/scripts/mirror/safetravel-sync.sh" > "$W/sync-lib.sh"   # the functions only
gen meta.json 60 'd["sources"]["alerts"].update(ok=False, error="download_failed", reason="x", degraded=True); d["degraded"] = ["alerts"]'
( SAFETRAVEL_CONF=/dev/null BASE=$M; . "$W/sync-lib.sh"; trap - ERR; set +e; COMMIT=$(printf 'a%.0s' $(seq 40)); PUBLISHED=$(printf 'b%.0s' $(seq 40)); write_status ok "published r1" ) >"$W/log" 2>&1
st=$(python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); h = d["health"]["sources"]; print(d["provenance"], d["published_commit"][:3], d["health"]["status"], " ".join(k + "=" + h[k]["status"] for k in sorted(h)))' "$M/state/status.json" 2>&1)
expect "status.json: per-source health, the public commit and the provenance list" "$st" "data/sources.json bbb WARNING arrivals=OK cdc=WARNING data=OK flights=OK sync=OK version=OK"
gen meta.json 60; rm -f "$M/state/status.json"

echo "== safetravel-sync.sh check_release (what a new mirror release must hold)"
sed '/^case "${1:-}" in/,$d' "$ROOT/scripts/mirror/safetravel-sync.sh" > "$W/sync-lib.sh"   # the functions only
R=$W/release
mkdir -p "$R/data/epidemics" "$R/slides"
for f in index.html trip.html slide.html arrivals.html m.html help.html app.js styles.css data/static.html; do echo x > "$R/$f"; done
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
rm "$R/data/sources.json"
expect "release without data/sources.json: refused" "$(rel)" "refused"
if grep -q 'release is missing data/sources.json' "$W/log"; then ok "…naming it"; else no "missing text" "$(cat "$W/log")"; fi

echo
echo "deploy scripts: $((pass + fail)) checks, $pass passed, $fail failed"
[ "$fail" = 0 ]
