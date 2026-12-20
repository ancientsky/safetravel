#!/usr/bin/env bash
# SafeTravel TW — intranet mirror sync (docs/MIRROR.md).
#
# Copies the already-built site from GitHub — web/ of the commit the public site is serving, plus the live
# data/arrivals.json that only exists on GitHub Pages — into a new release directory, checks it, and switches the
# directory nginx serves with an atomic rename. It never contacts the original data sources (Taiwan CDC, MOFA/BOCA,
# MAC, TDX, CWA): GitHub Actions stays the only fetcher, and no API key lives on this machine.
#
# Which commit: the one named in <SITE_URL>/version.json, i.e. what GitHub Pages publishes after its checks
# (FOLLOW=published, the default). So the mirror never runs ahead of the public site with code that has not passed
# the checks there. FOLLOW=branch takes the tip of $BRANCH instead, as older versions of this script did.
#
#   safetravel-sync.sh             one sync; nothing is rebuilt when GitHub has nothing new
#                                  (run every 5 minutes by safetravel-sync.timer)
#   safetravel-sync.sh --check     monitoring (Nagios/Zabbix style): exit 0 OK, 1 WARNING, 2 CRITICAL
#   safetravel-sync.sh --rollback  serve the previous release again (until GitHub publishes something new)
#   safetravel-sync.sh --selftest  check this host: tools, the atomic switch, pruning, and that GitHub is reachable
#                                  (works in a temporary directory; the live site is not touched)
#   safetravel-sync.sh --arrivals-history [N]   flight counts per hour seen by this mirror, to choose ARR_MIN_FLIGHTS
#                                  (with N: how many recorded good snapshots ARR_MIN_FLIGHTS=N would have refused)
#
# Settings: /etc/safetravel/mirror.env (see mirror.env.example), or the file named by $SAFETRAVEL_CONF.
# Needs: bash, git >= 2.27, curl, rsync, python3 (3.7+), flock, find (GNU findutils) and basic coreutils.
# The steps that must behave identically everywhere — the atomic switch, date arithmetic — are done in python3,
# so GNU coreutils and the Rust coreutils of Ubuntu 25.10+ / 26.04 both work.
set -Eeuo pipefail
umask 022

CONF=${SAFETRAVEL_CONF:-/etc/safetravel/mirror.env}
# shellcheck source=/dev/null
if [ -r "$CONF" ]; then set -a; . "$CONF"; set +a; fi   # exported, so HTTPS_PROXY etc. reach git and curl
# Every path below is absolute. Started with "sudo -u safetravel" from an admin's home directory, the working
# directory is one this user cannot enter, and find then complains that it cannot return to it: work from /.
cd / 2>/dev/null || true

# iso_time(v), for every python3 step below that reads a time from the published data: Unix seconds of a REAL moment
# written as YYYY-MM-DDTHH:MM[:SS[.fraction]] followed by Z or +HH:MM / -HH:MM, else None. datetime.fromisoformat is
# not used: it reads 24:00 as the next day and differs between Python versions, and a damaged time must never be read
# as some other moment that happens to look fresh. Refused: a month outside 01-12, a day the month does not have, an
# hour above 23, a minute or second above 59, an offset outside -12:00..+14:00 or written -00:00, the year 0000, other
# characters. The same rule as pipeline/isotime.py and web/js/util.js isoTime (tests/fixtures/iso-times.json).
SAFETRAVEL_ISO_TIME_PY=$(cat <<'PY'
import datetime as _dt, re as _re
_ISO = _re.compile(r'\A([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]{1,9}))?)?'
                   r'(?:Z|([+-])([0-9]{2}):([0-9]{2}))\Z')
def iso_time(v):
    m = _ISO.match(v) if isinstance(v, str) else None
    if not m:
        return None
    y, mo, d, h, mi = (int(m.group(i)) for i in range(1, 6))
    s, off = int(m.group(6) or 0), 0
    if m.group(8):
        off = (-1 if m.group(8) == '-' else 1) * (int(m.group(9)) * 60 + int(m.group(10)))
        if int(m.group(10)) > 59 or off > 840 or off < -720 or (off == 0 and m.group(8) == '-'):
            return None
    if h > 23 or mi > 59 or s > 59:
        return None
    try:
        t = _dt.datetime(y, mo, d, h, mi, s, int((m.group(7) or '')[:3].ljust(3, '0')) * 1000)
    except ValueError:
        return None
    return (t - _dt.datetime(1970, 1, 1)).total_seconds() - off * 60
PY
)
export SAFETRAVEL_ISO_TIME_PY

