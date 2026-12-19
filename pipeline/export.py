"""Export SQLite -> web/data/*.json following docs/DATA_CONTRACT.md."""
from __future__ import annotations

import json
import re
from datetime import date, datetime
from pathlib import Path

from . import common as C
from . import db
from . import flights as F

HUB = {"iata": "TPE", "name_en": "Taiwan Taoyuan International Airport", "name_zh": "臺灣桃園國際機場",
       "lat": 25.0777, "lon": 121.233}

LEVELS = {
    "1": {"zh": "第一級：注意（Watch）", "en": "Level 1: Watch", "instruction_zh": "提醒遵守當地的一般預防措施", "instruction_en": "Practice usual precautions"},
    "2": {"zh": "第二級：警示（Alert）", "en": "Level 2: Alert", "instruction_zh": "對當地採取加強防護", "instruction_en": "Practice enhanced precautions"},
    "3": {"zh": "第三級：警告（Warning）", "en": "Level 3: Warning", "instruction_zh": "避免至當地所有非必要旅遊", "instruction_en": "Avoid all non-essential travel"},
}


# ------------------------------------------------------------------ helpers
def _ts(s: str) -> datetime:
    dt = datetime.fromisoformat(s)
    return dt.astimezone(C.TAIPEI) if dt.tzinfo else dt.replace(tzinfo=C.TAIPEI)


def _day(s: str) -> str:
    try:
        return _ts(s).date().isoformat()
    except ValueError:
        return (s or "")[:10]


def _manual(name: str) -> dict:
    d = C.load_json(C.manual_dir() / name, {}) or {}
    return {k: v for k, v in d.items() if not k.startswith("_")}


def first_sentence(desc: str, headline: str, limit: int = 120) -> str:
    if not desc:
        return headline
    s = re.split(r"(?<=[。！？])", desc)[0].strip()
    return s if len(s) <= limit else s[: limit - 1] + "…"


class Names:
    """Disease / area English names: manual dictionary > Gemini cache > Chinese original."""

    def __init__(self, conn):
        self.dis = {C.nfkc(k): v for k, v in _manual("diseases.json").items()}
        self.dis_ai = db.names(conn, "disease_names")
        builtin = C.load_json(Path(__file__).with_name("area_names_en.json"), {}) or {}
        self.area = {**{C.nfkc(k): v for k, v in builtin.items()}, **{C.nfkc(k): v for k, v in _manual("areas.json").items()}}
        self.area_ai = db.names(conn, "area_names")

    def disease(self, zh: str) -> str:
        return self.dis.get(zh) or self.dis_ai.get(zh) or zh

    def disease_multi(self, zh: str) -> str:
        parts = C.split_diseases(zh)
        return ", ".join(self.disease(p) for p in parts) if parts else zh

    def area_en(self, zh: str) -> str:
        return self.area.get(zh) or self.area_ai.get(zh) or zh


# ------------------------------------------------------------------- alerts
def resolve_iso(row, territories: dict) -> str:
    iso = (row["ISO3166"] or "").strip().upper()
    if re.fullmatch(r"[A-Z]{2}", iso):
        return iso
    for k in (row["areaDesc_EN"], row["areaDesc"]):
        v = territories.get(k)
        if v:
            return v
    return ""


def _row_order(r) -> tuple:
    """Version order of alerts_raw rows that share an `effective` timestamp (CDC's CSV has no version field).
    The CSV lists newer rows first, and load_alerts inserts in CSV order, so within one load a lower id is newer;
    a row first seen in a later load is newer than every row of earlier loads."""
    return (r["first_seen"] or "", -r["id"])


