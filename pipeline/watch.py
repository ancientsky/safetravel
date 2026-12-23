"""Outbreak route watch: direct-flight networks of an outbreak city, drawn on the map on demand.

    python -m pipeline watch            (also runs at the end of `python -m pipeline export`)

Input:  data/manual/watch/<id>.json (hub, titles, reason, route source, outbreak source + review date, confirmation
        status, owner, reviewer + review day, country map, coordinate overrides)
        + the routes CSV it names (Country, City_Airport|City, IATA|Code, Monthly_Flights|Flights_Per_Month[, City_zh]);
        a source that states weekly frequencies uses Weekly_Flights|Flights_Per_Week instead (converted: x 30 / 7,
        rounded); a route with neither figure is kept with "monthly": null (frequency not stated by the source),
        which is not the same as 0 (listed, no scheduled flights).
        optional "notes" {IATA: {zh, en}} flag destinations (e.g. a reported exported case).
Output: web/data/watch.json (contract in docs/DATA_CONTRACT.md). Coordinates come from web/data/airports.json,
        then the set's own "coords" overrides; a route without coordinates is dropped and reported.
"""
from __future__ import annotations

import csv
import json
import re
from pathlib import Path

from . import common as C

WATCH_DIR = C.ROOT / "data" / "manual" / "watch"
# accepted spellings of the CSV columns (lists are pasted from different sources)
COLS = {"iata": ("IATA", "Code"), "city": ("City_Airport", "City"), "monthly": ("Monthly_Flights", "Flights_Per_Month"),
        "weekly": ("Weekly_Flights", "Flights_Per_Week"), "country": ("Country",), "city_zh": ("City_zh",)}
TEXT_KEYS = ("title_zh", "title_en", "reason_zh", "reason_en", "source_zh", "source_en", "hub_zh", "hub_en",
             "outbreak_source_zh", "outbreak_source_en", "owner_zh", "owner_en", "reviewed_by")
# where the outbreak itself is verified (separate from the route list source) and when the reason must be re-checked;
# both YYYY-MM-DD (Asia/Taipei calendar days). After review_by the page tags the reason "needs review".
DATE_KEYS = ("outbreak_as_of", "review_by", "reviewed_on")
# how far the outbreak itself is confirmed (#51). Only a "confirmed" set with a named reviewer and a review date
# (reviewed_by + reviewed_on, on or before today, review_by not passed) is drawn as a current outbreak; an
# "unconfirmed" set (e.g. media reports WHO could not verify) stays listed but is never drawn. A "historical" set is
# the archive of an event that is over: never on by default, but the page lets anyone open it to look back, labelled
# as a past event (web/js/watch.js).
STATUSES = ("confirmed", "unconfirmed", "historical")
DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _col(row: dict, key: str) -> str:
    return next((C.nfkc(row[c]).strip() for c in COLS[key] if row.get(c) not in (None, "")), "")


def _monthly(row: dict) -> int | None:
    """Flights per month: the stated monthly figure, else the weekly one x 30 / 7 (rounded half up), else None
    (the source lists the route without a frequency)."""
    m, w = _col(row, "monthly"), _col(row, "weekly")
    if m:
        return int(float(m))
    if w:
        return int(float(w) * 30 / 7 + 0.5)
    return None