REPO_URL=${REPO_URL:-https://github.com/ancientsky/safetravel.git}
BRANCH=${BRANCH:-main}
SITE_URL=${SITE_URL:-https://ancientsky.github.io/safetravel}
FOLLOW=${FOLLOW:-published}   # published: the commit in SITE_URL/version.json; branch: the tip of BRANCH
BASE=${BASE:-/srv/safetravel}
SELFTEST_DIR=""
if [ "${1:-}" = "--selftest" ]; then   # everything below then points into a throw-away directory
  SELFTEST_DIR=$(mktemp -d "${TMPDIR:-/tmp}/safetravel-selftest.XXXXXX")
  BASE=$SELFTEST_DIR
fi
KEEP_RELEASES=${KEEP_RELEASES:-12}
HTTP_TIMEOUT=${HTTP_TIMEOUT:-60}
WARN_AFTER_MIN=${WARN_AFTER_MIN:-30}      # --check: last successful sync older than this -> WARNING
CRIT_AFTER_MIN=${CRIT_AFTER_MIN:-120}     #                                                 -> CRITICAL
DATA_WARN_HOURS=${DATA_WARN_HOURS:-26}    # --check: data/meta.json older than this -> WARNING (upstream stalled)
ARR_WARN_MIN=${ARR_WARN_MIN:-auto}        # --check: data/arrivals.json out of date -> WARNING. auto: the board's own rule
                                          #   (older than 2 x its refresh_minutes day/night + 5 min, web/js/arrivals.js);
                                          #   a number of minutes overrides it; 0 = do not check (no arrivals board)
ARR_MIN_FLIGHTS=${ARR_MIN_FLIGHTS:-1}     # arrivals.json with fewer flights at ARR_AIRPORT that are not cancelled (window
                                          #   6 h) -> INVALID (ARR_AIRPORT empty: flights of every airport)
ARR_MAX_KB=${ARR_MAX_KB:-2048}            # arrivals.json bigger than this -> INVALID, never downloaded (it is about 50 KB)
ARR_REFRESH_MAX=${ARR_REFRESH_MAX:-180}   # refresh_minutes above this many minutes is not believed -> INVALID
ARR_AIRPORT=${ARR_AIRPORT-TPE}            # arrivals.json must list this airport (the board's default; set empty = any)
ARR_HISTORY_MAX=${ARR_HISTORY_MAX:-6048}  # lines kept in state/arrivals.history (one per new good snapshot: ~6 weeks)
VERSION_WARN_MIN=${VERSION_WARN_MIN:-30}  # --check: serving another commit than the public site for this long -> WARNING
                                          #   (also: the public version could not be read for this long)
CLOCK_WARN_SEC=${CLOCK_WARN_SEC:-300}     # --check: this host's clock off GitHub's by more than this -> WARNING (5 min,
                                          #   the tolerance the cdc and arrivals checks allow a clock)

REPO=$BASE/repo            # sparse, shallow git checkout (web/ only)
RELEASES=$BASE/releases    # one directory per published version, unchanged files hard-linked
WWW=$BASE/www              # nginx root; WWW/safetravel -> ../releases/<name>
LIVE=$WWW/safetravel
STATE=$BASE/state          # status.json, last arrivals.json, deployed fingerprint, lock
TMP=$BASE/tmp              # same filesystem as releases (atomic renames)

log()  { echo "safetravel-sync: $*"; }
warn() { echo "safetravel-sync: WARNING: $*" >&2; }

COMMIT=""
RELEASE_NAME=""

PUBLISHED=""   # the commit SITE_URL/version.json named at this run (set by sync_repo), for the version check

# status.json (also served read-only by nginx at /safetravel/_mirror/status.json) — written atomically. Besides the
# result of this run it carries `health`: one entry per source (sync, clock, data, cdc, flights, provenance, arrivals, version), the
# same evaluation --check prints (#49), and `provenance`: the per-file source and licence list (#57).
write_status() { # write_status <ok|error> <message>
  local h
  write_status_file "$1" "$2" '' || true
  # health last: it reads the status just written (published_commit) and the release being served
  h=$(health_json 2>/dev/null || echo '{}')
  write_status_file "$1" "$2" "$h" || true
}
write_status_file() { # write_status_file <ok|error> <message> <health json or empty>
  python3 - "$STATE/status.json" "$1" "$2" "$COMMIT" "$LIVE" "$REPO_URL" "$SITE_URL" "$PUBLISHED" "$3" <<'PY'
import json, os, sys, time
path, result, msg, commit, live, repo, site, published, health = sys.argv[1:10]
import datetime
# ISO 8601 with a colon in the offset (+08:00): time.strftime('%z') gives +0800, which Python before 3.11 cannot read
# back (datetime.fromisoformat) and the version check then took as "never seen" (#49 r5)
now = datetime.datetime.now().astimezone().isoformat(timespec='seconds')
try:
    with open(path, encoding='utf-8') as f:
        st = json.load(f)
except Exception:
    st = {}
def generated_at(rel):
    try:
        with open(os.path.join(live, rel), encoding='utf-8') as f:
            return json.load(f).get('generated_at')
    except Exception:
        return None
st.update(last_attempt=now, result=result, message=msg, source={'repo': repo, 'site': site})
if result == 'ok':
    st['last_success'] = now
if commit:
    st['commit'] = commit
if published:
    if st.get('published_commit') != published:   # first time this public version is seen
        st['published_seen_at'] = now
    st['published_commit'] = published
    st['published_checked_at'] = now   # the last time the public version could be read (version check, #49 r5)
st['release'] = os.path.basename(os.path.realpath(live)) if os.path.exists(live) else None
st['data_generated_at'] = generated_at('data/meta.json')
st['arrivals_generated_at'] = generated_at('data/arrivals.json')
st['provenance'] = 'data/sources.json'   # served at /safetravel/data/sources.json: sources, versions, licences (#57)
st['provenance_page'] = 'data/sources.html'   # the same list for people; every download on the site links to it (#57)
if health:
    try:
        st['health'] = json.loads(health)
    except ValueError:
        st['health'] = {}
tmp = path + '.tmp'
with open(tmp, 'w', encoding='utf-8') as f:
    json.dump(st, f, ensure_ascii=False, indent=2)
os.chmod(tmp, 0o644)
os.replace(tmp, path)
PY
}

fail() {
  trap - ERR
  echo "safetravel-sync: ERROR: $*" >&2
  write_status error "$*"
  exit 1
}
trap 'fail "unexpected failure at line $LINENO (see the journal)"' ERR

json_ok() { # json_ok <file> [required-top-level-key]
  python3 - "$1" "${2:-}" <<'PY' 2>/dev/null
import json, sys
with open(sys.argv[1], encoding='utf-8') as f:
    d = json.load(f)
if sys.argv[2] and not (isinstance(d, dict) and sys.argv[2] in d):
    sys.exit(1)
PY
}

need_tools() {
  local t
  for t in git curl rsync python3 flock sha256sum; do
    command -v "$t" >/dev/null 2>&1 || fail "missing command: $t"
  done
}

# ------------------------------------------------------------------ which commit: the one the public site serves
published_commit() { # prints the commit id in SITE_URL/version.json, or nothing
  local out=$TMP/version.json
  if curl -fsS --max-time "$HTTP_TIMEOUT" --retry 2 --retry-delay 5 -H 'Cache-Control: no-cache' \
       -o "$out" "$SITE_URL/version.json?t=$(date +%s)" 2>/dev/null; then
    python3 - "$out" <<'PY' 2>/dev/null || true
import json, re, sys
with open(sys.argv[1], encoding='utf-8') as f:
    c = str(json.load(f).get('commit', ''))
print(c if re.fullmatch(r'[0-9a-f]{40}', c) else '')
PY
  fi
  rm -f "$out"
}

# ------------------------------------------------------------------ git: web/ of that commit, shallow + sparse + blob-less
clone_repo() {
  rm -rf "$REPO"
  git clone --quiet --depth 1 --filter=blob:none --sparse --branch "$BRANCH" "$REPO_URL" "$REPO"
  git -C "$REPO" sparse-checkout set web
}
update_repo() { # update_repo <branch name or commit id>
  git -C "$REPO" remote set-url origin "$REPO_URL"
  git -C "$REPO" fetch --quiet --depth 1 origin "$1"
  git -C "$REPO" reset --quiet --hard FETCH_HEAD
  git -C "$REPO" gc --auto --quiet || true
}
sync_repo() {
  local want=$BRANCH
  if [ "$FOLLOW" = published ]; then
    want=$(published_commit)
    PUBLISHED=$want
    [ -n "$want" ] || fail "cannot read the published version ($SITE_URL/version.json); still serving the current release"
  fi
  if [ -d "$REPO/.git" ]; then
    update_repo "$want" || { warn "git update failed; cloning again"; clone_repo; update_repo "$want"; }
  else
    clone_repo
    update_repo "$want"
  fi
  COMMIT=$(git -C "$REPO" rev-parse HEAD)
  if [ "$FOLLOW" = published ] && [ "$COMMIT" != "$want" ]; then fail "checked out ${COMMIT:0:7}, wanted the published ${want:0:7}"; fi
  [ -s "$REPO/web/index.html" ] || fail "checkout has no web/index.html"
}

# ------------------------------------------------------------------ arrivals.json: only on GitHub Pages (not in git)
# arrivals_problem <file> [min flights] [newest data time seen, Unix s]: prints why an arrivals.json is not usable
# (INVALID), or nothing. ONE definition of "valid", used by the sync (keep the last good copy instead of a bad download)
# and by --check / status.json (#49). It applies the rules of the data contract (pipeline/validate.py check_arrivals,
# docs/ARRIVALS.md) that decide what the quarantine board shows, plus what only a clock can tell:
#   - the bytes: not over ARR_MAX_KB, JSON (not an HTML error page, not truncated), an object
#   - source tdx / tdx-anon; generated_at (and tdx_updated when set) ISO 8601 with a UTC offset, not in the future
#   - refresh_minutes day / night whole minutes 1..ARR_REFRESH_MAX, night_until an hour 0..23 (the board's stale rule
#     is built from them: 99999 would mean "never stale")
#   - window from < to, at most 24 h, and containing generated_at
#   - airports a non-empty object of IATA codes with a whole flight count, listing ARR_AIRPORT (TPE: the board's default
#     airport, which pipeline/arrivals.py always writes, even with 0 flights); flights a list whose rows each have a
#     unique id, a listed airport, a flight number, an IATA origin, a known status and valid times, with the best
#     time inside the window (catches a fresh file full of past or far-future flights), in time order
#   - each listed airport's count equal to the number of rows that carry it (not only the sum, #49 r6)
#   - the rest of the contract (every key it requires, text fields, codeshares, country, coordinates, checkpoints,
#     quota), so a file the validator refuses is not "usable" here; keys the contract does not know are accepted
#   - at least <min flights> flights that are not cancelled at ARR_AIRPORT (all airports when ARR_AIRPORT is empty;
#     the window is 6 h: Taoyuan alone always has arrivals)
#   - not older than a snapshot already published (a step back: GitHub Pages serving an older copy); a recorded newest
#     time later than now + 5 min is not believed (it can only come from a bad file or a clock that was wrong)
# Freshness (STALE) is judged separately, by the board's own rule (health_json). SAFETRAVEL_CHECK_NOW sets the clock.
arrivals_problem() {
  python3 - "$1" "${2:-1}" "${3:-}" "${SAFETRAVEL_CHECK_NOW:-$(date +%s)}" "$ARR_MAX_KB" "$ARR_REFRESH_MAX" "$ARR_AIRPORT" <<'PY' 2>/dev/null || echo "cannot be checked"
import datetime, json, os, re, sys
path, want, newest, now, max_kb, rmax, home = sys.argv[1:8]
def num(v, d):
    try:
        return int(v)
    except (TypeError, ValueError):
        return d
want, newest, now, max_kb, rmax = num(want, 1), num(newest, None), num(now, 0), num(max_kb, 2048), num(rmax, 180)
exec(os.environ['SAFETRAVEL_ISO_TIME_PY'])   # iso_time(): a real moment or None
TS = re.compile(r'\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?[+-][0-9]{2}:[0-9]{2}\Z')  # validate.py TS_ARR: offset mandatory
STATUS = ('arrived', 'on_time', 'early', 'delayed', 'changed', 'cancelled', 'other')   # validate.py ARR_STATUS
IATA = re.compile(r'^[A-Z]{3}\Z')   # \Z, not $: "TPE\n" is not a code (#49 r6)
ISO2 = re.compile(r'^[A-Z]{2}\Z')
CARO = re.compile(r'^[0-9A-Z-]{0,4}\Z')
TOP = ('generated_at', 'source', 'endpoint', 'tdx_updated', 'window', 'refresh_minutes', 'quota', 'airports', 'flights')
AIRPORT_KEYS = ('name_zh', 'name_en', 'lat', 'lon', 'flights', 'checkpoints')
ROW_KEYS = ('id', 'airport', 'flight', 'airline', 'codeshares', 'from', 'from_zh', 'from_en', 'country', 'lat', 'lon',
            'terminal', 'gate', 'checkpoint', 'apron', 'scheduled', 'estimated', 'actual', 'status', 'status_zh',
            'status_en', 'aircraft')
ROW_TEXT = ('airline', 'from_zh', 'from_en', 'country', 'terminal', 'gate', 'apron', 'status_zh', 'status_en', 'aircraft')
TPE = datetime.timezone(datetime.timedelta(hours=8))
SKEW = 300   # seconds a clock may be ahead
def ts(v):
    if not (isinstance(v, str) and TS.match(v)):
        return None
    return iso_time(v)
def hm(e):
    t = datetime.datetime.fromtimestamp(e, TPE)
    return '%d/%d %02d:%02d' % (t.month, t.day, t.hour, t.minute)
def short(v):
    return repr(v)[:30]
def isnum(v, lim=None):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and (lim is None or -lim <= v <= lim)
def whole(v):
    return type(v) is int and v >= 0
# The rest of the data contract (pipeline/validate.py check_arrivals), so that a file the pipeline's validator refuses
# is not one the mirror calls usable (#49 r6). Keys the contract does not know are NOT refused here: the mirror's
# script is updated by hand, and a key the pipeline adds later must not turn every mirror INVALID.
def entry_problem(a):
    miss = [k for k in AIRPORT_KEYS if k not in a]
    if miss:
        return 'has no %s' % miss[0]
    if not all(isinstance(a[k], str) and a[k] for k in ('name_zh', 'name_en')):
        return 'has no name'
    if not all(a[k] is None or isnum(a[k]) for k in ('lat', 'lon')):
        return 'has coordinates that are not numbers'
    cps = a['checkpoints']
    if not (isinstance(cps, list) and all(isinstance(c, dict) and c.get('id') in ('A', 'B', 'C', 'D') and isinstance(c.get('terminal'), str) for c in cps)):
        return 'has checkpoints that are not A-D with a terminal'
    return ''
def best_time(r):
    return ts(r['scheduled']) if r['status'] == 'cancelled' else (ts(r.get('actual')) or ts(r.get('estimated')) or ts(r['scheduled']))
def row_problem(r, ids, ap, lo, hi):
    if not isinstance(r, dict):
        return 'not an object'
    if not (isinstance(r.get('id'), str) and r['id'].strip()):
        return 'no id'
    if r['id'] in ids:
        return 'duplicate id %s' % short(r['id'])
    if not (isinstance(r.get('flight'), str) and r['flight'].strip()):
        return 'no flight number'
    if not isinstance(r.get('airport'), str) or r['airport'] not in ap:
        return 'airport %s not listed' % short(r.get('airport'))
    if not (isinstance(r.get('from'), str) and IATA.match(r['from'])):
        return 'origin %s is not an IATA code' % short(r.get('from'))
    if r.get('status') not in STATUS:
        return 'status %s unknown' % short(r.get('status'))
    if ts(r.get('scheduled')) is None:
        return 'scheduled time %s not ISO with a UTC offset' % short(r.get('scheduled'))
    if any(r.get(k) is not None and ts(r.get(k)) is None for k in ('estimated', 'actual')):
        return 'estimated / actual time not ISO with a UTC offset'
    miss = [k for k in ROW_KEYS if k not in r]
    if miss:
        return 'no %s' % miss[0]
    txt = [k for k in ROW_TEXT if not isinstance(r[k], str)]
    if txt:
        return '%s %s is not text' % (txt[0], short(r[txt[0]]))
    cs = r['codeshares']
    if not (isinstance(cs, list) and all(isinstance(x, str) for x in cs) and cs == sorted(cs)):
        return 'codeshares %s is not a sorted list of flight numbers' % short(cs)
    if r['country'] and not ISO2.match(r['country']):
        return 'country %s is not a two-letter code' % short(r['country'])
    if r['country'] == 'TW':
        return 'a domestic flight (country TW)'
    if not (r['lat'] is None or isnum(r['lat'], 90)) or not (r['lon'] is None or isnum(r['lon'], 180)):
        return 'origin coordinates %s, %s out of range' % (short(r['lat']), short(r['lon']))
    if r['checkpoint'] not in (None, 'A', 'B', 'C', 'D'):
        return 'checkpoint %s not A-D' % short(r['checkpoint'])
    if 'carousel' in r and not (isinstance(r['carousel'], str) and CARO.match(r['carousel'])):
        return 'carousel %s is not a short code' % short(r['carousel'])
    best = best_time(r)
    if not lo <= best <= hi:
        return 'time %s outside the window' % hm(best)
    return ''
def problem():
    size = os.path.getsize(path)
    if size > max_kb * 1024:
        return 'is %d KB, over ARR_MAX_KB=%d (not read)' % (size // 1024, max_kb)
    with open(path, 'rb') as f:
        raw = f.read()
    try:
        d = json.loads(raw.decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        head = raw.lstrip()[:1]
        if head == b'<':
            return 'is an HTML page, not JSON (an error page served as the file?)'
        return 'is not valid JSON (%s)' % ('empty file' if not raw.strip() else 'truncated or damaged download?')
    if not isinstance(d, dict):
        return 'is not a JSON object (%s)' % type(d).__name__
    if d.get('source') not in ('tdx', 'tdx-anon'):
        return 'source %s is not tdx / tdx-anon' % short(d.get('source'))
    gen = ts(d.get('generated_at'))
    if gen is None:
        return 'generated_at %s is not an ISO time with a UTC offset' % short(d.get('generated_at'))
    if d.get('tdx_updated') is not None and ts(d.get('tdx_updated')) is None:
        return 'tdx_updated %s is not an ISO time with a UTC offset' % short(d.get('tdx_updated'))
    t = ts(d.get('tdx_updated')) or gen
    for k, v in (('generated_at', gen), ('tdx_updated', ts(d.get('tdx_updated')))):
        if v is not None and v > now + SKEW:
            return '%s %s is in the future (a wrong clock upstream or on this host: see the clock line)' % (k, hm(v))
    rm = d.get('refresh_minutes')
    if not isinstance(rm, dict):
        return 'has no refresh_minutes (the board cannot tell when it is out of date)'
    for k in ('day', 'night'):
        if not (type(rm.get(k)) is int and 1 <= rm[k] <= rmax):
            return 'refresh_minutes.%s %s is not a whole number of minutes 1-%d' % (k, short(rm.get(k)), rmax)
    if 'night_until' in rm and not (type(rm['night_until']) is int and 0 <= rm['night_until'] <= 23):
        return 'refresh_minutes.night_until %s is not an hour 0-23' % short(rm['night_until'])
    w = d.get('window')
    lo, hi = (ts(w.get('from')), ts(w.get('to'))) if isinstance(w, dict) else (None, None)
    if lo is None or hi is None:
        return 'has no window (from / to with a UTC offset)'
    if not lo < hi <= lo + 86400:
        return 'window %s - %s is empty, reversed or longer than 24 h' % (hm(lo), hm(hi))
    if not lo <= gen <= hi:
        return 'window %s - %s does not contain its own generated_at %s' % (hm(lo), hm(hi), hm(gen))
    miss = [k for k in TOP if k not in d]
    if miss and miss != ['airports']:   # (no airports: the more telling message below)
        return 'has no %s' % ', '.join(k for k in miss if k != 'airports')
    if not isinstance(d['endpoint'], str):
        return 'endpoint %s is not text' % short(d['endpoint'])
    q = d['quota']
    if not (isinstance(q, dict) and all(whole(q.get(k)) for k in ('calls_month', 'cap_month', 'calls_day'))
            and isinstance(q.get('month'), str) and re.match(r'^\d{4}-\d{2}\Z', q['month'])
            and isinstance(q.get('day'), str) and re.match(r'^\d{4}-\d{2}-\d{2}\Z', q['day'])
            and q['day'].startswith(q['month']) and q['calls_day'] <= q['calls_month']):
        return 'quota %s is not a valid call counter' % short(q)
    ap = d.get('airports')
    if not isinstance(ap, dict) or not ap:
        return 'has no airports'
    for k, a in ap.items():
        if not IATA.match(k):
            return 'airport key %s is not an IATA code' % short(k)
        if not (isinstance(a, dict) and type(a.get('flights')) is int and a['flights'] >= 0):
            return 'airport %s has no valid flight count' % short(k)
        why = entry_problem(a)
        if why:
            return 'airport %s %s' % (k, why)
    if home.strip() and home.strip() not in ap:
        return 'does not list %s (airports: %s; a file for another airport?)' % (home.strip(), ', '.join(sorted(map(str, ap)))[:60])
    fl = d.get('flights')
    if not isinstance(fl, list):
        return 'flights is not a list'
    ids, bad, last = set(), [], None
    for i, r in enumerate(fl):
        why = row_problem(r, ids, ap, lo, hi)
        if not why:
            best = best_time(r)
            if last is not None and best < last:
                why = 'out of time order (rows must be sorted by best time)'
            last = best
        if isinstance(r, dict) and isinstance(r.get('id'), str):
            ids.add(r['id'])
        if why:
            bad.append((i, why))
    if bad:
        return '%d of %d flight rows are unusable (first #%d: %s)' % (len(bad), len(fl), bad[0][0], bad[0][1])
    # each listed airport's count against the rows that carry it (#49 r6): a sum alone lets a file with TPE 100 /
    # KHH 29 and 129 rows that are all TPE through. Rows of airports not listed were refused row by row above.
    rows_at = {k: 0 for k in ap}
    for r in fl:
        rows_at[r['airport']] += 1
    off = ['%s says %d, rows %d' % (k, ap[k]['flights'], rows_at[k]) for k in sorted(ap) if ap[k]['flights'] != rows_at[k]]
    if off:
        return 'airport flight counts do not match the rows: %s' % ', '.join(off)[:120]
    # ARR_MIN_FLIGHTS counts the flights of ARR_AIRPORT (the board's airport) that are not cancelled; with
    # ARR_AIRPORT empty, those of every airport. Another airport's flights do not make the board's airport usable.
    at = [r for r in fl if r['airport'] == home.strip()] if home.strip() else fl
    where = ' at %s' % home.strip() if home.strip() else ''
    live = [r for r in at if r['status'] != 'cancelled']
    if len(live) < want:
        if not at:
            return 'lists 0 flights%s in its window (expected at least %d)' % (where, want)
        return 'lists %d flights%s, %d of them cancelled (expected at least %d that are not)' % (len(at), where, len(at) - len(live), want)
    if newest is not None and newest <= now + SKEW and t < newest - 60:
        return 'is older (%s) than the copy of %s already published (a step back)' % (hm(t), hm(newest))
    return ''
print(problem())
PY
}
arrivals_time() { # arrivals_time <file>: its data time (tdx_updated, else generated_at) in Unix seconds, or nothing
  python3 -c 'import json, os, sys
exec(os.environ["SAFETRAVEL_ISO_TIME_PY"])
d = json.load(open(sys.argv[1], encoding="utf-8"))
print(int(iso_time(d.get("tdx_updated") or d["generated_at"])))' "$1" 2>/dev/null || true
}

# The last good copy is kept in $STATE/arrivals.json. A download is taken only when arrivals_problem finds nothing
# (or there is no usable copy yet); otherwise the reason is kept in $STATE/arrivals.rejected for --check, and removed
# again by the next good download (recovery clears it). $STATE/arrivals.newest: the newest data time of a good copy
# published so far (the "step back" reference). Only a copy that is itself usable is a reference: a bad first download
# (e.g. a time 3 h ahead) kept for lack of anything better must not lock out every good one after it (#49 r5).
# $STATE/arrivals.history: one line per new good snapshot, "<data time, Unix s> <flights not cancelled> <of them at
# ARR_AIRPORT>", for --arrivals-history (choosing ARR_MIN_FLIGHTS from this mirror's own record).
# $STATE/clock: "<when, Unix s> <GitHub's clock minus this host's, s>" from the Date header of the download (clock line).
fetch_arrivals() {
  local out=$TMP/arrivals.json hdr=$TMP/arrivals.hdr bad="" prev="" t
  if [ -f "$STATE/arrivals.json" ] && [ -z "$(arrivals_problem "$STATE/arrivals.json" "$ARR_MIN_FLIGHTS")" ]; then
    prev=$(arrivals_time "$STATE/arrivals.json")
  fi
  if curl -fsS --max-time "$HTTP_TIMEOUT" --retry 2 --retry-delay 5 -H 'Cache-Control: no-cache' --max-filesize "$((ARR_MAX_KB * 1024))" \
       -D "$hdr" -o "$out" "$SITE_URL/data/arrivals.json?t=$(date +%s)"; then
    record_clock "$hdr"
    bad=$(arrivals_problem "$out" "$ARR_MIN_FLIGHTS" "$prev")
    if [ -z "$bad" ] || [ -z "$prev" ]; then
      if [ -n "$bad" ] && [ -f "$STATE/arrivals.json" ]; then   # two unusable copies: keep the one already served
        warn "downloaded arrivals.json $bad; keeping the previous copy (also unusable)"
        printf '%s\t%s\n' "$(date +%s)" "$bad" > "$STATE/arrivals.rejected"
        rm -f "$out" "$hdr"
        return
      fi
      [ -z "$bad" ] || warn "downloaded arrivals.json $bad; publishing it anyway (there is no previous copy)"
      mv -f "$out" "$STATE/arrivals.json"
      if [ -z "$bad" ]; then
        rm -f "$STATE/arrivals.rejected"
        t=$(arrivals_time "$STATE/arrivals.json")
        if [ -n "$t" ] && [ "$t" -gt "$(cat "$STATE/arrivals.newest" 2>/dev/null || echo 0)" ]; then echo "$t" > "$STATE/arrivals.newest"; fi
        record_history "$STATE/arrivals.json"   # skipped when this data time is already the last line
      else printf '%s\t%s\n' "$(date +%s)" "$bad" > "$STATE/arrivals.rejected"; fi
      rm -f "$hdr"
      return
    fi
    warn "downloaded arrivals.json $bad; keeping the previous copy"
    printf '%s\t%s\n' "$(date +%s)" "$bad" > "$STATE/arrivals.rejected"
    rm -f "$out" "$hdr"
    return
  fi
  rm -f "$out" "$hdr"
  if [ -f "$STATE/arrivals.json" ]; then warn "arrivals.json not refreshed; keeping the previous copy"
  else warn "arrivals.json unavailable; the arrivals board stays empty until it can be downloaded"; fi
}
record_history() { # record_history <good arrivals.json>: append its counts to $STATE/arrivals.history, keep the last lines
  python3 - "$1" "$STATE/arrivals.history" "$ARR_AIRPORT" "$ARR_HISTORY_MAX" <<'PY' 2>/dev/null || true
import datetime, json, os, sys
src, hist, home, keep = sys.argv[1], sys.argv[2], sys.argv[3].strip(), int(sys.argv[4] or 6048)
d = json.load(open(src, encoding='utf-8'))
exec(os.environ['SAFETRAVEL_ISO_TIME_PY'])
t = int(iso_time(d.get('tdx_updated') or d['generated_at']))
live = [r for r in d['flights'] if r.get('status') != 'cancelled']
line = '%d\t%d\t%d\n' % (t, len(live), sum(1 for r in live if r.get('airport') == home) if home else len(live))
try:
    with open(hist, encoding='utf-8') as f:
        lines = f.readlines()
except OSError:
    lines = []
if lines and lines[-1].split('\t')[0] == str(t):
    sys.exit(0)
lines = (lines + [line])[-max(keep, 1):]
with open(hist + '.tmp', 'w', encoding='utf-8') as f:
    f.writelines(lines)
os.replace(hist + '.tmp', hist)
PY
}
record_clock() { # record_clock <curl header file>: GitHub's clock (HTTP Date) minus this host's, into $STATE/clock
  python3 - "$1" "$STATE/clock" "${SAFETRAVEL_CHECK_NOW:-}" <<'PY' 2>/dev/null || true
import email.utils, os, sys, time
hdr, out, fake = sys.argv[1:4]
now = int(fake) if fake else int(time.time())
date = None
with open(hdr, encoding='latin-1') as f:
    for ln in f:
        if ln.lower().startswith('date:'):
            date = ln.split(':', 1)[1].strip()   # the last one wins (after redirects)
if not date:
    sys.exit(0)
server = int(email.utils.parsedate_to_datetime(date).timestamp())
with open(out + '.tmp', 'w') as f:
    f.write('%d\t%d\n' % (now, server - now))
os.replace(out + '.tmp', out)
PY
}

fingerprint() {
  {
    echo "$COMMIT"
    if [ -f "$STATE/arrivals.json" ]; then sha256sum < "$STATE/arrivals.json"; fi
  } | sha256sum | cut -c1-64
}

# ------------------------------------------------------------------ release: build, check, switch, prune
# Only plain files and directories are ever published. A symbolic link committed under web/ could point at a file
# of this host (nginx follows links), so a checkout that contains one — or a submodule — is refused outright.
only_plain_files() { # only_plain_files <dir>: true when the tree holds nothing but regular files and directories
  local odd
  odd=$(find "$1" \( -type l -o ! \( -type f -o -type d \) \) -print 2>/dev/null | head -n 5)
  if [ -n "$odd" ]; then
    warn "not a regular file (symbolic link or special file); refusing to publish: $(echo "$odd" | tr '\n' ' ')"
    return 1
  fi
}

check_release() { # check_release <dir>
  local d=$1 f
  only_plain_files "$d" || return 1
  for f in index.html trip.html slide.html arrivals.html m.html help.html app.js styles.css data/meta.json data/epidemics.json data/alerts.json \
           data/world.json data/sources.json data/sources.html data/static.html slides/slides.json; do
    [ -s "$d/$f" ] || { warn "release is missing $f"; return 1; }
  done
  python3 - "$d" <<'PY' || return 1
import json, os, sys
bad = []
for root, _, files in os.walk(sys.argv[1]):
    for n in files:
        if n.endswith('.json'):
            p = os.path.join(root, n)
            try:
                with open(p, encoding='utf-8') as f:
                    json.load(f)
            except Exception as e:
                bad.append('%s: %s' % (p, e))
if bad:
    sys.stderr.write('invalid JSON:\n  ' + '\n  '.join(bad[:10]) + '\n')
    sys.exit(1)
PY
  # data/sources.json lists every data file with its size and SHA-256 (#57): a file that differs is reported, not
  # refused (the copy is what GitHub serves; the public site's deploy already checked the list)
  python3 - "$d" <<'PY' || true
import hashlib, json, os, sys
d = os.path.join(sys.argv[1], 'data')
with open(os.path.join(d, 'sources.json'), encoding='utf-8') as f:
    files = json.load(f).get('files') or []
def sha(p):
    with open(p, 'rb') as f:
        return hashlib.sha256(f.read()).hexdigest()
odd = []
for e in files:
    rel = str(e.get('path', ''))[len('data/'):]
    pairs = [(rel + n, x.get('sha256')) for n, x in (e.get('files') or {}).items()] if rel.endswith('/') else [(rel, e.get('sha256'))]
    for r, h in pairs:
        p = os.path.join(d, r)
        if h and (not os.path.isfile(p) or sha(p) != h):
            odd.append(r)
if odd:
    sys.stderr.write('safetravel-sync: WARNING: differs from data/sources.json: %s\n' % ' '.join(odd[:10]))
PY
}

# version.json: open pages (web/js/autoreload.js) reload when "code" changes. Same hash as the GitHub deploys
# compute (.github/scripts/stamp-version.sh): the site's code files only, data left out — keep the two in step.
# Written as a new file + rename: release files may be hard links shared with older releases.
stamp_version() { # stamp_version <release dir>
  local code
  code=$(git -C "$REPO" ls-tree -r HEAD -- web | grep -vE $'\tweb/(data|slides)/|\tweb/version\\.json$' | sha256sum | cut -c1-16)
  printf '{"code": "%s", "commit": "%s"}\n' "$code" "$COMMIT" > "$1/version.json.new"
  mv -f "$1/version.json.new" "$1/version.json"
}

switch_to() { # switch_to <release name>: rename(2) over the symlink, so a request sees the old or the new tree
  # python3 rather than "ln -sfn" + "mv -T": os.replace is exactly one rename(2) on every system, whatever
  # coreutils the host has (GNU, or the Rust ones Ubuntu 26.04 installs by default)
  python3 - "$WWW" "$1" <<'PY'
import os, sys
www, name = sys.argv[1:3]
tmp = os.path.join(www, '.safetravel.new')
try:
    os.unlink(tmp)
except FileNotFoundError:
    pass
os.symlink('../releases/' + name, tmp)
os.replace(tmp, os.path.join(www, 'safetravel'))
PY
}

build_release() {
  local prev="" new
  if [ -e "$LIVE" ]; then prev=$(readlink -f "$LIVE"); fi
  RELEASE_NAME=$(date -u +%Y%m%dT%H%M%SZ)-${COMMIT:0:7}
  new=$RELEASES/$RELEASE_NAME
  rm -rf "$TMP/release"
  # the checkout itself must be plain files (git mode 120000 = symbolic link, 160000 = submodule)
  if git -C "$REPO" ls-tree -r HEAD -- web | grep -qvE '^100(644|755) '; then
    fail "web/ contains a symbolic link or submodule in ${COMMIT:0:7}; still serving $(basename "${prev:-none}")"
  fi
  only_plain_files "$REPO/web" || fail "web/ checkout is not plain files; still serving $(basename "${prev:-none}")"
  # unchanged files become hard links to the previous release: a new release costs almost no disk or time.
  # --no-links / --no-devices / --no-specials: even if a link got this far it would not be copied
  rsync -a --no-links --no-devices --no-specials --exclude='.git*' ${prev:+--link-dest="$prev"} "$REPO/web/" "$TMP/release/"
  if [ -f "$STATE/arrivals.json" ]; then
    rm -f "$TMP/release/data/arrivals.json"   # never write through a hard link into an older release
    install -m 644 "$STATE/arrivals.json" "$TMP/release/data/arrivals.json"
  fi
  stamp_version "$TMP/release"
  check_release "$TMP/release" || { rm -rf "$TMP/release"; fail "new release failed its checks; still serving $(basename "${prev:-none}")"; }
  mv "$TMP/release" "$new"
  switch_to "$RELEASE_NAME"
  fingerprint > "$STATE/deployed.fp"
}

prune_releases() {
  local live d
  live=$(readlink -f "$LIVE" 2>/dev/null || true)
  # everything but the newest $KEEP_RELEASES (awk, not "head -n -N": the same on every coreutils)
  find "$RELEASES" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort |
    awk -v keep="$KEEP_RELEASES" '{ a[NR] = $0 } END { for (i = 1; i <= NR - keep; i++) print a[i] }' |
    while read -r d; do
      if [ -n "$d" ] && [ "$RELEASES/$d" != "$live" ]; then rm -rf -- "${RELEASES:?}/$d"; fi
    done
}

# ------------------------------------------------------------------ modes
do_sync() {
  mkdir -p "$REPO" "$RELEASES" "$WWW" "$STATE" "$TMP"   # first: a failure below is recorded in state/status.json
  need_tools
  exec 9>"$STATE/sync.lock"
  flock -n 9 || { log "another sync is still running; skipping this one"; exit 0; }

  sync_repo
  fetch_arrivals
  if [ -e "$LIVE" ] && [ "$(fingerprint)" = "$(cat "$STATE/deployed.fp" 2>/dev/null)" ]; then
    write_status ok "up to date (${COMMIT:0:7})"
    touch "$STATE/last_success"
    log "up to date (${COMMIT:0:7})"
    return
  fi
  build_release
  prune_releases
  write_status ok "published $RELEASE_NAME"
  touch "$STATE/last_success"
  log "published $RELEASE_NAME"
}

do_rollback() {
  exec 9>"$STATE/sync.lock"
  flock -w 120 9 || fail "a sync is running; try again"
  local cur prev
  cur=$(basename "$(readlink -f "$LIVE")")
  prev=$(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort | awk -v c="$cur" '$0 < c' | tail -n 1)
  [ -n "$prev" ] || fail "no release older than $cur"
  switch_to "$prev"
  write_status ok "rolled back from $cur to $prev"
  log "now serving $prev (was $cur). The next change on GitHub is published as usual;"
  log "to hold this version, stop the timer: systemctl stop safetravel-sync.timer"
}

generated_epoch() { # generated_epoch <json file>: its top-level generated_at as Unix seconds, or nothing
  python3 -c 'import json, os, sys
exec(os.environ["SAFETRAVEL_ISO_TIME_PY"])
print(int(iso_time(json.load(open(sys.argv[1], encoding="utf-8"))["generated_at"])))' "$1" 2>/dev/null || true
}

# health_json: one status per source, as JSON on stdout (#49). Used by --check and written into status.json.
#   sync      the last successful sync (WARN_AFTER_MIN / CRIT_AFTER_MIN); a failed last attempt is named
#   clock     this host's clock against GitHub's HTTP Date at the last download (CLOCK_WARN_SEC)
#   provenance data/sources.json readable, no source marked as reusing older data
#   valid_until (top level) the earliest moment a state above changes with no new sync: for monitors reading status.json
#   data      data/meta.json generated_at: the last data update GitHub published (DATA_WARN_HOURS)
#   cdc       meta.json sources.alerts / epidemics: a reused CDC snapshot (latest update failed) is a WARNING (#56);
#             so is a record that does not confirm a current download (ok not true, a time later than this host's
#             clock, an old download: the rule of web/js/util.js cdcRecordCheck, #41 r5)
#   flights   meta.json sources.flights: the route map's TDX snapshot (static fallback or failed update: WARNING),
#             judged by the same record rule as cdc (#49 r5)
#   arrivals  data/arrivals.json, with a "state": MISSING (not in the release), INVALID (arrivals_problem: unusable
#             content, whatever its time says), STALE (out of date by the board's own rule, 2 x refresh_minutes
#             day/night + 5 min, web/js/arrivals.js arrivalsStale, unless ARR_WARN_MIN overrides) or OK; a download
#             the sync refused (last good copy kept) is named too, until a good one arrives
#   version   the commit served (version.json of the live release) against the one the public site published
#             (status.json published_commit, recorded by the sync): different for VERSION_WARN_MIN or longer -> WARNING;
#             so is a public version that could not be read for that long (published_checked_at)
# SAFETRAVEL_CHECK_NOW (Unix seconds) replaces the clock (tests).
health_json() {
  local now arr_bad="" last=""
  now=${SAFETRAVEL_CHECK_NOW:-$(date +%s)}
  [ -f "$STATE/last_success" ] && last=$(python3 -c 'import os, sys; print(int(os.path.getmtime(sys.argv[1])))' "$STATE/last_success")
  if [ -f "$LIVE/data/arrivals.json" ]; then
    arr_bad=$(SAFETRAVEL_CHECK_NOW=$now arrivals_problem "$LIVE/data/arrivals.json" "$ARR_MIN_FLIGHTS" "$(cat "$STATE/arrivals.newest" 2>/dev/null)")
  fi
  python3 - "$LIVE" "$STATE/status.json" "$now" "$last" "$arr_bad" "$WARN_AFTER_MIN" "$CRIT_AFTER_MIN" "$DATA_WARN_HOURS" \
    "$ARR_WARN_MIN" "$VERSION_WARN_MIN" "$ARR_REFRESH_MAX" "$(head -n 1 "$STATE/arrivals.rejected" 2>/dev/null)" "$ARR_MAX_KB" \
    "$(head -n 1 "$STATE/clock" 2>/dev/null)" "$CLOCK_WARN_SEC" "$FOLLOW" <<'PY'
import datetime, json, os, re, sys
live, status_path, now, last, arr_bad, warn_min, crit_min, data_h, arr_warn, ver_min, rmax, rejected, max_kb, clock, clock_warn, follow = sys.argv[1:17]
now = int(now)
NEXT = []   # moments at which a state shown here changes by itself, with no new sync: health.valid_until (#49 r5)
def until(e):
    if e is not None and e > now:
        NEXT.append(int(e))
TPE = datetime.timezone(datetime.timedelta(hours=8))
def load(p):
    try:
        with open(p, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None
exec(os.environ['SAFETRAVEL_ISO_TIME_PY'])
def epoch(v):   # a real moment with its UTC offset, or None (iso_time above)
    e = iso_time(v)
    return None if e is None else int(e)
def num(v, d):
    try:
        return int(v)
    except (TypeError, ValueError):
        return d
def mdhm(v):
    e = epoch(v)
    if e is None:
        return 'unknown time'
    t = datetime.datetime.fromtimestamp(e, TPE)
    return '%d/%d %02d:%02d' % (t.month, t.day, t.hour, t.minute)
H = {}
def put(k, code, detail):
    H[k] = {'status': ('OK', 'WARNING', 'CRITICAL')[code], 'detail': detail}
# sync
if not last:
    put('sync', 2, 'never synced successfully')
else:
    age = (now - int(last)) // 60
    code = 2 if age >= num(crit_min, 120) else 1 if age >= num(warn_min, 30) else 0
    st0 = load(status_path) or {}
    failed = ('; last attempt failed: %s' % str(st0.get('message') or 'see the journal')[:160]) if st0.get('result') == 'error' else ''
    put('sync', code, ('last successful sync %d min ago' if code else 'synced %d min ago') % age + failed)
    until(int(last) + num(warn_min, 30) * 60 if code == 0 else int(last) + num(crit_min, 120) * 60 if code == 1 else None)
# clock: this host's clock against GitHub's (HTTP Date of the last arrivals download, recorded by the sync). Every
# time rule here (sync, data, cdc, arrivals, version) reads this host's clock: off by more than CLOCK_WARN_SEC (5 min,
# the tolerance the cdc and arrivals checks allow) and they cannot be trusted, in either direction (#49 r5).
ct, _, off = clock.partition('\t')
ct, off = num(ct, None), num(off.strip(), None)
if ct is None or off is None:
    put('clock', 0, "not measured yet (each sync compares this host's clock with GitHub's)")
elif abs(off) > num(clock_warn, 300):
    put('clock', 1, "this host's clock is %d min %s GitHub's (measured %s): fix the time sync (NTP); every age above is off by as much"
        % (round(abs(off) / 60), 'behind' if off > 0 else 'ahead of', mdhm(datetime.datetime.fromtimestamp(ct, TPE).isoformat())))
else:
    put('clock', 0, "within %d s of GitHub's" % abs(off))
meta = load(os.path.join(live, 'data/meta.json'))
gv = meta.get('generated_at') if isinstance(meta, dict) else None
g = epoch(gv)   # None without an offset (its meaning would depend on this host's TZ) or when not a real moment
if meta is None:
    put('data', 1, 'data/meta.json unreadable')
elif g is None:
    put('data', 1, 'data/meta.json generated_at %r is not a real time with a UTC offset' % (str(gv)[:30] if gv is not None else None))
elif g > now + 300:
    put('data', 1, "data/meta.json generated_at %s is later than this host's clock (a wrong clock here or upstream)" % mdhm(gv))
else:
    hours = (now - g) // 3600
    put('data', 1 if hours >= num(data_h, 26) else 0, 'data %d h old%s' % (hours, ' (upstream update stalled?)' if hours >= num(data_h, 26) else ''))
    until(g + num(data_h, 26) * 3600)
srcs = (meta or {}).get('sources') or {} if isinstance(meta, dict) else {}
# Per-source records of meta.json (ok, degraded, fetched_at, attempted_at: pipeline/export.py) are judged for cdc
# (alerts, epidemics) and flights below by one rule; the sources-and-licences list (data/sources.json) has its own
# line, provenance, and is named in status.json 'provenance'.
# cdc: alerts + epidemics, the levels and notices every page shows. OK only for a record that positively confirms a
# current download: the rule of web/js/util.js cdcRecordCheck (#41 r5) — ok is true (a boolean), not reused (degraded
# not true, not listed in meta.json degraded), fetched_at / attempted_at readable full times not later than this host's
# clock + CDC_SKEW (5 min, util.js CDC_CLOCK_SKEW_MIN), fetched_at not more than CDC_SKEW after attempted_at, under
# DATA_WARN_HOURS old.
CDC_SKEW = 5 * 60
def rec_epoch(v):
    e = epoch(v)
    return e if e is not None and e >= 1451606400 else None  # not before 2016 (epoch 0 is no download time)
def listed(k):
    # meta.json `degraded` marks source k as reused: the rule of util.js degradedLists. The pipeline writes a list of
    # keys of `sources`; anything else that is there cannot be read as "this source is fine" (a string, true, an
    # object, a non-string entry, another letter case, a name that is no source) and marks it too.
    d = meta.get('degraded') if isinstance(meta, dict) else None
    if d is None or d is False:
        return False
    if not isinstance(d, list):
        return True
    known = list(srcs) if isinstance(srcs, dict) else []
    return any(not isinstance(x, str) or x.strip().lower() == k or x not in known for x in d)
def cdc_issue(k, s):
    if s.get('ok') is False or s.get('degraded') is True or listed(k):
        return 'reused'
    fa, aa = rec_epoch(s.get('fetched_at')), rec_epoch(s.get('attempted_at'))
    if (fa is not None and fa > now + CDC_SKEW) or (aa is not None and aa > now + CDC_SKEW):
        return 'future'
    if (s.get('ok') is not True or fa is None or ('degraded' in s and not isinstance(s['degraded'], bool))
            or (s.get('attempted_at') is not None and aa is None) or (aa is not None and fa > aa + CDC_SKEW)):
        return 'unverified'
    if now - fa >= num(data_h, 26) * 3600:
        return 'old'
    until(fa + num(data_h, 26) * 3600)
    return ''
issues = [(k, s, cdc_issue(k, s)) for k, s in ((k, srcs.get(k)) for k in ('alerts', 'epidemics')) if isinstance(s, dict)]
# alerts.json carries its own copy of the alerts record (`source`, written in the same publish). It is judged too: a
# copy that says reused, or does not confirm its download, while meta.json says all is well means the two files are
# not of one publish — the pages then go by the one that vouches for less (util.js alertsRecord), and so does this line.
adoc = load(os.path.join(live, 'data/alerts.json'))
own = adoc.get('source') if isinstance(adoc, dict) else None
if isinstance(own, dict):
    issues.append(('alerts.json source', own, cdc_issue('alerts', own)))
elif own is not None:
    issues.append(('alerts.json source', {}, 'unverified'))
bad = [(k, s) for k, s, i in issues if i == 'reused']
other = [(k, s, i) for k, s, i in issues if i and i != 'reused']
if not srcs:
    put('cdc', 1, 'no source state in data/meta.json')
elif bad:
    k, s = bad[0]
    put('cdc', 1, 'Taiwan CDC %s: reusing the snapshot downloaded %s (latest update failed: %s)'
        % ('/'.join(x for x, _ in bad), mdhm(s.get('fetched_at')) if s.get('fetched_at') else 'never', s.get('error') or s.get('reason') or 'unknown'))
elif other:
    k, s, i = other[0]
    names = '/'.join(x for x, _, _ in other)
    put('cdc', 1, {'future': 'Taiwan CDC %s: download time %s is later than this host\'s clock (check the clock)' % (names, s.get('fetched_at') or s.get('attempted_at')),
                   'unverified': 'Taiwan CDC %s: the download record does not confirm a successful download (ok=%r, fetched_at=%r)' % (names, s.get('ok'), s.get('fetched_at')),
                   'old': 'Taiwan CDC %s: last successful download %s, over %s h ago' % (names, mdhm(s.get('fetched_at')), num(data_h, 26))}[i])
elif not any(isinstance(srcs.get(k), dict) for k in ('alerts', 'epidemics')):
    put('cdc', 1, 'no Taiwan CDC source state in data/meta.json')
else:
    put('cdc', 0, 'Taiwan CDC downloaded %s' % mdhm((srcs.get('alerts') or {}).get('fetched_at')))
f = srcs.get('flights') if isinstance(srcs.get('flights'), dict) else None
fi = cdc_issue('flights', f) if f is not None else None   # the same record rule as cdc (#49 r5)
if f is None:
    put('flights', 1, 'no flights state in data/meta.json')
elif fi == 'reused':
    put('flights', 1, 'route map flights from %s (latest update failed: %s)' % (f.get('date') or 'unknown day', f.get('error') or f.get('reason') or 'unknown'))
elif fi == 'future':
    put('flights', 1, "route map flights: download time %s is later than this host's clock (check the clock)" % (f.get('fetched_at') or f.get('attempted_at')))
elif fi == 'unverified':
    put('flights', 1, 'route map flights: the download record does not confirm a successful download (ok=%r, fetched_at=%r)' % (f.get('ok'), f.get('fetched_at')))
elif fi == 'old':
    put('flights', 1, 'route map flights: last successful download %s, over %s h ago' % (mdhm(f.get('fetched_at')), num(data_h, 26)))
else:
    put('flights', 0, 'route map flights %s' % (f.get('date') or ''))
# provenance: data/sources.json, the sources-and-licences list every download links to (#57). The release check
# refuses a release without it; here, a source the list marks as reusing older data (latest update failed: also the
# travel warnings and weather, which have no line of their own) is a WARNING.
sj = load(os.path.join(live, 'data/sources.json'))
if not isinstance(sj, dict) or not isinstance(sj.get('sources'), dict):
    put('provenance', 1, 'data/sources.json missing or unreadable (the sources-and-licences list)')
else:
    deg = [str(x) for x in sj.get('degraded') or []] if isinstance(sj.get('degraded'), list) else ['(degraded is not a list)']
    if deg:
        put('provenance', 1, 'data/sources.json: older data reused for %s (latest update failed upstream; pages say so)' % ', '.join(deg)[:120])
    else:
        put('provenance', 0, 'data/sources.json: %d sources, none reusing older data' % len(sj['sources']))
# arrivals: one state, MISSING / INVALID / STALE / OK (#49). INVALID = arrivals_problem (the one definition of a
# usable file); STALE = the board's own rule (web/js/arrivals.js arrivalsStale: data time tdx_updated, else
# generated_at, older than 2 x refresh_minutes + 5 min, night cadence before refresh_minutes.night_until o'clock Taipei).
OFFICIAL = "check the airport's own flight information (Taoyuan: https://www.taoyuan-airport.com/) until this clears"
def arr(state, code, detail):
    put('arrivals', code, detail if state == 'OK' else '%s: %s' % (state, detail))
    H['arrivals']['state'] = state
apath = os.path.join(live, 'data/arrivals.json')
if arr_warn.strip() == '0':
    put('arrivals', 0, 'not checked (ARR_WARN_MIN=0)')
    H['arrivals']['state'] = 'OFF'
elif not os.path.isfile(apath):
    arr('MISSING', 1, 'data/arrivals.json is not in the release (%s)' % OFFICIAL)
else:
    a = load(apath) if os.path.getsize(apath) <= num(max_kb, 2048) * 1024 else None   # an oversized file is not read
    a = a if isinstance(a, dict) else {}
    t = epoch(a.get('tdx_updated')) or epoch(a.get('generated_at'))
    rm = a.get('refresh_minutes') if isinstance(a.get('refresh_minutes'), dict) else {}
    nu = rm.get('night_until')
    nu = nu if type(nu) is int and 0 <= nu <= 23 else 5
    hour = datetime.datetime.fromtimestamp(now, TPE).hour
    night = hour < nu
    every = rm.get('night' if night else 'day')
    every = every if type(every) is int and 1 <= every <= num(rmax, 180) else (30 if night else 10)
    auto = arr_warn.strip() in ('', 'auto')
    limit = every * 2 + 5 if auto else num(arr_warn, 0)
    age = max(0, (now - t) // 60) if t is not None else None
    stale = age is None or age > limit
    when = ('arrivals %d min old' % age if age is not None else 'arrivals of unknown time') + \
        ' (limit %d min%s)' % (limit, ', %s cadence %d min' % ('night' if night else 'day', every) if auto else '')
    if arr_bad:
        arr('INVALID', 1, 'arrivals.json %s; %s%s (%s)' % (arr_bad, when, ', also stale' if stale and age is not None else '', OFFICIAL))
    elif stale:
        arr('STALE', 1, '%s (arrivals board stale: %s)' % (when, OFFICIAL))
    else:
        arr('OK', 0, when)
        if auto:   # STALE at t + limit, or sooner when the cadence turns from night to day (00:00 and night_until)
            until(t + limit * 60 + 60)
            day0 = datetime.datetime.fromtimestamp(now, TPE).replace(hour=0, minute=0, second=0, microsecond=0)
            for h in (nu, 24, 24 + nu):
                until(int((day0 + datetime.timedelta(hours=h)).timestamp()))
        else:
            until(t + limit * 60 + 60)
    if rejected:
        rt, _, why = rejected.partition('\t')
        # the copy served is still judged on its own (state); the refusal alone is worth a WARNING: upstream is bad
        H['arrivals']['detail'] += '; latest download rejected %s: %s (last good copy kept)' % (mdhm(datetime.datetime.fromtimestamp(num(rt, now), TPE).isoformat()), why.strip())
        H['arrivals']['status'] = 'WARNING' if H['arrivals']['status'] == 'OK' else H['arrivals']['status']
# version: what the mirror serves against what the public site publishes
st = load(status_path) or {}
v = load(os.path.join(live, 'version.json')) or {}
served, public = str(v.get('commit') or st.get('commit') or ''), str(st.get('published_commit') or '')
checked = epoch(st.get('published_checked_at'))   # the last successful read of the public version (absent before #49 r5)
unread = (now - checked) // 60 if checked is not None and follow == 'published' else None
if not public:
    put('version', 0, 'serving %s (public version not recorded yet)' % (served[:7] or 'unknown'))
elif unread is not None and unread >= num(ver_min, 30):
    put('version', 1, 'serving %s; the public version could not be read for %d min (last seen %s): cannot confirm the mirror is current'
        % (served[:7] or 'unknown', unread, public[:7]))
elif served == public:
    put('version', 0, 'serving %s, same as the public site' % served[:7])
    until(checked + num(ver_min, 30) * 60 if unread is not None else None)
else:
    since = epoch(st.get('published_seen_at'))
    mins = (now - since) // 60 if since else None
    late = mins is None or mins >= num(ver_min, 30)
    put('version', 1 if late else 0, 'serving %s, public site at %s%s' % (served[:7] or 'unknown', public[:7],
        ' for %d min' % mins if mins is not None else '') + (' (mirror differs from the public site: run a sync, see the journal)' if late else ' (catching up)'))
    until(since + num(ver_min, 30) * 60 if since and not late else None)
code = max({'OK': 0, 'WARNING': 1, 'CRITICAL': 2}[x['status']] for x in H.values())
# valid_until: this evaluation holds until then at the latest (the next sync rewrites it every 5 minutes). A monitor
# that reads status.json over HTTPS instead of running --check treats it as WARNING once that time has passed: the
# sync stopped writing it, or an arrivals copy it called fresh has aged since (#49 r5).
iso = lambda e: datetime.datetime.fromtimestamp(e, TPE).isoformat()
print(json.dumps({'status': ('OK', 'WARNING', 'CRITICAL')[code], 'checked_at': iso(now),
                  'valid_until': iso(min(NEXT) if NEXT else now + num(warn_min, 30) * 60), 'sources': H}, ensure_ascii=False))
PY
}

do_check() {
  trap - ERR
  local h
  if ! command -v python3 >/dev/null 2>&1; then
    echo "UNKNOWN - SafeTravel mirror: python3 is missing on this host, nothing can be checked (install python3)"; exit 3
  fi
  if [ ! -f "$STATE/last_success" ]; then
    echo "CRITICAL - SafeTravel mirror has never synced successfully"; exit 2
  fi
  h=$(health_json) || { echo "UNKNOWN - SafeTravel mirror: health check failed"; exit 3; }
  # first line: the overall state and every source that is not OK (or all, when everything is); then one line per source
  python3 - "$h" "$(basename "$(readlink -f "$LIVE" 2>/dev/null)")" <<'PY'
import json, sys
h, rel = json.loads(sys.argv[1]), sys.argv[2]
src = h['sources']
bad = [k for k, v in src.items() if v['status'] != 'OK']
show = bad or list(src)
print('%s - SafeTravel mirror: %s; release %s' % (h['status'], '; '.join('%s %s: %s' % (k, src[k]['status'], src[k]['detail']) for k in show), rel))
for k, v in src.items():
    print('  %-8s %-8s %s' % (k, v['status'], v['detail']))
sys.exit({'OK': 0, 'WARNING': 1, 'CRITICAL': 2}[h['status']])
PY
}

# ------------------------------------------------------------------ --arrivals-history: what is a normal flight count here?
# ARR_MIN_FLIGHTS (fewer flights that are not cancelled -> INVALID) defaults to 1: it catches an empty or all-cancelled
# file, nothing more. A higher floor depends on the airport and the season, so it is not guessed: this prints, from the
# mirror's own record of good snapshots (state/arrivals.history), the counts seen per Taipei hour, the lowest of them,
# and how many recorded snapshots a candidate value would have refused. Read-only.
do_arrivals_history() {
  trap - ERR
  python3 - "$STATE/arrivals.history" "$ARR_MIN_FLIGHTS" "${1:-}" "$ARR_AIRPORT" <<'PY'
import datetime, statistics, sys
path, cur, cand, home = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] or 'all airports'
TPE = datetime.timezone(datetime.timedelta(hours=8))
rows = []
try:
    with open(path, encoding='utf-8') as f:
        for ln in f:
            p = ln.split('\t')
            if len(p) >= 2 and p[0].strip().isdigit() and p[1].strip().isdigit():
                # ARR_MIN_FLIGHTS counts the flights of ARR_AIRPORT (third column); lines without it: all airports
                rows.append((int(p[0]), int(p[2]) if len(p) > 2 and p[2].strip().isdigit() else int(p[1]), int(p[1])))
except OSError:
    pass
if not rows:
    print('no record yet in %s: every good arrivals.json the sync takes adds a line; look again after a week or more' % path)
    sys.exit(0)
days = (rows[-1][0] - rows[0][0]) / 86400
first = datetime.datetime.fromtimestamp(rows[0][0], TPE).strftime('%Y-%m-%d %H:%M')
last = datetime.datetime.fromtimestamp(rows[-1][0], TPE).strftime('%Y-%m-%d %H:%M')
print('arrivals.json snapshots recorded: %d, %s - %s (%.1f days)' % (len(rows), first, last, days))
print('flights not cancelled at %s in the file (window: 2 h back, 4 h ahead), per Taipei hour of the data time:' % home)
print('hour  snapshots  lowest  median  highest')
by = {}
for t, n, _ in rows:
    by.setdefault(datetime.datetime.fromtimestamp(t, TPE).hour, []).append(n)
for h in range(24):
    v = by.get(h)
    if v:
        print('%02d:00 %9d %7d %7d %8d' % (h, len(v), min(v), statistics.median(v), max(v)))
    else:
        print('%02d:00 %9s' % (h, '-'))
low = min(n for _, n, _ in rows)
print('lowest count recorded: %d. ARR_MIN_FLIGHTS now: %s (fewer -> INVALID, the sync keeps the last good copy).' % (low, cur))
if cand.strip().isdigit():
    c = int(cand)
    hit = sum(1 for _, n, _ in rows if n < c)
    print('ARR_MIN_FLIGHTS=%d would have refused %d of these %d good snapshots.' % (c, hit, len(rows)))
if days < 7:
    print('less than 7 days recorded: not enough to choose a value yet.')
print('To choose: pick a value below the lowest count of the quietest hour that you would still call normal, set it in')
print('/etc/safetravel/mirror.env, and check it with: safetravel-sync.sh --arrivals-history <value>')
PY
}

# ------------------------------------------------------------------ --selftest: is this host fit to run the mirror?
do_selftest() {
  trap - ERR
  set +e
  local bad=0 t v n
  ok()  { echo "PASS  $*"; }
  no()  { echo "FAIL  $*"; bad=1; }
  echo "SafeTravel mirror self-test in $SELFTEST_DIR (the live site is not touched)"
  for t in bash git curl rsync python3 flock find sha256sum awk; do
    if command -v "$t" >/dev/null 2>&1; then
      v=$("$t" --version 2>&1 | head -n 1)
      ok "tool $t — ${v:0:70}"
    else no "tool $t is missing"; fi
  done
  python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 7) else 1)' && ok "python3 is 3.7 or newer" || no "python3 older than 3.7"
  mkdir -p "$RELEASES/a" "$RELEASES/b" "$WWW" "$STATE" "$TMP"
  echo one > "$RELEASES/a/f.txt"; echo two > "$RELEASES/b/f.txt"
  # the switch: a link to a directory replaced by another link, in place
  switch_to a && [ "$(cat "$LIVE/f.txt" 2>/dev/null)" = one ] && switch_to b && [ "$(cat "$LIVE/f.txt" 2>/dev/null)" = two ] \
    && [ -L "$LIVE" ] && [ "$(basename "$(readlink -f "$LIVE")")" = b ] && [ ! -e "$WWW/.safetravel.new" ] \
    && ok "atomic switch of the served directory" || no "atomic switch of the served directory"
  # unchanged files of a new release are hard links to the previous one; links in the source are not copied
  mkdir -p "$TMP/src"; echo same > "$TMP/src/keep.txt"; ln -s /etc/hostname "$TMP/src/link"
  # rsync mentions the link it leaves out ("skipping non-regular file"): expected here, so not shown
  rsync -a --no-links "$TMP/src/" "$RELEASES/r1/" >/dev/null 2>&1 && rsync -a --no-links --link-dest="$RELEASES/r1" "$TMP/src/" "$RELEASES/r2/" >/dev/null 2>&1
  n=$(python3 -c 'import os, sys; print(os.stat(sys.argv[1]).st_nlink)' "$RELEASES/r2/keep.txt" 2>/dev/null)
  [ "$n" = 2 ] && [ ! -e "$RELEASES/r2/link" ] && ok "rsync: hard links to the previous release, symbolic links left out" || no "rsync --link-dest / --no-links (nlink=$n)"
  only_plain_files "$TMP/src" 2>/dev/null && no "a symbolic link was not noticed" || ok "a symbolic link in the checkout is refused"
  # pruning keeps the newest $KEEP_RELEASES and never the live one
  rm -rf "$RELEASES"; mkdir -p "$RELEASES"
  for n in 01 02 03 04 05; do mkdir -p "$RELEASES/2026010${n:1}T000000Z-x"; done
  switch_to 20260101T000000Z-x
  KEEP_RELEASES=2 prune_releases
  n=$(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d -printf '%f ' | tr -s ' ')
  [ "$(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d | wc -l)" = 3 ] && [ -d "$RELEASES/20260101T000000Z-x" ] && [ -d "$RELEASES/20260105T000000Z-x" ] \
    && ok "pruning keeps the newest releases and the live one" || no "pruning left: $n"
  # status file and the monitoring probe (dates are parsed in python3)
  mkdir -p "$LIVE/data"
  v=$(date -u +%Y-%m-%dT%H:%M:%S+00:00)
  printf '{"generated_at": "%s", "sources": {"alerts": {"fetched_at": "%s", "ok": true}, "epidemics": {"fetched_at": "%s", "ok": true}, "flights": {"date": "%s", "fetched_at": "%s", "ok": true}}}\n' \
    "$v" "$v" "$v" "${v:0:10}" "$v" > "$LIVE/data/meta.json"
  printf '{"sources": {"cdc": {}}, "degraded": [], "files": []}\n' > "$LIVE/data/sources.json"
  python3 - "$LIVE/data/arrivals.json" <<'PY'
import datetime, json, sys
now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
iso = lambda dt: dt.isoformat()
json.dump({'generated_at': iso(now), 'source': 'tdx', 'endpoint': 'selftest', 'tdx_updated': iso(now),
           'refresh_minutes': {'day': 10, 'night': 30, 'night_until': 5},
           'window': {'from': iso(now - datetime.timedelta(hours=2)), 'to': iso(now + datetime.timedelta(hours=4))},
           'quota': {'month': now.strftime('%Y-%m'), 'calls_month': 0, 'cap_month': 4200, 'day': now.strftime('%Y-%m-%d'), 'calls_day': 0},
           'airports': {'TPE': {'name_zh': '桃園', 'name_en': 'Taoyuan', 'lat': 25.08, 'lon': 121.23, 'flights': 1, 'checkpoints': []}},
           'flights': [{'id': 'TPE|NRT|CI101', 'airport': 'TPE', 'flight': 'CI 101', 'airline': 'CI', 'codeshares': [], 'from': 'NRT',
                        'from_zh': '成田', 'from_en': 'Narita', 'country': 'JP', 'lat': 35.76, 'lon': 140.39, 'terminal': '1',
                        'gate': '', 'checkpoint': None, 'apron': '', 'scheduled': now.strftime('%Y-%m-%dT%H:%M+00:00'),
                        'estimated': None, 'actual': None, 'status': 'on_time', 'status_zh': '準時', 'status_en': 'On time',
                        'aircraft': ''}]},
          open(sys.argv[1], 'w', encoding='utf-8'), ensure_ascii=False)
PY
  write_status ok selftest; touch "$STATE/last_success"
  json_ok "$STATE/status.json" last_success && ok "status.json written and readable" || no "status.json"
  v=$( ( do_check ) 2>&1 | head -n 1 ); case "$v" in OK\ -*|WARNING\ -*) ok "--check answers: ${v:0:80}" ;; *) no "--check answered: $v" ;; esac
  # the two places this host must reach (TCP 443): a firewall or proxy problem shows here
  if git ls-remote --heads "$REPO_URL" "$BRANCH" 2>"$TMP/git.err" | grep -q "refs/heads/$BRANCH"; then ok "network: $REPO_URL (git)"
  else no "network: cannot read $REPO_URL — $(head -n 1 "$TMP/git.err")"; fi
  if curl -fsS --max-time "$HTTP_TIMEOUT" -o "$TMP/a.json" "$SITE_URL/data/arrivals.json" 2>"$TMP/curl.err" && json_ok "$TMP/a.json" flights; then ok "network: $SITE_URL (arrivals.json)"
  else no "network: cannot download $SITE_URL/data/arrivals.json — $(head -n 1 "$TMP/curl.err")"; fi
  if [ "$FOLLOW" = published ]; then
    # the commit the public site serves, and that git hands out exactly that commit
    v=$(published_commit)
    if [ -z "$v" ]; then no "published version: $SITE_URL/version.json has no commit id"
    elif git init --quiet "$TMP/probe" && git -C "$TMP/probe" fetch --quiet --depth 1 --filter=blob:none "$REPO_URL" "$v" 2>"$TMP/git.err"; then ok "published version ${v:0:7}: git serves that commit"
    else no "published version ${v:0:7}: git cannot fetch that commit — $(head -n 1 "$TMP/git.err")"; fi
  fi
  rm -rf "$SELFTEST_DIR"
  if [ "$bad" = 0 ]; then echo "self-test passed"; else echo "self-test FAILED (see the FAIL lines)"; fi
  exit "$bad"
}

case "${1:-}" in
  "")          do_sync ;;
  --check)     do_check ;;
  --rollback)  do_rollback ;;
  --selftest)  do_selftest ;;
  --arrivals-history) do_arrivals_history "${2:-}" ;;
  -h|--help)   sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//' ;;
  *)           echo "usage: $0 [--check | --rollback | --selftest | --arrivals-history [N] | --help]" >&2; exit 64 ;;
esac
