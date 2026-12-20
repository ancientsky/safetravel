#!/usr/bin/env python3
"""SafeTravel TW capacity and failure drill (#60, docs/DRILL.md). Standard library only; Python 3.8+.

Runs ONLY against a local server or the approved intranet mirror test host — never the public site: any github.io host
is refused, and a host other than localhost must be named in --allow-host (or DRILL_ALLOWED_HOSTS).

  python3 tests/drill/drill.py                     local: a throw-away copy of web/ behind the mirror's own nginx
                                                   configuration (scripts/mirror/nginx-safetravel.conf), on 127.0.0.1
  python3 tests/drill/drill.py --target https://safetravel-test.example.internal/safetravel/ \\
          --allow-host safetravel-test.example.internal      the approved mirror test host (read-only scenarios)
  options: --kiosks 50 --peak 300 --out DIR (report.json + report.md) --quick

Scenarios and failure thresholds (the drill exits 1 when one is crossed):
  S1 shared cache     every snapshot (pages, scripts, data) answers with a validator (ETag or Last-Modified) and a
                      Cache-Control a shared cache may keep (no "private"/"no-store"); a conditional request gets 304
  S2 kiosk load       --kiosks screens load m.html with its data at once: 0 errors, p95 below --p95-ms (default 1500)
  S3 public peak      --peak visitors load the basic page (static.html + static-brief.html): 0 errors, p95 below --p95-ms
  S4 no stampede      the real web/js/poll.js spreads --kiosks screens started in the same second: the busiest second
                      sees at most 25 % of them (without jitter: 100 %)
  S5 error backoff    during a 2-hour outage a screen polling every 5 min asks at most 8 times (fixed interval: 24); the
                      arrivals board (1 min) at most 12 times in an hour (fixed: 60)
  S6 safe recovery    after an outage every screen is back on fresh data within 40 min (backoff cap 30 min + jitter),
                      and switching the served release under load (what the mirror's sync and --rollback do) gives no
                      failed request (local only)
  S7 degraded source  a reused CDC snapshot (latest update failed) makes the mirror's --check say WARNING naming cdc
                      (local only), and the basic pages stay small for weak networks (static-brief.html < 40 KB)
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime
import json
import os
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REFUSED = ("github.io", "githubusercontent.com", "github.com")
SNAPSHOTS = ["index.html", "m.html", "trip.html", "app.js", "js/m.js", "js/poll.js", "data/meta.json", "data/alerts.json",
             "data/static.html", "data/static-brief.html", "data/sources.json", "version.json"]
KIOSK_SET = ["m.html", "m.css", "js/m.js", "js/i18n.js", "js/util.js", "js/poll.js", "js/autoreload.js", "js/source-stamp.js",
             "i18n/zh-Hant.js", "data/alerts.json", "data/countries.json", "data/meta.json", "version.json"]
PUBLIC_SET = ["data/static.html", "data/static-brief.html", "m.css", "help.css"]


# ------------------------------------------------------------------ guard
def check_target(url: str, allowed: list[str]) -> str:
    u = urllib.parse.urlparse(url)
    host = (u.hostname or "").lower()
    if u.scheme not in ("http", "https") or not host:
        raise SystemExit(f"drill: not an http(s) URL: {url}")
    if any(host == r or host.endswith("." + r) for r in REFUSED):
        raise SystemExit(f"drill: refusing {host}: the drill never runs against the public site (#60, docs/DRILL.md)")
    if host not in ("localhost", "127.0.0.1", "::1") and host not in allowed:
        raise SystemExit(f"drill: {host} is not an approved test host; name it with --allow-host (or DRILL_ALLOWED_HOSTS)")
    return url if url.endswith("/") else url + "/"


# ------------------------------------------------------------------ local server: the mirror's nginx config
def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def nginx_conf(src: str, port: int, www: Path, state: Path, logs: Path) -> str:
    """The mirror's site config, made local: HTTP on 127.0.0.1:<port>, temporary root, no TLS, no port-80 redirect."""
    blocks = src.split("server {")
    head, servers = blocks[0], ["server {" + b for b in blocks[1:]]
    site = next(s for s in servers if "listen 443" in s)
    out = []
    for line in site.splitlines():
        t = line.strip()
        if t.startswith("listen ") or t.startswith("ssl_"):
            if t.startswith("listen 443"):
                out.append(f"    listen 127.0.0.1:{port};")
            continue
        line = line.replace("/srv/safetravel/www", str(www)).replace("/srv/safetravel/state", str(state))
        line = line.replace("/var/log/nginx/", f"{logs}/")
        out.append(line)
    return f"""worker_processes 2;
pid {logs}/nginx.pid;
error_log {logs}/error.log warn;
events {{ worker_connections 1024; }}
http {{
  include /etc/nginx/mime.types;
  default_type application/octet-stream;
  client_body_temp_path {logs}/tmp_body; proxy_temp_path {logs}/tmp_proxy; fastcgi_temp_path {logs}/tmp_fcgi;
  uwsgi_temp_path {logs}/tmp_uwsgi; scgi_temp_path {logs}/tmp_scgi;
{head}
{chr(10).join(out)}
}}
"""


