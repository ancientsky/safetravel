"""python -m pipeline <command>"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import common as C
from . import db


def apply_static_fallback(conn) -> bool:
    """Static OpenFlights route list, used only while the database holds no real flight data at all."""
    from . import static_routes as SR
    if conn.execute("SELECT 1 FROM flights_daily WHERE source != ? LIMIT 1", (SR.SOURCE,)).fetchone():
        return False
    routes = SR.build_routes()
    if not routes:
        C.log.warning("static route fallback unavailable (data/raw/routes.dat missing)")
        return False
    names = db.get_airport_names(conn)
    for r in routes:
        en, zh = names.get(r["iata"], ("", ""))
        r["city_en"], r["city_zh"] = en or r["city_en"], zh or r["city_zh"]
    day, now = C.today().isoformat(), C.iso_ts()
    db.replace_flights_day(conn, day, routes, SR.SOURCE, now)
    db.set_source_state(conn, "flights", url=SR.SOURCE, fetched_at=now, date=day, ok=0, reason=SR.REASON)
    C.log.warning("flights: using static fallback (%d routes)", len(routes))
    return True


def _store_flights(conn, res: dict) -> None:
    for hub, h in (res.get("hubs") or {}).items():  # the other Taiwan airports, each on its own
        if h.get("ok"):
            if h["routes"]:
                db.replace_hub_flights_day(conn, hub, h["day"], h["routes"], h["source"], res["fetched_at"])
            # the day TDX last answered for this airport, flights or not: a day without international flights must
            # not show the previous day's routes as if they were today's
            db.set_source_state(conn, f"flights_{hub}", url=h["source"], fetched_at=res["fetched_at"], date=h["day"],
                                rows=h.get("flights", 0), ok=1, reason=None)
    if res.get("ok"):
        db.put_airport_names(conn, res.get("airport_names") or {})
        stored = db.replace_flights_day(conn, res["day"], res["routes"], res["source"], res["fetched_at"])
        if stored:
            db.set_source_state(conn, "flights", url=res["source"], fetched_at=res["fetched_at"], date=res["day"],
                                attempted_at=res["fetched_at"], ok=0 if res.get("warn") else 1, reason=res.get("warn"))
            return
        res["reason"] = "new snapshot much smaller than the stored one for the same day"
    st = db.get_source_state(conn, "flights")
    # a failed attempt keeps the last successful download time; unknown stays unknown (#56)
    db.set_source_state(conn, "flights", ok=0, reason=res.get("reason") or "unknown",
                        attempted_at=res.get("fetched_at") or C.iso_ts(), fetched_at=st.get("fetched_at"),
                        url=st.get("url") or C.FLIGHT_PAGE_URL)
    apply_static_fallback(conn)


def record_fetch(conn, name: str, st: dict, attempted: str) -> None:
    """Source state after one download attempt (#56). Every attempt sets attempted_at. Only a success moves
    fetched_at (the last *successful* download) and, when the content differed from the previous file, changed_at; a
    failure keeps both, so the previous snapshot is published as it was and marked as reused (ok=0 + reason)."""
    hold = {}
    if "hold" in st:  # CDC CSVs (#56 rollback hold): set, restarted or cleared whenever content arrived
        h = st["hold"] or {}
        hold = {"hold_since": h.get("since"), "hold_sha256": h.get("sha256"), "hold_attempts": h.get("attempts")}
    if st.get("accepted_rollback_at"):
        hold["accepted_rollback_at"] = st["accepted_rollback_at"]
    if st.get("ok"):
        fields = {"url": st["url"], "fetched_at": st.get("fetched_at") or attempted, "attempted_at": attempted,
                  "ok": 1, "reason": None, **hold}
        if st.get("changed"):  # a source that does not say whether its content changed leaves changed_at unknown
            fields["changed_at"] = fields["fetched_at"]
        db.set_source_state(conn, name, **fields)
    else:
        db.set_source_state(conn, name, url=st.get("url"), attempted_at=attempted, ok=0, reason=st.get("reason") or "unknown",
                            **hold)


def do_fetch(conn, only: str | None = None) -> dict:
    from . import fetch
    out = {}
    attempted = C.iso_ts()
    if only in (None, "cdc"):
        try:
            holds = {}
            for n in ("alerts", "epidemics"):
                st = db.get_source_state(conn, n)
                if st.get("hold_sha256"):
                    holds[n] = {"since": st.get("hold_since"), "sha256": st["hold_sha256"], "attempts": st.get("hold_attempts")}
            out["cdc"] = fetch.fetch_cdc(holds=holds)
        except Exception as e:  # network/parser bug must never break the data update
            C.log.exception("CDC fetch crashed")
            reason = f"crash: {type(e).__name__}: {e}"
            out["cdc"] = {n: {"name": n, "url": u, "ok": False, "changed": False, "rows": None, "reason": reason, "fetched_at": None}
                          for n, u in (("alerts", C.ALERTS_URL), ("epidemics", C.EPID_URL))}
        for name, st in out["cdc"].items():
            record_fetch(conn, name, st, attempted)
    if only in (None, "boca"):
        from . import mofa
        st = mofa.fetch()
        out["boca"] = st
        record_fetch(conn, "boca", st, attempted)
    if only in (None, "cwa"):
        from . import weather
        st = weather.fetch()
        out["cwa"] = st
        if st["ok"] or st["reason"] != "CWA_API_KEY not set":
            record_fetch(conn, "cwa", st, attempted)
    if only in (None, "travelmed"):
        from . import travelmed
        try:
            st = travelmed.fetch()
        except Exception as e:  # never break the data update
            C.log.exception("travel medicine fetch crashed")
            st = {"url": travelmed.SOURCES["prescription"][0], "ok": False, "reason": f"crash: {type(e).__name__}: {e}"}
        try:  # which of the clinics' http:// websites also answer over https
            st["https"] = travelmed.probe_https()
        except Exception as e:  # pragma: no cover
            C.log.exception("clinic website check crashed: %s", e)
        try:  # full per-country text from www.cdc.gov.tw (a few pages per run)
            from . import travelmed_pages
            st["pages"] = travelmed_pages.crawl()
        except Exception as e:  # pragma: no cover
            C.log.exception("travel prescription pages crashed: %s", e)
        out["travelmed"] = st
        record_fetch(conn, "travelmed", st, attempted)
    if only in (None, "flights"):
        try:
            res = fetch.fetch_flights(cached_names=db.get_airport_names(conn))
        except Exception as e:  # network/parser bug must never break the data update
            C.log.exception("flight fetch crashed")
            res = {"ok": False, "reason": f"crash: {type(e).__name__}: {e}", "fetched_at": C.iso_ts()}
        _store_flights(conn, res)
        out["flights"] = {k: v for k, v in res.items() if k not in ("routes", "airport_names")} | {"routes": len(res.get("routes", []))}
    return out


def do_enrich(conn, args) -> dict:
    from . import gemini
    client = gemini.make_client(args.max_calls, args.time_budget_min)
    return gemini.enrich(conn, client)


def cmd_run(args) -> int:
    from . import export, load
    started = C.iso_ts()
    conn = db.connect()
    details: dict = {"offline": args.offline}
    if not args.offline:
        details["fetch"] = do_fetch(conn)
    details["load"] = load.load_all(conn)
    if args.offline and not db.latest_flights_day(conn):
        apply_static_fallback(conn)
    if args.offline or args.skip_gemini:
        C.log.info("AI enrichment skipped (%s)", "offline" if args.offline else "--skip-gemini")
        details["enrich"] = {"skipped": True}
    else:
        details["enrich"] = do_enrich(conn, args)
    meta = export.export_all(conn)
    details["counts"] = meta["counts"]
    db.log_run(conn, "run", started, "ok", details)
    print(f"run ok: {meta['counts']}")
    return 0


def cmd_fetch(args) -> int:
    conn = db.connect()
    do_fetch(conn, args.only)
    return 0


def cmd_load(args) -> int:
    from . import load
    load.load_all(db.connect())
    return 0


def cmd_enrich(args) -> int:
    conn = db.connect()
    stats = do_enrich(conn, args)
    print(stats)
    return 0


def cmd_export(args) -> int:
    from . import export
    export.export_all(db.connect())
    return 0


def cmd_validate(args) -> int:
    from . import validate
    errs = validate.validate_dir(C.web_data())
    for e in errs:
        print("VIOLATION:", e)
    for w in validate.alert_order_warnings() + validate.resolution_warnings() + validate.global_scope_warnings():
        print("WARNING:", w)
    for w in validate.rollback_warnings(C.load_json(C.web_data() / "meta.json", {})):
        print("WARNING:", w)
    print("validate:", "FAILED" if errs else "ok", f"({len(errs)} violations)")
    return 1 if errs else 0


def cmd_flights(args) -> int:
    from pathlib import Path
    from . import flights as F
    path = Path(args.from_file)
    kind, recs = F.parse_saved_file(path, args.lang)
    day = args.date or C.today().isoformat()
    day = F.choose_day(recs, day) if not args.date else day
    names = {}
    if C.db_path().exists():
        names = db.get_airport_names(db.connect())
    routes = F.aggregate(recs, day, names=names)
    dep = sum(r["departures"] for r in routes)
    arr = sum(r["arrivals"] for r in routes)
    print(f"{path}: kind={kind} records={len(recs)} day={day} destinations={len(routes)} departures={dep} arrivals={arr}")
    for r in routes[:15]:
        print("  ", r)
    if args.save and routes:
        conn = db.connect()
        from . import tdx
        src = tdx.FIDS_URL.split("?")[0] if kind == "tdx" else f"file:{path.name}"
        ok = db.replace_flights_day(conn, day, routes, src, C.iso_ts())
        db.set_source_state(conn, "flights", url=src, fetched_at=C.iso_ts(), date=day, ok=1 if ok else 0,
                            reason=None if ok else "snapshot smaller than stored")
        print("saved to database" if ok else "not saved (smaller than stored snapshot)")
    return 0 if routes else 2


def cmd_arrivals(args) -> int:
    from . import arrivals
    return arrivals.run(args)


def _republish(rc: int) -> int:
    """After a command that rewrote one data file on its own: static.html and sources.json follow it (#57, #60)."""
    from . import published
    published.write()
    return rc


def cmd_watch(args) -> int:
    from . import watch
    return _republish(watch.main())


def cmd_warnings(args) -> int:
    from . import mofa
    return _republish(mofa.main())


def cmd_weather(args) -> int:
    from . import weather
    return _republish(weather.main())


def cmd_static(args) -> int:
    from . import published
    published.write()
    print(f"wrote {C.web_data() / published.STATIC_FILE} and {C.web_data() / published.SOURCES_FILE}")
    return 0


def cmd_alerts_report(args) -> int:
    """Which CDC advisory row is in effect for each disease / place and why, with every raw row behind it (#62)."""
    import json
    from . import export
    stale: list = []
    export.resolve_alerts(db.connect(), stale=stale)
    res, res_problems = export.alert_resolutions()
    rep = export.alerts_report(db.connect())
    if args.iso:
        rep = [r for r in rep if r["iso"] == args.iso.upper() or r["area"] == args.iso]
    if args.disease:
        rep = [r for r in rep if r["disease"] == args.disease]
    if args.conflicts:
        rep = [r for r in rep if r["basis"] != "only_row" and r["basis"] != "later_effective" or r["not_yet_effective"]
               or r["ambiguous"]]
    decl, problems = export.global_declarations()
    conn = db.connect()
    # #62: declarations whose checked notice version CDC has since lifted / re-issued (ignored by the export)
    stale_decl = [{k: x[k] for k in ("disease", "level", "effective", "source_url", "verified_by", "verified_at", "why")}
                  for x in export.stale_declarations(conn)]
    # #62: the places a worldwide declaration (apply_to_unlisted) reaches that CDC's country list leaves out
    names = export.Names(conn)
    unl = export.global_unlisted_report(export.build_alerts(conn, C.iso_ts(), names), names)
    accepted = {n: db.get_source_state(conn, n).get("accepted_rollback_at") for n in ("alerts", "epidemics")}
    for n, at in accepted.items():
        if at and at == db.get_source_state(conn, n).get("fetched_at"):
            print(f"WARNING: {n}: the published file is an older copy accepted at {at} as CDC's withdrawal", file=sys.stderr)
    body = json.dumps({"generated_at": C.iso_ts(), "global_declarations": len(decl), "global_problems": problems,
                       "accepted_rollback_at": accepted, "resolutions": len(res), "resolution_problems": res_problems,
                       "stale_resolutions": stale, "global_unlisted": unl, "stale_declarations": stale_decl,
                       "keys": rep}, ensure_ascii=False, indent=1)
    if args.out:
        Path(args.out).write_text(body + "\n", encoding="utf-8")
        print(f"wrote {len(rep)} keys to {args.out}")
    else:
        print(body)
    return 0


def cmd_pending(args) -> int:
    from . import pending
    return pending.main(["--out", args.out, "--chunk", str(args.chunk), "--overview-batch", str(args.overview_batch)]
                        + (["--only", args.only] if args.only else []))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m pipeline")
    ap.add_argument("-v", "--verbose", action="store_true")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def ai_args(p):
        p.add_argument("--max-calls", type=int, default=400)
        p.add_argument("--time-budget-min", type=float, default=40.0)

    p = sub.add_parser("run", help="fetch -> load -> enrich -> export")
    p.add_argument("--offline", action="store_true", help="no network, no Gemini: use data/raw as is")
    p.add_argument("--skip-gemini", action="store_true")
    ai_args(p)
    p.set_defaults(fn=cmd_run)
    p = sub.add_parser("fetch")
    p.add_argument("--only", choices=["cdc", "flights", "boca", "cwa", "travelmed"])
    p.set_defaults(fn=cmd_fetch)
    sub.add_parser("load").set_defaults(fn=cmd_load)
    p = sub.add_parser("enrich")
    ai_args(p)
    p.set_defaults(fn=cmd_enrich)
    sub.add_parser("export").set_defaults(fn=cmd_export)
    sub.add_parser("validate").set_defaults(fn=cmd_validate)
    p = sub.add_parser("flights", help="parse a saved raw flight file offline")
    p.add_argument("--from-file", required=True)
    p.add_argument("--lang", choices=["en", "zh"])
    p.add_argument("--date", help="YYYY-MM-DD to count (default: today, Asia/Taipei)")
    p.add_argument("--save", action="store_true", help="store the parsed day in the database")
    p.set_defaults(fn=cmd_flights)
    p = sub.add_parser("arrivals", help="inbound international flights board (web/data/arrivals.json)")
    p.add_argument("--prev", help="previously published arrivals.json (carries the quota counters; may not exist)")
    p.add_argument("--out", help="output file (default web/data/arrivals.json)")
    p.add_argument("--offline", metavar="FILE", help="parse a saved TDX payload instead of calling TDX (quota unchanged)")
    p.add_argument("--shift-to-now", action="store_true", help="with --offline: move the fixture's times so its 'as of' moment is now")
    p.add_argument("--now", help="ISO-8601 time to use instead of the clock (fixtures, tests)")
    p.add_argument("--check-only", action="store_true", help="run the guard only; print {ok, reason}; write fetch=true|false to $GITHUB_OUTPUT")
    p.add_argument("--cap", type=int, help="monthly call cap (default env ARRIVALS_MONTHLY_CAP or 4200)")
    p.add_argument("--force", action="store_true", help="skip the minimum-age rule (caps still apply)")
    p.set_defaults(fn=cmd_arrivals)
    sub.add_parser("warnings", help="load + export MOFA/MAC travel warnings from data/raw/boca").set_defaults(fn=cmd_warnings)
    sub.add_parser("weather", help="fetch (with CWA_API_KEY) + export the CWA world-city forecast").set_defaults(fn=cmd_weather)
    sub.add_parser("watch", help="rebuild web/data/watch.json (outbreak route watch)").set_defaults(fn=cmd_watch)
    sub.add_parser("static", help="rebuild web/data/static.html and sources.json from the data files (no database)"
                   ).set_defaults(fn=cmd_static)
    p = sub.add_parser("alerts-report", help="which CDC advisory row is in effect per disease/place, and why (JSON)")
    p.add_argument("--iso", help="only this ISO alpha-2 (or CDC area name)")
    p.add_argument("--disease", help="only this disease (Chinese, as in the CSV)")
    p.add_argument("--conflicts", action="store_true",
                   help="only keys decided on an equal timestamp, or with rows not yet in effect")
    p.add_argument("--out", help="write to this file instead of stdout")
    p.set_defaults(fn=cmd_alerts_report)
    p = sub.add_parser("pending", help="export untranslated digests / stale overviews for an external translator")
    p.add_argument("--out", required=True)
    p.add_argument("--chunk", type=int, default=25)
    p.add_argument("--overview-batch", type=int, default=30)
    p.add_argument("--only", choices=["overviews"], help="write only the overview inputs and hashes.json (#55)")
    p.set_defaults(fn=cmd_pending)

    args = ap.parse_args(argv)
    C.setup_logging(args.verbose)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