def latest_alerts(conn) -> list[dict]:
    """Latest row per (disease, iso-or-area, areaDetail), lifted (解除, level 0) rows included. Ties on the
    `effective` timestamp resolve by CSV row order (_row_order), never by level. 嚴重特殊傳染性肺炎 rows are
    discarded entirely."""
    territories = _manual("territories.json")
    latest: dict[tuple, dict] = {}
    for r in conn.execute("SELECT * FROM alerts_raw WHERE alert_disease != ?", (C.COVID_OLD,)):
        level = C.LEVEL_OF.get(r["severity_level"])
        if level is None:
            C.log.warning("unknown severity_level %r", r["severity_level"])
            continue
        iso = resolve_iso(r, territories)
        key = (r["alert_disease"], iso or r["areaDesc"], r["areaDetail"])
        ts = _ts(r["effective"])
        cur = latest.get(key)
        if cur is None or (ts, _row_order(r)) > (cur["ts"], _row_order(cur["row"])):
            latest[key] = {"ts": ts, "level": level, "iso": iso, "row": r, "disease": r["alert_disease"],
                           "k": iso or r["areaDesc"]}
    return list(latest.values())


def active_alerts(conn, latest: list[dict] | None = None) -> list[dict]:
    """latest_alerts() without the lifted (解除) keys."""
    return [v for v in (latest if latest is not None else latest_alerts(conn)) if v["level"] > 0]


def build_alerts(conn, generated_at: str, names: Names) -> dict:
    latest = latest_alerts(conn)
    act = active_alerts(conn, latest)
    # (disease, iso) pairs with a nationwide CDC row of their own, lifted ones included: the latest of those rows
    # decides for that country, so a global advisory of the same disease is not added on top (a country whose
    # nationwide row was lifted, 解除, must not get the background level back)
    own_national = {(a["disease"], a["iso"]) for a in latest if a["iso"] and not a["row"]["areaDetail"]}
    # global background advisories: same disease+level in >= 150 countries
    groups: dict[tuple, list] = {}
    for a in act:
        groups.setdefault((a["disease"], a["level"]), []).append(a)
    global_keys = {k for k, g in groups.items() if len({a["k"] for a in g}) >= C.GLOBAL_MIN_COUNTRIES}
    glob = [{"disease": d, "level": lv, "effective": max(a["ts"] for a in groups[(d, lv)]).date().isoformat(),
             "countries": len({a["k"] for a in groups[(d, lv)]}), "applied_to_all": True} for d, lv in sorted(global_keys)]
    # Global advisories (e.g. 新冠併發重症 L1) stay in every country's list, flagged "global": true, and are
    # applied to every country on the map that CDC did not list individually (see apply_global below).

    cnames_geo = C.load_json(C.web_data() / "countries.json", {}) or {}
    cnames_manual = _manual("country_names.json")

    # country names as printed by CDC on rows that carry the alpha-2 themselves (latest wins)
    direct: dict[str, tuple] = {}
    for r in conn.execute("SELECT ISO3166, areaDesc, areaDesc_EN, effective FROM alerts_raw WHERE ISO3166 != ''"):
        iso = r["ISO3166"].upper()
        if re.fullmatch(r"[A-Z]{2}", iso):
            t = _ts(r["effective"])
            if iso not in direct or t > direct[iso][0]:
                direct[iso] = (t, r["areaDesc"], r["areaDesc_EN"])

    def item(a):
        r = a["row"]
        it = {"disease": a["disease"], "level": a["level"], "effective": a["ts"].date().isoformat(),
              "area_zh": r["areaDetail"], "area_en": names.area_en(r["areaDetail"]) if r["areaDetail"] else "",
              "iso_sub": r["ISO3166_2"]}
        if (a["disease"], a["level"]) in global_keys:
            it["global"] = True
        return it

    def sort_key(it):
        return (-it["level"], _neg(it["effective"]), it["disease"], it["area_zh"])

    countries: dict[str, dict] = {}
    unmapped: dict[str, dict] = {}
    for a in act:
        it = item(a)
        if a["iso"]:
            iso = a["iso"]
            c = countries.get(iso)
            if c is None:
                d = direct.get(iso)
                zh = (d[1] if d else "") or cnames_manual.get(iso, {}).get("zh") or cnames_geo.get(iso, {}).get("zh") or iso
                en = (cnames_manual.get(iso, {}).get("en") or cnames_geo.get(iso, {}).get("en")
                      or (C.clean_en_name(d[2]) if d else "") or zh)
                c = countries[iso] = {"name_zh": zh, "name_en": en, "max_level": 0, "alerts": []}
        else:
            r = a["row"]
            nm = r["areaDesc"] or r["areaDesc_EN"]
            c = unmapped.get(nm)
            if c is None:
                c = unmapped[nm] = {"name_zh": r["areaDesc"] or r["areaDesc_EN"],
                                    "name_en": C.clean_en_name(r["areaDesc_EN"]) or r["areaDesc"],
                                    "max_level": 0, "alerts": []}
        c["alerts"].append(it)
        c["max_level"] = max(c["max_level"], it["level"])
    # apply each global advisory to every country on the map (home country and Antarctica excepted)
    for g in glob:
        for iso in cnames_geo:
            if iso in C.GLOBAL_EXEMPT or (g["disease"], iso) in own_national:
                continue
            c = countries.get(iso)
            if c is None:
                c = countries[iso] = {"name_zh": cnames_manual.get(iso, {}).get("zh") or cnames_geo[iso].get("zh") or iso,
                                      "name_en": cnames_manual.get(iso, {}).get("en") or cnames_geo[iso].get("en") or iso,
                                      "max_level": 0, "alerts": []}
            if not any(a["disease"] == g["disease"] and a["level"] == g["level"] and not a["area_zh"] for a in c["alerts"]):
                c["alerts"].append({"disease": g["disease"], "level": g["level"], "effective": g["effective"],
                                    "area_zh": "", "area_en": "", "iso_sub": "", "global": True})
            c["max_level"] = max(c["max_level"], g["level"])
    for c in list(countries.values()) + list(unmapped.values()):
        c["alerts"].sort(key=sort_key)
    countries = dict(sorted(countries.items()))
    unmapped_list = sorted(unmapped.values(), key=lambda c: (-c["max_level"], c["name_zh"]))

    return {"generated_at": generated_at, "levels": LEVELS, "diseases": {},  # diseases filled by export_all
            "global": glob, "countries": countries, "unmapped": unmapped_list}