class LocalSite:
    """web/ copied twice (two "releases") under a temporary mirror layout, served by nginx with the mirror's config."""

    def __init__(self):
        self.dir = Path(tempfile.mkdtemp(prefix="st-drill-"))
        os.chmod(self.dir, 0o755)
        self.www, self.state, self.logs = self.dir / "www", self.dir / "state", self.dir / "logs"
        for d in (self.www, self.state, self.logs, self.dir / "releases"):
            d.mkdir(parents=True)
        for name in ("a", "b"):
            shutil.copytree(ROOT / "web", self.dir / "releases" / name, ignore=shutil.ignore_patterns(".*"))
        (self.www / "safetravel").symlink_to("../releases/a")
        (self.state / "status.json").write_text("{}", encoding="utf-8")
        for p in [self.dir, *self.dir.rglob("*")]:
            if p.is_dir() and not p.is_symlink():
                os.chmod(p, 0o755)
        self.port = free_port()
        self.proc = None

    def start(self) -> str:
        nginx = shutil.which("nginx")
        if not nginx:
            raise SystemExit("drill: nginx is not installed (the local drill tests the mirror's nginx configuration); "
                             "install it or use --target with an approved test host")
        conf = self.logs / "nginx.conf"
        conf.write_text(nginx_conf((ROOT / "scripts/mirror/nginx-safetravel.conf").read_text(encoding="utf-8"),
                                   self.port, self.www, self.state, self.logs), encoding="utf-8")
        self.proc = subprocess.Popen([nginx, "-p", str(self.logs), "-c", str(conf), "-g", "daemon off;"],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        base = f"http://127.0.0.1:{self.port}/safetravel/"
        for _ in range(100):
            try:
                urllib.request.urlopen(base + "version.json", timeout=1).read()
                return base
            except Exception:
                if self.proc.poll() is not None:
                    raise SystemExit("drill: nginx did not start: " + (self.proc.stderr.read() or b"").decode()[-400:])
                time.sleep(0.05)
        raise SystemExit("drill: nginx did not answer")

    def switch(self, name: str) -> None:  # what safetravel-sync.sh switch_to does: rename(2) over the symlink
        tmp = self.www / ".safetravel.new"
        if tmp.is_symlink() or tmp.exists():
            tmp.unlink()
        tmp.symlink_to("../releases/" + name)
        os.replace(tmp, self.www / "safetravel")

    def stop(self) -> None:
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        shutil.rmtree(self.dir, ignore_errors=True)


# ------------------------------------------------------------------ HTTP
def get(url: str, headers: dict | None = None, timeout: float = 15.0):
    req = urllib.request.Request(url, headers={"User-Agent": "safetravel-drill", **(headers or {})})
    t = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            body = r.read()
            return r.status, dict(r.headers), body, (time.perf_counter() - t) * 1000
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers or {}), b"", (time.perf_counter() - t) * 1000
    except Exception as e:  # connection refused, timeout
        return 0, {"error": str(e)}, b"", (time.perf_counter() - t) * 1000