def _routes(path: Path, countries: dict, coords: dict, airports: dict, notes: dict) -> tuple[list[dict], list[str]]:
    out, missing = [], []
    countries = {C.nfkc(k): v for k, v in countries.items()}
    with path.open(encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            iata = _col(row, "iata").upper()
            if len(iata) != 3:
                continue
            ap = airports.get(iata) or {}
            lat, lon = (coords.get(iata) or [ap.get("lat"), ap.get("lon")])[:2]
            if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
                missing.append(iata)
                continue
            city = _col(row, "city")
            r = {
                "iata": iata,
                "city_en": city or ap.get("city") or iata,
                "city_zh": _col(row, "city_zh") or city or iata,
                "country": countries.get(_col(row, "country")) or ap.get("country") or "",
                "lat": round(float(lat), 4), "lon": round(float(lon), 4),
                "monthly": _monthly(row),
            }
            note = notes.get(iata)
            if note:
                r["note_zh"], r["note_en"] = C.zh_width(C.nfkc(note.get("zh", ""))), C.nfkc(note.get("en", ""))
            out.append(r)
    # busiest first; routes without a stated frequency last
    out.sort(key=lambda r: (r["monthly"] is None, -(r["monthly"] or 0), r["iata"]))
    return out, missing


def build_set(spec: dict, base: Path, airports: dict) -> dict:
    hub = spec["hub"].upper()
    ap = airports.get(hub) or {}
    coords = {k.upper(): v for k, v in (spec.get("coords") or {}).items()}
    hlat, hlon = (coords.get(hub) or [ap.get("lat"), ap.get("lon")])[:2]
    notes = {k.upper(): v for k, v in (spec.get("notes") or {}).items()}
    routes, missing = _routes(base / spec["routes"], spec.get("countries") or {}, coords, airports, notes)
    if missing:
        C.log.warning("watch %s: no coordinates for %s (dropped)", spec["id"], ", ".join(missing))
    unknown = sum(1 for r in routes if r["monthly"] is None)
    url = str(spec.get("source_url") or "")
    ourl = str(spec.get("outbreak_url") or "")
    days = {}
    for k in DATE_KEYS:
        v = str(spec.get(k) or "").strip()
        if v and not DAY.match(v):
            C.log.warning("watch %s: %s %r is not YYYY-MM-DD (ignored)", spec["id"], k, v)
            v = ""
        days[k] = v
    if not days["review_by"]:
        C.log.warning("watch %s: no review_by date", spec["id"])
    status = str(spec.get("status") or "").strip().lower()
    if status not in STATUSES:
        C.log.warning("watch %s: status %r is not one of %s (exported as unconfirmed)", spec["id"], status, "/".join(STATUSES))
        status = "unconfirmed"
    if status == "confirmed" and not (C.nfkc(spec.get("reviewed_by", "")).strip() and days["reviewed_on"]):
        C.log.warning("watch %s: confirmed but not reviewed (reviewed_by + reviewed_on): not drawn as current", spec["id"])
    texts = {k: C.nfkc(spec.get(k, "")) for k in TEXT_KEYS}
    doc = {"id": spec["id"], **{k: C.zh_width(v) if k.endswith("_zh") else v for k, v in texts.items()}, "as_of": spec.get("as_of", ""),
           **({"source_url": url} if url.startswith("https://") else {}),
           **({"outbreak_url": ourl} if ourl.startswith("https://") else {}), **days, "status": status,
           "hub": {"iata": hub, "country": spec.get("hub_country") or ap.get("country", ""),
                   "lat": round(float(hlat), 4), "lon": round(float(hlon), 4)},
           "routes": routes,
           "totals": {"destinations": len(routes), "monthly": sum(r["monthly"] or 0 for r in routes),
                      "countries": len({r["country"] for r in routes if r["country"]}),
                      # routes the source lists without a frequency: not in "monthly" (key present only when any)
                      **({"monthly_unknown": unknown} if unknown else {})}}
    return doc


def build(out_dir: Path | None = None, watch_dir: Path | None = None) -> dict:
    out_dir = Path(out_dir or C.web_data())
    watch_dir = Path(watch_dir or WATCH_DIR)
    airports = C.load_json(out_dir / "airports.json", {}) or {}
    sets = []
    for spec_path in sorted(watch_dir.glob("*.json")):
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
        if spec.get("enabled", True):
            sets.append(build_set(spec, spec_path.parent, airports))
    doc = {"sets": sets}  # deterministic (no timestamp): unchanged inputs give an unchanged file
    (out_dir / "watch.json").write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return doc


def main(argv=None) -> int:
    doc = build()
    for s in doc["sets"]:
        t = s["totals"]
        print(f"watch {s['id']}: hub {s['hub']['iata']}, {t['destinations']} destinations, {t['monthly']} flights/month"
              f"{' (' + str(t['monthly_unknown']) + ' without a stated frequency)' if t.get('monthly_unknown') else ''}, "
              f"{t['countries']} countries")
    return 0
