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
ARR_MIN_FLIGHTS=${ARR_MIN_FLIGHTS:-1}     # --check: fewer flights than this in arrivals.json (its window is 6 h) -> WARNING
VERSION_WARN_MIN=${VERSION_WARN_MIN:-30}  # --check: serving another commit than the public site for this long -> WARNING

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
# result of this run it carries `health`: one entry per source (sync, data, cdc, flights, arrivals, version), the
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
now = time.strftime('%Y-%m-%dT%H:%M:%S%z')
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
st['release'] = os.path.basename(os.path.realpath(live)) if os.path.exists(live) else None
st['data_generated_at'] = generated_at('data/meta.json')
st['arrivals_generated_at'] = generated_at('data/arrivals.json')
st['provenance'] = 'data/sources.json'   # served at /safetravel/data/sources.json: sources, versions, licences (#57)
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
# arrivals_problem <file> [min flights]: prints what is wrong with an arrivals.json, or nothing when it looks usable.
# A structural sanity check only (pipeline/validate.py check_arrivals is the full contract, docs/ARRIVALS.md): the
# file can carry a fresh generated_at and still be useless to the quarantine board — airports missing or empty,
# flights not a list, rows without flight number, airport or time, counts that disagree with the rows, or no flights
# at all (the window is generated_at -2 h ... +4 h; Taoyuan alone always has arrivals in six hours).
arrivals_problem() {
  python3 - "$1" "${2:-1}" <<'PY' 2>/dev/null || echo "cannot be read as JSON"
import json, re, sys
with open(sys.argv[1], encoding='utf-8') as f:
    d = json.load(f)
try:
    want = int(sys.argv[2])
except ValueError:
    want = 1
def problem():
    if not isinstance(d, dict):
        return 'is not a JSON object'
    if not d.get('generated_at'):
        return 'has no generated_at'
    w = d.get('window')
    if not (isinstance(w, dict) and isinstance(w.get('from'), str) and isinstance(w.get('to'), str)):
        return 'has no window'
    ap = d.get('airports')
    if not isinstance(ap, dict) or not ap:
        return 'has no airports'
    for k, a in ap.items():
        if not (isinstance(a, dict) and type(a.get('flights')) is int and a['flights'] >= 0):
            return 'airport %s has no valid flight count' % str(k)[:8]
    fl = d.get('flights')
    if not isinstance(fl, list):
        return 'flights is not a list'
    bad = []
    t = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}')
    for i, r in enumerate(fl):
        if not (isinstance(r, dict) and isinstance(r.get('flight'), str) and r['flight'].strip()
                and r.get('airport') in ap and isinstance(r.get('scheduled'), str) and t.match(r['scheduled'])):
            bad.append(i)
    if bad:
        return '%d of %d flight rows lack a flight number, a listed airport or a scheduled time (first: #%d)' % (len(bad), len(fl), bad[0])
    total = sum(a['flights'] for a in ap.values())
    if total != len(fl):
        return 'airport flight counts (%d) do not match the %d flight rows' % (total, len(fl))
    if len(fl) < want:
        return 'lists %d flights in its window (expected at least %d)' % (len(fl), want)
    return ''
print(problem())
PY
}

fetch_arrivals() {
  local out=$TMP/arrivals.json bad=""
  if curl -fsS --max-time "$HTTP_TIMEOUT" --retry 2 --retry-delay 5 -H 'Cache-Control: no-cache' \
       -o "$out" "$SITE_URL/data/arrivals.json?t=$(date +%s)" && json_ok "$out" flights; then
    # structurally broken (not merely quiet): keep the previous copy, which --check then reports as it ages
    bad=$(arrivals_problem "$out" 0)
    if [ -z "$bad" ] || [ ! -f "$STATE/arrivals.json" ]; then
      [ -z "$bad" ] || warn "downloaded arrivals.json $bad; publishing it anyway (there is no previous copy)"
      mv -f "$out" "$STATE/arrivals.json"
      return
    fi
    warn "downloaded arrivals.json $bad; keeping the previous copy"
    rm -f "$out"
    return
  fi
  rm -f "$out"
  if [ -f "$STATE/arrivals.json" ]; then warn "arrivals.json not refreshed; keeping the previous copy"
  else warn "arrivals.json unavailable; the arrivals board stays empty until it can be downloaded"; fi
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
           data/world.json data/sources.json data/static.html slides/slides.json; do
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
  python3 -c 'import datetime, json, sys
v = json.load(open(sys.argv[1], encoding="utf-8"))["generated_at"]
print(int(datetime.datetime.fromisoformat(str(v).replace("Z", "+00:00")).timestamp()))' "$1" 2>/dev/null || true
}