def pct(xs, p):
    xs = sorted(xs)
    return round(xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))], 1) if xs else None


# ------------------------------------------------------------------ scenarios
def s1_cache(base):
    rows, bad = [], []
    for f in SNAPSHOTS:
        st, h, _, _ = get(base + f)
        h = {k.lower(): v for k, v in h.items()}
        cc, etag, lm = h.get("cache-control", ""), h.get("etag"), h.get("last-modified")
        cond = {"If-None-Match": etag} if etag else {"If-Modified-Since": lm} if lm else {}
        st2 = get(base + f, cond)[0] if cond else None
        shared = st == 200 and "private" not in cc and "no-store" not in cc
        ok = shared and bool(etag or lm) and st2 == 304
        rows.append({"file": f, "status": st, "cache_control": cc, "etag": bool(etag), "last_modified": bool(lm), "conditional": st2, "ok": ok})
        if not ok:
            bad.append(f)
    return {"ok": not bad, "files": rows, "checked": len(rows), "revalidated_304": sum(r["conditional"] == 304 for r in rows), "failed": bad,
            "threshold": "every snapshot: 200, Cache-Control without private/no-store, a validator, and 304 on revalidation"}


def load(base, files, users, conc, p95_ms):
    urls = [base + f for _ in range(users) for f in files]
    t0 = time.perf_counter()
    with cf.ThreadPoolExecutor(max_workers=conc) as ex:
        res = list(ex.map(lambda u: get(u)[::3], urls))  # (status, ms)
    wall = time.perf_counter() - t0
    lat = [ms for _, ms in res]
    errors = sum(1 for st, _ in res if st != 200)
    p95 = pct(lat, 95)
    return {"ok": errors == 0 and p95 is not None and p95 < p95_ms, "requests": len(res), "errors": errors,
            "p50_ms": pct(lat, 50), "p95_ms": p95, "max_ms": round(max(lat), 1), "requests_per_s": round(len(res) / wall, 1),
            "users": users, "concurrency": conc, "threshold": f"0 errors, p95 < {p95_ms} ms"}


NODE_SIM = r"""
const [poll, kiosks] = [await import(process.argv[1]), Number(process.argv[2])];
const { early, backoff } = poll;
// S4: first poll of screens switched on in the same second (5 min interval), busiest one-second window
const first = Array.from({ length: kiosks }, () => early(300_000));
const per = new Map(); for (const t of first) { const s = Math.floor(t / 1000); per.set(s, (per.get(s) || 0) + 1); }
const busiest = Math.max(...per.values());
// S5/S6: one screen through an outage of D minutes (requests during it, minutes until it next asks after it ends)
function outage(interval, mins) {
  let t = early(interval), n = 0, fails = 0; const end = mins * 60_000;
  while (t < end) { n++; fails++; t += backoff(fails, interval); }
  return { requests: n, recoverMin: (t - end) / 60_000 };
}
const sims = {};
for (const [name, iv, mins] of [['screen_2h', 300_000, 120], ['board_1h', 60_000, 60], ['screen_5m', 300_000, 5], ['screen_30m', 300_000, 30], ['screen_2h_rec', 300_000, 120], ['screen_8h', 300_000, 480]]) {
  const runs = Array.from({ length: kiosks }, () => outage(iv, mins));
  sims[name] = { maxRequests: Math.max(...runs.map((r) => r.requests)), maxRecoverMin: Math.max(...runs.map((r) => r.recoverMin)),
                 p50RecoverMin: runs.map((r) => r.recoverMin).sort((a, b) => a - b)[Math.floor(kiosks / 2)] };
}
console.log(JSON.stringify({ busiest, kiosks, sims }));
"""