def _neg(datestr: str) -> str:
    """Sort key that reverses a YYYY-MM-DD string."""
    return "".join(chr(0x10FFFF - ord(ch)) for ch in datestr)


# --------------------------------------------------------------- epidemics
def epidemic_rows(conn, start: date):
    rows = conn.execute("SELECT * FROM epidemics").fetchall()
    out = [r for r in rows if _day(r["effective"]) >= start.isoformat()]
    out.sort(key=lambda r: (_ts(r["effective"]), r["id"]), reverse=True)
    return out


def overview_hash(rows) -> str:
    """Legacy fingerprint of a country's overview input (overviews stored before "v2:"): every epidemics row as
    id + content_hash (sha1 of headline and description)."""
    return C.sha1(*sorted(f"{r['id']}:{r['content_hash']}" for r in rows))


def _translation_hash(t: dict | None) -> str:
    if not t:
        return ""
    return C.sha1(*(str(t.get(k) or "") for k in ("headline_en", "summary_zh", "summary_en", "description_en")))[:16]


def overview_fingerprint(rows, trans: dict) -> str:
    """Fingerprint of what an overview was made from (#55): every epidemics row of the country as id + content_hash
    (a correction CDC publishes under the same id changes it) + a hash of its stored translation (a corrected
    translation, Chinese summary or English, changes it; the model reads summary_zh, and the English page shows the
    translation beside the overview). Stored as overviews.items_hash."""
    return "v2:" + C.sha1(*sorted(f"{r['id']}:{r['content_hash']}:{_translation_hash(trans.get(r['content_hash']))}"
                                 for r in rows))