# health_json: one status per source, as JSON on stdout (#49). Used by --check and written into status.json.
#   sync      the last successful sync (WARN_AFTER_MIN / CRIT_AFTER_MIN)
#   data      data/meta.json generated_at: the last data update GitHub published (DATA_WARN_HOURS)
#   cdc       meta.json sources.alerts / epidemics: a reused CDC snapshot (latest update failed) is a WARNING (#56)
#   flights   meta.json sources.flights: the route map's TDX snapshot (static fallback or failed update: WARNING)
#   arrivals  data/arrivals.json: missing, unreadable, structurally unusable, or out of date by the board's own rule
#             (2 x refresh_minutes day/night + 5 min, web/js/arrivals.js arrivalsStale) unless ARR_WARN_MIN overrides
#   version   the commit served (version.json of the live release) against the one the public site published
#             (status.json published_commit, recorded by the sync): different for VERSION_WARN_MIN or longer -> WARNING
# SAFETRAVEL_CHECK_NOW (Unix seconds) replaces the clock (tests).
health_json() {
  local now arr_bad="" last=""
  now=${SAFETRAVEL_CHECK_NOW:-$(date +%s)}
  [ -f "$STATE/last_success" ] && last=$(python3 -c 'import os, sys; print(int(os.path.getmtime(sys.argv[1])))' "$STATE/last_success")
  if [ -f "$LIVE/data/arrivals.json" ]; then arr_bad=$(arrivals_problem "$LIVE/data/arrivals.json" "$ARR_MIN_FLIGHTS"); fi
  python3 - "$LIVE" "$STATE/status.json" "$now" "$last" "$arr_bad" "$WARN_AFTER_MIN" "$CRIT_AFTER_MIN" "$DATA_WARN_HOURS" \
    "$ARR_WARN_MIN" "$VERSION_WARN_MIN" <<'PY'
import datetime, json, os, sys
live, status_path, now, last, arr_bad, warn_min, crit_min, data_h, arr_warn, ver_min = sys.argv[1:11]
now = int(now)
TPE = datetime.timezone(datetime.timedelta(hours=8))
def load(p):
    try:
        with open(p, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None
def epoch(v):
    try:
        return int(datetime.datetime.fromisoformat(str(v).replace('Z', '+00:00')).timestamp())
    except (TypeError, ValueError):
        return None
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
    put('sync', code, ('last successful sync %d min ago' if code else 'synced %d min ago') % age)
meta = load(os.path.join(live, 'data/meta.json'))
g = epoch((meta or {}).get('generated_at')) if isinstance(meta, dict) else None
if g is None:
    put('data', 1, 'data/meta.json unreadable')
else:
    hours = (now - g) // 3600
    put('data', 1 if hours >= num(data_h, 26) else 0, 'data %d h old%s' % (hours, ' (upstream update stalled?)' if hours >= num(data_h, 26) else ''))
srcs = (meta or {}).get('sources') or {} if isinstance(meta, dict) else {}
# cdc: alerts + epidemics, the levels and notices every page shows
bad = [(k, s) for k, s in ((k, srcs.get(k)) for k in ('alerts', 'epidemics')) if isinstance(s, dict) and (s.get('ok') is False or s.get('degraded') is True)]
if not srcs:
    put('cdc', 1, 'no source state in data/meta.json')
elif bad:
    k, s = bad[0]
    put('cdc', 1, 'Taiwan CDC %s: reusing the snapshot downloaded %s (latest update failed: %s)'
        % ('/'.join(x for x, _ in bad), mdhm(s.get('fetched_at')) if s.get('fetched_at') else 'never', s.get('error') or s.get('reason') or 'unknown'))
else:
    put('cdc', 0, 'Taiwan CDC downloaded %s' % mdhm((srcs.get('alerts') or {}).get('fetched_at')))
f = srcs.get('flights') if isinstance(srcs.get('flights'), dict) else None
if f is None:
    put('flights', 1, 'no flights state in data/meta.json')
elif f.get('ok') is False or f.get('degraded') is True:
    put('flights', 1, 'route map flights from %s (latest update failed: %s)' % (f.get('date') or 'unknown day', f.get('error') or f.get('reason') or 'unknown'))
else:
    put('flights', 0, 'route map flights %s' % (f.get('date') or ''))
# arrivals: the board's own freshness rule
if arr_warn.strip() == '0':
    put('arrivals', 0, 'not checked (ARR_WARN_MIN=0)')
else:
    a = load(os.path.join(live, 'data/arrivals.json'))
    if not isinstance(a, dict):
        put('arrivals', 1, 'data/arrivals.json missing or unreadable (check the airport\'s own flight information)')
    else:
        t = epoch(a.get('tdx_updated')) or epoch(a.get('generated_at'))
        if t is None:
            put('arrivals', 1, 'arrivals.json has no readable data time (check the airport\'s own flight information)')
        else:
            age = max(0, (now - t) // 60)
            hour = datetime.datetime.fromtimestamp(now, TPE).hour
            rm = a.get('refresh_minutes') if isinstance(a.get('refresh_minutes'), dict) else {}
            every = num(rm.get('night' if hour < 5 else 'day'), 10) or 10
            limit = num(arr_warn, 0) if arr_warn.strip() not in ('', 'auto') else every * 2 + 5
            parts, code = ['arrivals %d min old (limit %d min%s)' % (age, limit, '' if arr_warn.strip() not in ('', 'auto') else ', %s cadence %d min' % ('night' if hour < 5 else 'day', every))], 0
            if age > limit:
                code = 1
                parts.append('(arrivals board stale: check the airport\'s own flight information)')
            if arr_bad:
                code = 1
                parts.append('(arrivals.json %s: check the airport\'s own flight information)' % arr_bad)
            put('arrivals', code, ' '.join(parts))
# version: what the mirror serves against what the public site publishes
st = load(status_path) or {}
v = load(os.path.join(live, 'version.json')) or {}
served, public = str(v.get('commit') or st.get('commit') or ''), str(st.get('published_commit') or '')
if not public:
    put('version', 0, 'serving %s (public version not recorded yet)' % (served[:7] or 'unknown'))
elif served == public:
    put('version', 0, 'serving %s, same as the public site' % served[:7])
else:
    since = epoch(st.get('published_seen_at'))
    mins = (now - since) // 60 if since else None
    late = mins is None or mins >= num(ver_min, 30)
    put('version', 1 if late else 0, 'serving %s, public site at %s%s' % (served[:7] or 'unknown', public[:7],
        ' for %d min' % mins if mins is not None else '') + (' (mirror behind: run a sync, see the journal)' if late else ' (catching up)'))
code = max({'OK': 0, 'WARNING': 1, 'CRITICAL': 2}[x['status']] for x in H.values())
print(json.dumps({'status': ('OK', 'WARNING', 'CRITICAL')[code], 'checked_at': datetime.datetime.fromtimestamp(now, TPE).isoformat(), 'sources': H}, ensure_ascii=False))
PY
}

do_check() {
  trap - ERR
  local h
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
  printf '{"generated_at": "%s", "sources": {"alerts": {"fetched_at": "%s", "ok": true}, "epidemics": {"fetched_at": "%s", "ok": true}, "flights": {"date": "%s", "ok": true}}}\n' \
    "$v" "$v" "$v" "${v:0:10}" > "$LIVE/data/meta.json"
  python3 - "$LIVE/data/arrivals.json" <<'PY'
import datetime, json, sys
now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
iso = lambda dt: dt.isoformat()
json.dump({'generated_at': iso(now), 'window': {'from': iso(now - datetime.timedelta(hours=2)), 'to': iso(now + datetime.timedelta(hours=4))},
           'airports': {'TPE': {'flights': 1}},
           'flights': [{'airport': 'TPE', 'flight': 'CI 101', 'scheduled': now.strftime('%Y-%m-%dT%H:%M+00:00')}]},
          open(sys.argv[1], 'w', encoding='utf-8'))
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
  -h|--help)   sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//' ;;
  *)           echo "usage: $0 [--check | --rollback | --selftest | --help]" >&2; exit 64 ;;
esac