def node_sims(kiosks):
    node = shutil.which("node")
    if not node:
        return None
    out = subprocess.run([node, "--input-type=module", "-e", NODE_SIM, (ROOT / "web/js/poll.js").as_uri(), str(kiosks)],
                         capture_output=True, text=True, timeout=60)
    if out.returncode:
        raise SystemExit("drill: node simulation failed: " + out.stderr[-400:])
    return json.loads(out.stdout)


def s4_stampede(sim):
    if sim is None:
        return {"ok": False, "skipped": "node not installed"}
    limit = max(1, int(sim["kiosks"] * 0.25))
    return {"ok": sim["busiest"] <= limit, "screens": sim["kiosks"], "busiest_second": sim["busiest"], "without_jitter": sim["kiosks"],
            "threshold": f"busiest second <= {limit} requests (25 % of the screens)"}


def s5_backoff(sim):
    if sim is None:
        return {"ok": False, "skipped": "node not installed"}
    s, bd = sim["sims"]["screen_2h"]["maxRequests"], sim["sims"]["board_1h"]["maxRequests"]
    return {"ok": s <= 8 and bd <= 12, "screen_requests_in_2h_outage": s, "screen_fixed_interval": 24,
            "board_requests_in_1h_outage": bd, "board_fixed_interval": 60,
            "threshold": "screen (5 min) <= 8 requests in a 2 h outage; board (1 min) <= 12 in a 1 h outage"}


def s6_recovery(sim, base, site, users, conc):
    out = {}
    if sim is not None:
        rec = {k: {"p50_min": round(v["p50RecoverMin"], 1), "max_min": round(v["maxRecoverMin"], 1)}
               for k, v in sim["sims"].items() if k in ("screen_5m", "screen_30m", "screen_2h_rec", "screen_8h")}
        worst = max(v["max_min"] for v in rec.values())
        out.update(recovery_after_outage=rec, worst_recovery_min=worst, recovery_ok=worst <= 40)
    if site is not None:  # switch releases under load, like safetravel-sync.sh / --rollback
        urls = [base + f for _ in range(users) for f in KIOSK_SET]
        stop = {"v": False}
        switches = {"n": 0}

        def flipper():
            name = "b"
            while not stop["v"]:
                site.switch(name)
                switches["n"] += 1
                name = "a" if name == "b" else "b"
                time.sleep(0.002)
        with cf.ThreadPoolExecutor(max_workers=conc + 1) as ex:
            f = ex.submit(flipper)
            res = list(ex.map(lambda u: get(u)[0], urls))
            stop["v"] = True
            f.result()
        errs = sum(1 for s in res if s != 200)
        out.update(switch_requests=len(res), switch_errors=errs, switches=switches["n"], switch_ok=errs == 0)
    out["ok"] = out.get("recovery_ok", False) and out.get("switch_ok", True)
    out["threshold"] = "every screen back on fresh data within 40 min of the end of an outage; 0 failed requests while the release is switched"
    return out