def overview_current(o, rows, trans: dict) -> bool:
    """Whether the stored overview `o` (an overviews row) was made from exactly the country's current items and
    translations. Overviews stored before the "v2:" fingerprint count as current while the legacy id + content_hash
    fingerprint matches and none of the items got a translation on a later day than the overview."""
    if not o:
        return False
    h = o["items_hash"] or ""
    if h.startswith("v2:"):
        return h == overview_fingerprint(rows, trans)
    if h != overview_hash(rows):
        return False
    day = o["updated"] or ""
    for r in rows:
        t = trans.get(r["content_hash"])
        if t and t.get("created_at") and _day(t["created_at"]) > day:
            return False
    return True


def rows_by_country(rows) -> dict[str, list]:
    """Non-global epidemics rows grouped by ISO alpha-2 (the item set an overview is made from)."""
    out: dict[str, list] = {}
    for r in rows:
        if r["is_global"]:
            continue
        for iso in dict.fromkeys(x for x in (r["isos"] or "").split(",") if x):
            out.setdefault(iso, []).append(r)
    return out


def build_epidemics(conn, generated_at: str, names: Names, start: date | None = None) -> dict:
    start = start or C.window_start()
    trans = db.get_translations(conn)
    items = []
    erows = epidemic_rows(conn, start)
    for r in erows:
        t = trans.get(r["content_hash"])
        head, desc = r["headline"], r["description"]
        fb = first_sentence(desc, head)
        isos = [] if r["is_global"] else list(dict.fromkeys(x for x in (r["isos"] or "").split(",") if x))
        it = {
            "id": r["id"], "date": _day(r["effective"]),
            "disease_zh": r["disease"], "disease_en": names.disease_multi(r["disease"]),
            "headline_zh": head, "headline_en": (t and t["headline_en"]) or head,
            "summary_zh": (t and t["summary_zh"]) or fb, "summary_en": (t and t["summary_en"]) or (t and t["summary_zh"]) or fb,
            "description_zh": desc, "description_en": (t and t["description_en"]) or desc,
            "countries": isos, "area_zh": r["area_zh"], "area_en": r["area_en"] or r["area_zh"],
            "url": C.safe_cdc_url(r["url"]), "ai": bool(t),
        }
        if r["is_global"]:
            it["global"] = True
        items.append(it)

    by_c: dict[str, list] = {}
    for it in items:
        for c in it["countries"]:
            by_c.setdefault(c, []).append(it)
    ov_rows = {r["iso"]: r for r in conn.execute("SELECT * FROM overviews")}
    src_rows = rows_by_country(erows)
    overviews = {}
    for iso in sorted(by_c):
        its = by_c[iso]
        o = ov_rows.get(iso)
        if o and o["zh"] and o["en"] and overview_current(o, src_rows.get(iso, []), trans):
            overviews[iso] = {"zh": o["zh"], "en": o["en"], "items": len(its), "updated": o["updated"], "ai": True}
        else:
            # no AI overview, or one made from items CDC has since corrected, added or removed, or from a translation
            # corrected since (#55): never publish it beside the new items; fall back to the CDC notices themselves
            pending = bool(o and o["zh"] and o["en"])
            overviews[iso] = {
                "zh": (f"AI 概況更新中（疾管署更正或新增公告），請以下方疾管署公告為準。" if pending else "")
                      + f"近兩年共 {len(its)} 則疫情摘要，最新為「{its[0]['headline_zh']}」。",
                "en": ("AI overview being updated (Taiwan CDC corrected or added a notice); rely on the CDC notices "
                       "below. " if pending else "")
                      + f"{len(its)} epidemic digests in the past two years; latest: {its[0]['headline_en']}.",
                "items": len(its), "updated": C.today().isoformat(), "ai": False}
            if pending:
                overviews[iso]["pending"] = True
    return {"generated_at": generated_at, "window_start": start.isoformat(), "items": items, "overviews": overviews}


DETAILS_DIR = "epidemics/"
GLOBAL_KEY = "_global"


def split_epidemics(full: dict) -> tuple[dict, dict[str, dict]]:
    """Split build_epidemics() output into the slim epidemics.json index and per-country full-text maps.

    Returns (index, details) where details maps a file stem (ISO2 or "_global") to {id: {"zh", "en"}}.
    """
    items, details = [], {}
    for it in full["items"]:
        zh, en = it["description_zh"], it["description_en"]
        slim = {k: v for k, v in it.items() if k not in ("description_zh", "description_en")}
        slim["has_full"] = bool(zh or en)
        items.append(slim)
        for key in (it["countries"] or [GLOBAL_KEY]):
            details.setdefault(key, {})[it["id"]] = {"zh": zh, "en": en}
    index = {"generated_at": full["generated_at"], "window_start": full["window_start"],
             "details_dir": DETAILS_DIR, "items": items, "overviews": full["overviews"]}
    return index, dict(sorted(details.items()))


RECENT_DAYS = 60


def recent_epidemics(index: dict, days: int = RECENT_DAYS) -> dict:
    """epidemics-recent.json: the epidemics.json items of the last `days` days (same item shape), newest first.

    For the phone page's news list (m.html), which should not download the two-year index (~300 KB gzip).
    The cut-off counts back from the run date (generated_at), so a re-export on the same day writes the same list.
    """
    today = date.fromisoformat(str(index["generated_at"])[:10])
    cutoff = date.fromordinal(today.toordinal() - days).isoformat()
    items = sorted((it for it in index["items"] if str(it.get("date", "")) >= cutoff),
                   key=lambda it: (it.get("date", ""), it.get("id", "")), reverse=True)
    return {"generated_at": index["generated_at"], "days": days, "since": cutoff,
            "details_dir": index["details_dir"], "items": items}


def write_epidemic_details(out_dir: Path, details: dict[str, dict]) -> None:
    """Write <out_dir>/epidemics/<KEY>.json and delete *.json files from earlier runs that were not rewritten."""
    d = Path(out_dir) / DETAILS_DIR.rstrip("/")
    d.mkdir(parents=True, exist_ok=True)
    for key, body in details.items():
        C.write_json(d / f"{key}.json", body)
    for p in d.glob("*.json"):
        if p.stem not in details:
            p.unlink()


# ------------------------------------------------------------------ flights
def build_flights(conn, generated_at: str, previous: dict | None):
    """Return (flights.json dict or None to keep the previous file, info for meta)."""
    day = db.latest_flights_day(conn)
    st = db.get_source_state(conn, "flights")
    if not day:
        return None, {"url": (previous or {}).get("source") or C.FLIGHT_PAGE_URL,
                      "fetched_at": (previous or {}).get("fetched_at") or generated_at,
                      "date": (previous or {}).get("date") or C.today().isoformat(),
                      "ok": False, "reason": st.get("reason") or "no flight data has been fetched yet"}
    airports = C.load_json(C.web_data() / "airports.json", {}) or {}
    routes, unmatched = [], 0
    src = fetched = None
    for r in conn.execute("SELECT * FROM flights_daily WHERE date=? ORDER BY (departures+arrivals) DESC, iata", (day,)):
        src, fetched = r["source"], r["fetched_at"]
        ap = airports.get(r["iata"])
        if not ap or ap.get("lat") is None or ap.get("lon") is None:
            unmatched += 1
            continue
        routes.append({
            # rows stored before the garbled-name check may still hold TDX's '?stanbul Havaliman?'
            "iata": r["iata"], "city_en": F.clean_name(r["city_en"]) or ap.get("city") or r["iata"],
            "city_zh": F.preferred_zh(r["iata"], F.clean_name(r["city_zh"]) or F.clean_name(r["city_en"]) or ap.get("city") or r["iata"]),
            "country": ap.get("country", ""), "lat": ap["lat"], "lon": ap["lon"],
            "departures": r["departures"], "arrivals": r["arrivals"], "airlines": json.loads(r["airlines_json"] or "[]")})
    out = {
        "date": day, "fetched_at": fetched or generated_at, "source": src or C.FLIGHT_PAGE_URL, "hub": HUB, "routes": routes,
        "totals": {"departures": sum(r["departures"] for r in routes), "arrivals": sum(r["arrivals"] for r in routes),
                   "destinations": len(routes), "unmatched": unmatched},
    }
    hubs = build_hubs(conn, airports, day)
    if hubs:
        out["hubs"] = hubs
    ok = bool(st.get("ok", 1)) if st else True
    reason = st.get("reason")
    if day != C.today().isoformat():
        ok = False
        reason = reason or f"latest flight data is from {day}"
    info = {"url": out["source"], "fetched_at": out["fetched_at"], "date": day, "ok": ok}
    if not ok:
        info["reason"] = reason or "unknown"
    return out, info