def s7_degraded(base, site):
    out = {}
    st, _, body, _ = get(base + "data/static-brief.html")
    st2, _, body2, _ = get(base + "data/static.html")
    out.update(brief_bytes=len(body), static_bytes=len(body2), brief_ok=st == 200 and 0 < len(body) < 40_000)
    if site is not None:
        live = site.dir / "releases" / "a" / "data" / "meta.json"
        site.switch("a")
        meta = json.loads(live.read_text(encoding="utf-8"))
        for k in ("alerts", "epidemics"):
            meta["sources"][k].update(ok=False, error="download_failed", reason="drill: HTTP 503", degraded=True)
        meta["degraded"] = ["alerts", "epidemics"]
        live.write_text(json.dumps(meta), encoding="utf-8")
        (site.dir / "state" / "last_success").touch()
        env = dict(os.environ, SAFETRAVEL_CONF="/dev/null", BASE=str(site.dir), ARR_WARN_MIN="0")
        r = subprocess.run(["bash", str(ROOT / "scripts/mirror/safetravel-sync.sh"), "--check"], capture_output=True, text=True, env=env)
        first = (r.stdout.splitlines() or [""])[0]
        out.update(check_exit=r.returncode, check_line=first[:240],
                   check_ok=r.returncode == 1 and "cdc WARNING" in first and "reusing the snapshot" in first)
        out.update(s7_arrivals(site))
    out["ok"] = out["brief_ok"] and out.get("check_ok", True) and out.get("arrivals_ok", True)
    out["threshold"] = ("static-brief.html under 40 KB; a reused CDC snapshot makes --check WARNING naming cdc; a flight "
                        "snapshot whose per-airport counts do not match its rows makes the arrivals line INVALID")
    return out


def s7_arrivals(site):
    """Local only: the mirror serving a flight snapshot whose total is right but whose per-airport counts do not match
    its rows (#49 r6) must read INVALID on the arrivals line; the same snapshot with correct counts reads OK."""
    live = site.dir / "releases" / "a" / "data" / "arrivals.json"
    fixture = ROOT / "data/raw/flights/probe3/tdx_fids_tpe.json"
    r = subprocess.run([sys.executable, "-m", "pipeline", "arrivals", "--offline", str(fixture), "--shift-to-now",
                        "--out", str(live)], cwd=ROOT, capture_output=True, text=True)
    if r.returncode or not live.exists():
        return {"arrivals_ok": False, "arrivals_line": "could not build a flight snapshot: " + (r.stderr or r.stdout)[-200:]}

    def line():
        env = dict(os.environ, SAFETRAVEL_CONF="/dev/null", BASE=str(site.dir))
        out = subprocess.run(["bash", str(ROOT / "scripts/mirror/safetravel-sync.sh"), "--check"], capture_output=True,
                             text=True, env=env).stdout
        return next((ln.strip() for ln in out.splitlines() if ln.startswith("  arrivals ")), "")
    good = line()
    doc = json.loads(live.read_text(encoding="utf-8"))
    tpe = doc["airports"]["TPE"]
    moved = min(5, tpe["flights"])
    tpe["flights"] -= moved  # the total stays right: another airport claims the rows TPE gave up
    doc["airports"]["KHH"] = {"name_zh": "高雄", "name_en": "Kaohsiung", "lat": 22.5771, "lon": 120.35, "flights": moved,
                              "checkpoints": []}
    live.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    bad = line()
    live.unlink()
    return {"arrivals_good_line": good[:160], "arrivals_line": bad[:200],
            "arrivals_ok": good.split()[1:2] == ["OK"] and "INVALID" in bad and "do not match the rows" in bad}


def deployed_version(base):
    st, _, body, _ = get(base + "version.json")
    try:
        v = json.loads(body) if st == 200 else {}
    except ValueError:
        v = {}
    commit = v.get("commit")
    if not commit or commit == "dev":
        try:
            commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip() + " (local checkout)"
        except OSError:
            commit = None
    st, _, body, _ = get(base + "data/meta.json")
    try:
        gen = json.loads(body).get("generated_at")
    except ValueError:
        gen = None
    return {"commit": commit, "code": v.get("code"), "data_generated_at": gen}