def build_hubs(conn, airports: dict, tpe_day: str) -> dict:
    """flights.json `hubs`: the international routes of the other Taiwan airports (latest stored day of each, at most
    2 days older than Taoyuan's), in flights.HUBS order. When TDX last answered with no international flights for an
    airport (Tainan flies some weekdays only), that day is exported with no routes rather than an older day's.
    A hub without data is left out."""
    from . import flights as F
    out = {}
    for code, meta in F.HUBS.items():
        day = db.latest_hub_day(conn, code)
        st = db.get_source_state(conn, f"flights_{code}")
        empty = bool(st.get("date")) and st["date"] > (day or "") and not st.get("rows")
        if empty:
            day = st["date"]
        ap = airports.get(code) or {}
        if not day or ap.get("lat") is None or (date.fromisoformat(tpe_day) - date.fromisoformat(day)).days > 2:
            continue
        routes, unmatched, src, fetched = [], 0, (st.get("url") if empty else None), (st.get("fetched_at") if empty else None)
        for r in conn.execute("SELECT * FROM hub_flights_daily WHERE hub=? AND date=? ORDER BY (departures+arrivals) DESC, iata",
                              (code, day)):
            src, fetched = r["source"], r["fetched_at"]
            a = airports.get(r["iata"])
            if not a or a.get("lat") is None or a.get("lon") is None:
                unmatched += 1
                continue
            routes.append({
                "iata": r["iata"], "city_en": F.clean_name(r["city_en"]) or a.get("city") or r["iata"],
                "city_zh": F.preferred_zh(r["iata"], F.clean_name(r["city_zh"]) or F.clean_name(r["city_en"]) or a.get("city") or r["iata"]),
                "country": a.get("country", ""), "lat": a["lat"], "lon": a["lon"],
                "departures": r["departures"], "arrivals": r["arrivals"], "airlines": json.loads(r["airlines_json"] or "[]")})
        out[code] = {
            "hub": {"iata": code, "name_zh": meta["name_zh"], "name_en": meta["name_en"], "short_zh": meta["short_zh"],
                    "short_en": meta["short_en"], "lat": ap["lat"], "lon": ap["lon"], "site": meta["site"]},
            "date": day, "fetched_at": fetched, "source": src, "routes": routes,
            "totals": {"departures": sum(r["departures"] for r in routes), "arrivals": sum(r["arrivals"] for r in routes),
                       "destinations": len(routes), "unmatched": unmatched},
        }
    return out


# --------------------------------------------------------------------- meta
def cdc_source_info(st: dict, default_url: str) -> dict:
    """meta.json sources.alerts / sources.epidemics. fetched_at is the last *successful* CDC download (a failed
    fetch keeps the previous snapshot and leaves fetched_at alone; see __main__.do_fetch), null when there never was
    one. It is never filled in with the export time, so a re-export of an old snapshot does not look fresh.
    ok=false (+ reason) when the latest attempt failed."""
    ok = bool(st.get("ok", 1)) if st else True
    info = {"url": st.get("url") or default_url, "fetched_at": st.get("fetched_at") or None, "rows": st.get("rows") or 0,
            "ok": ok}
    if not ok:
        info["reason"] = st.get("reason") or "unknown"
    return info


def build_meta(conn, generated_at: str, alerts: dict, epid: dict, flights_info: dict) -> dict:
    sa, se = db.get_source_state(conn, "alerts"), db.get_source_state(conn, "epidemics")
    cs = alerts["countries"].values()
    return {
        "generated_at": generated_at, "model": C.model_name(),
        "sources": {
            "alerts": cdc_source_info(sa, C.ALERTS_URL),
            "epidemics": cdc_source_info(se, C.EPID_URL),
            "flights": flights_info,
        },
        "counts": {
            "countries_with_alerts": len(alerts["countries"]),
            "level3": sum(c["max_level"] == 3 for c in cs), "level2": sum(c["max_level"] == 2 for c in cs),
            "level1": sum(c["max_level"] == 1 for c in cs),
            "epidemic_items": len(epid["items"]), "ai_translated": sum(1 for i in epid["items"] if i["ai"]),
        },
    }


def export_all(conn, out_dir=None) -> dict:
    out_dir = out_dir or C.web_data()
    gen = C.iso_ts()
    names = Names(conn)
    alerts = build_alerts(conn, gen, names)
    epid_full = build_epidemics(conn, gen, names)
    epid, epid_details = split_epidemics(epid_full)

    # diseases: every name used by alerts.json and epidemics.json
    used = {a["disease"] for c in list(alerts["countries"].values()) + alerts["unmapped"] for a in c["alerts"]}
    used |= {g["disease"] for g in alerts["global"]}
    for it in epid["items"]:
        used.update(C.split_diseases(it["disease_zh"]))
    alerts["diseases"] = {d: {"zh": d, "en": names.disease(d)} for d in sorted(used)}
    untranslated = [d for d, v in alerts["diseases"].items() if v["en"] == d]
    if untranslated:
        C.log.warning("diseases without an English name (shown in Chinese): %s", ", ".join(untranslated))

    prev = C.load_json(out_dir / "flights.json", None)
    flights, finfo = build_flights(conn, gen, prev)
    meta = build_meta(conn, gen, alerts, epid, finfo)

    C.write_json(out_dir / "alerts.json", alerts)
    C.write_json(out_dir / "epidemics.json", epid)
    C.write_json(out_dir / "epidemics-recent.json", recent_epidemics(epid))
    write_epidemic_details(out_dir, epid_details)
    if flights is not None:
        C.write_json(out_dir / "flights.json", flights)
    C.write_json(out_dir / "meta.json", meta)
    try:  # MOFA/MAC travel warnings (docs/WARNINGS.md); never blocks the main export
        from . import mofa
        mofa.export(conn, out_dir)
    except Exception as e:  # pragma: no cover
        C.log.exception("warnings.json not rebuilt: %s", e)
    try:  # CWA world-city forecast (data/raw/cwa); never blocks the main export
        from . import weather
        weather.export(conn, out_dir)
    except Exception as e:  # pragma: no cover
        C.log.exception("weather.json not rebuilt: %s", e)
    try:  # place names for the search boxes (airports / cities in Chinese); never blocks the main export
        from . import places
        places.build(conn, out_dir)
    except Exception as e:  # pragma: no cover
        C.log.warning("places.json not rebuilt: %s", e)
    try:  # CDC travel medicine: prescriptions + clinics (data/raw/travelmed); never blocks the main export
        from . import travelmed
        travelmed.build(out_dir)
    except Exception as e:  # pragma: no cover
        C.log.exception("travelmed.json not rebuilt: %s", e)
    try:  # outbreak route watch (static, hand-maintained input); never blocks the main export
        from . import watch
        watch.build(out_dir)
    except Exception as e:  # pragma: no cover
        C.log.warning("watch.json not rebuilt: %s", e)
    # last: static.html (#60) and sources.json (#57) describe the files written above; pipeline validate checks both
    from . import published
    published.write(out_dir)
    C.log.info("exported: %d countries, %d unmapped, %d epidemic items, %d overviews, flights=%s",
               len(alerts["countries"]), len(alerts["unmapped"]), len(epid["items"]), len(epid["overviews"]),
               "kept" if flights is None else f"{len(flights['routes'])} routes")
    return meta