ONCALL = [
    "1. Is it the site or the data? `safetravel-sync.sh --check` (one line per source: sync, clock, data, cdc, flights, provenance, arrivals, version). An arrivals line that is not OK: staff use the airport's own flight information until it clears.",
    "2. A bad release: `sudo -u safetravel /opt/safetravel/safetravel-sync.sh --rollback` (atomic; S6 shows no failed request), then stop the timer to hold it.",
    "3. Overload: the basic page data/static.html (and the quick check m.html) work without the map, weather, AI or live flights — point people there.",
    "4. Upstream (CDC) failed: pages say 「沿用 … 的資料（最近一次更新失敗）」 by themselves; check the update-data workflow on GitHub; nothing to do on the mirror.",
    "5. After recovery: screens return to fresh data within the backoff cap (S6, at most 40 min) without anyone touching them; force sooner by reloading the screen.",
]


def report_md(rep):
    lines = [f"# SafeTravel drill {rep['started']}", "", f"Target: {rep['target']} ({rep['mode']})",
             f"Deployed version: {rep['version']['commit']} (code {rep['version']['code']}), data {rep['version']['data_generated_at']}", "",
             "| Scenario | Result | Measured | Threshold |", "|---|---|---|---|"]
    for k, v in rep["scenarios"].items():
        meas = ", ".join(f"{a}={b}" for a, b in v.items() if a not in ("ok", "threshold", "files") and not isinstance(b, (dict, list)))
        lines.append(f"| {k} | {'PASS' if v.get('ok') else 'FAIL'} | {meas} | {v.get('threshold', '')} |")
    lines += ["", "On-call recovery steps:", *[f"- {s}" for s in ONCALL], ""]
    return "\n".join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--target", help="approved test host URL (default: a local nginx with the mirror's config)")
    ap.add_argument("--allow-host", action="append", default=[h for h in os.environ.get("DRILL_ALLOWED_HOSTS", "").split(",") if h])
    ap.add_argument("--kiosks", type=int, default=50)
    ap.add_argument("--peak", type=int, default=300)
    ap.add_argument("--concurrency", type=int, default=32)
    ap.add_argument("--p95-ms", type=float, default=1500)
    ap.add_argument("--quick", action="store_true", help="fewer requests (CI / a smoke run)")
    ap.add_argument("--out", help="directory for report.json and report.md")
    a = ap.parse_args(argv)
    if a.quick:
        a.kiosks, a.peak = min(a.kiosks, 20), min(a.peak, 60)
    site = None
    if a.target:
        base, mode = check_target(a.target, [h.lower() for h in a.allow_host]), "approved test host (read-only scenarios)"
    else:
        site = LocalSite()
        base, mode = site.start(), "local nginx with scripts/mirror/nginx-safetravel.conf"
    try:
        rep = {"started": datetime.datetime.now().astimezone().isoformat(timespec="seconds"), "target": base, "mode": mode,
               "version": deployed_version(base), "scenarios": {}}
        sim = node_sims(a.kiosks)
        sc = rep["scenarios"]
        sc["S1 shared cache"] = s1_cache(base)
        sc["S2 kiosk load"] = load(base, KIOSK_SET, a.kiosks, a.concurrency, a.p95_ms)
        sc["S3 public peak"] = load(base, PUBLIC_SET, a.peak, a.concurrency, a.p95_ms)
        sc["S4 no stampede"] = s4_stampede(sim)
        sc["S5 error backoff"] = s5_backoff(sim)
        sc["S6 safe recovery"] = s6_recovery(sim, base, site, a.kiosks, a.concurrency)
        sc["S7 degraded source"] = s7_degraded(base, site)
        rep["ok"] = all(v.get("ok") for v in sc.values())
        rep["oncall"] = ONCALL
    finally:
        if site:
            site.stop()
    md = report_md(rep)
    print(md)
    if a.out:
        o = Path(a.out)
        o.mkdir(parents=True, exist_ok=True)
        (o / "report.json").write_text(json.dumps(rep, ensure_ascii=False, indent=2), encoding="utf-8")
        (o / "report.md").write_text(md, encoding="utf-8")
    print("drill:", "PASS" if rep["ok"] else "FAIL (a threshold was crossed)")
    return 0 if rep["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
