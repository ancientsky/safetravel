"""Check web/data/*.json against docs/DATA_CONTRACT.md. Returns a list of violations (empty = ok)."""
from __future__ import annotations

import json
import re
from pathlib import Path

from . import isotime

DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TS = re.compile(r"\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})\Z")
ISO2 = re.compile(r"^[A-Z]{2}$")
DETAIL_FILE = re.compile(r"^([A-Z]{2}|_global)\.json$")
CDC_URL = re.compile(r"^https://([a-z0-9-]+\.)*cdc\.gov\.tw/")
IATA = re.compile(r"^[A-Z]{3}\Z")  # \Z, not $: "TPE\n" is not a code (#49 r6, the mirror reads it the same way)
TS_ARR = re.compile(r"\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?[+-][0-9]{2}:[0-9]{2}\Z")  # arrivals.json: seconds optional, offset mandatory
ARR_STATUS = ("arrived", "on_time", "early", "delayed", "changed", "cancelled", "other")


class V:
    def __init__(self):
        self.errors: list[str] = []
        self.warnings: list[str] = []  # reported, never fail the check

    def err(self, where: str, msg: str) -> None:
        if len(self.errors) < 200:
            self.errors.append(f"{where}: {msg}")

    def warn(self, where: str, msg: str) -> None:
        if len(self.warnings) < 200:
            self.warnings.append(f"{where}: {msg}")

    def keys(self, where, obj, required, optional=()):
        if not isinstance(obj, dict):
            self.err(where, f"expected object, got {type(obj).__name__}")
            return False
        for k in required:
            if k not in obj:
                self.err(where, f"missing key {k!r}")
        for k in obj:
            if k not in required and k not in optional:
                self.err(where, f"unexpected key {k!r}")
        return True

    def typ(self, where, v, t, label=""):
        ok = isinstance(v, t) and not (t is int and isinstance(v, bool)) if t is not bool else isinstance(v, bool)
        if isinstance(t, tuple):
            ok = isinstance(v, t) and not isinstance(v, bool)
        if not ok:
            self.err(where, f"{label or 'value'} should be {getattr(t, '__name__', t)}, got {type(v).__name__} ({str(v)[:40]!r})")
        return ok

    def pat(self, where, v, rx, label):
        if not isinstance(v, str) or not rx.match(v):
            self.err(where, f"{label} {str(v)[:40]!r} has the wrong format")
        elif rx in (TS, TS_ARR) and not isotime.valid(v):  # the right shape, but not a moment that exists (#46 r7)
            self.err(where, f"{label} {v[:40]!r} is not a real time (a day the month does not have, hour 24, an offset "
                            "outside -12:00..+14:00)")


CLOCK_KEYS = ["ok", "reason", "attempted_at", "changed_at", "period", "error", "degraded", "rollback_hold",
              "accepted_rollback_at"]  # last two: #56 rollback hold


def _check_clock(v: V, w: str, k: str, s: dict, gen) -> None:
    """One meta.json sources.<id> clock set (#56): attempted_at / fetched_at / changed_at kept apart, never later than
    the publish time, degraded exactly when the latest attempt failed or there never was a successful download."""
    for f in ("fetched_at", "attempted_at", "changed_at"):
        if s.get(f) is not None:
            v.pat(w, s[f], TS, f"{k}.{f}")
    if "ok" in s:
        v.typ(w, s["ok"], bool, f"{k}.ok")
        if s["ok"] is False and not s.get("reason"):
            v.err(w, f"{k}.ok=false requires a reason")
    if "degraded" in s:  # the #56 format: every field checked
        v.typ(w, s["degraded"], bool, f"{k}.degraded")
        if s["degraded"] != (s.get("ok") is False or not s.get("fetched_at")):
            v.err(w, f"{k}.degraded must be true exactly when ok is false or fetched_at is unknown")
        if s.get("ok") is False and not s.get("error"):
            v.err(w, f"{k}.ok=false requires an error code")
        if s.get("ok") is True and "error" in s:
            v.err(w, f"{k}.error only when ok is false")
    if s.get("accepted_rollback_at") is not None:
        v.pat(w, s["accepted_rollback_at"], TS, f"{k}.accepted_rollback_at")
    h = s.get("rollback_hold")
    if h is not None:
        if not (isinstance(h, dict) and set(h) == {"since", "sha256", "attempts"} and TS.match(str(h.get("since") or ""))
                and re.fullmatch(r"[0-9a-f]{64}", str(h.get("sha256"))) and isinstance(h.get("attempts"), int)
                and h["attempts"] >= 1):
            v.err(w, f"{k}.rollback_hold must be {{since, sha256, attempts >= 1}}")
        elif s.get("ok") is not False or s.get("error") != "rolled_back":
            v.err(w, f"{k}.rollback_hold only while the latest attempt was held back (ok false, error rolled_back)")
    p = s.get("period")
    if p is not None and not (isinstance(p, dict) and DATE.match(str(p.get("from", ""))) and DATE.match(str(p.get("to", "")))
                              and p["from"] <= p["to"]):
        v.err(w, f"{k}.period must be {{from, to}} dates, from <= to")

    t = isotime.parse  # None for a time that is not real: reported by v.pat above, not compared here
    g = t(gen)
    for f in ("fetched_at", "attempted_at", "changed_at"):
        x = t(s.get(f)) if s.get(f) else None
        if x and g and x > g:
            v.err(w, f"{k}.{f} {s[f]} is later than generated_at {gen}: a source time cannot come after the publish time")
    fa, ca = t(s.get("fetched_at")) if s.get("fetched_at") else None, t(s.get("changed_at")) if s.get("changed_at") else None
    if ca and fa and ca > fa:
        v.err(w, f"{k}.changed_at is later than its fetched_at (content can only change with a successful download)")
    _check_download_order(v, w, k, s)


def _iso(x):
    return isotime.parse(x)


def _check_download_order(v: V, w: str, k: str, s: dict) -> None:
    """#41 r5: a successful download ends within published.CLOCK_SKEW_MIN of the attempt that made it, so a fetched_at
    later than attempted_at + that tolerance is an inconsistent record (the pages would not trust it)."""
    from datetime import timedelta
    from .published import CLOCK_SKEW_MIN
    fa, aa = isotime.parse(s.get("fetched_at")), isotime.parse(s.get("attempted_at"))
    if fa and aa and fa > aa + timedelta(minutes=CLOCK_SKEW_MIN):
        v.err(w, f"{k}.fetched_at {s['fetched_at']} is more than {CLOCK_SKEW_MIN} min after its attempted_at {s['attempted_at']}")


def check_meta(v: V, m):
    w = "meta.json"
    if not v.keys(w, m, ["generated_at", "model", "sources", "counts"], ["degraded"]):
        return
    v.pat(w, m["generated_at"], TS, "generated_at")
    v.typ(w, m["model"], str, "model")
    s = m["sources"]
    if v.keys(w + ".sources", s, ["alerts", "epidemics", "flights"]):
        for k in ("alerts", "epidemics"):
            # ok / reason / clocks: optional so a meta.json exported before they existed still validates (code deploys)
            if v.keys(f"{w}.sources.{k}", s[k], ["url", "fetched_at", "rows"], CLOCK_KEYS):
                v.typ(w, s[k].get("url"), str, f"{k}.url")
                v.typ(w, s[k].get("rows"), int, f"{k}.rows")
                _check_clock(v, w, k, s[k], m.get("generated_at"))
        f = s["flights"]
        if v.keys(w + ".sources.flights", f, ["url", "fetched_at", "date", "ok"], CLOCK_KEYS):
            v.typ(w, f["url"], str, "flights.url")
            if f["fetched_at"] is not None or "degraded" not in f:  # null only in the #56 format (never fetched)
                v.pat(w, f["fetched_at"], TS, "flights.fetched_at")
            if f["date"] is not None or "degraded" not in f:
                v.pat(w, f["date"], DATE, "flights.date")
            _check_clock(v, w, "flights", f, m.get("generated_at"))
    if "degraded" in m:
        want = sorted(k for k, x in (s or {}).items() if isinstance(x, dict) and x.get("degraded"))
        if not isinstance(m["degraded"], list) or sorted(m["degraded"]) != want:
            v.err(w, f"degraded {m['degraded']!r} must list exactly the sources marked degraded {want!r}")
    c = m["counts"]
    keys = ["countries_with_alerts", "level3", "level2", "level1", "epidemic_items", "ai_translated"]
    if v.keys(w + ".counts", c, keys):
        for k in keys:
            v.typ(w, c[k], int, k)


def _alert_items(v, where, alerts, diseases, mapped=True):
    last = None
    for i, a in enumerate(alerts):
        w = f"{where}.alerts[{i}]"
        if not v.keys(w, a, ["disease", "level", "effective", "area_zh", "area_en", "iso_sub"], ["global", "unlisted"]):
            continue
        v.typ(w, a["level"], int, "level")
        if a["level"] not in (1, 2, 3):
            v.err(w, f"level {a['level']} not in 1..3")
        v.pat(w, a["effective"], DATE, "effective")
        for k in ("disease", "area_zh", "area_en", "iso_sub"):
            v.typ(w, a[k], str, k)
        if a["disease"] not in diseases:
            v.err(w, f"disease {a['disease']!r} missing from diseases")
        if "global" in a and a["global"] is not True:
            v.err(w, "global, when present, must be true")
        if "unlisted" in a:  # #62 apply_to_unlisted: a national item of a declared worldwide notice
            if a["unlisted"] is not True:
                v.err(w, "unlisted, when present, must be true")
            if not mapped:
                v.err(w, "unlisted is only for a place of the country list")
            if a.get("global") is not True:
                v.err(w, "an unlisted item must carry global: true")
            if a.get("area_zh") or a.get("iso_sub"):
                v.err(w, "an unlisted item must be national (no area)")
        key = (-a["level"], "".join(chr(0x10FFFF - ord(c)) for c in a["effective"])) if isinstance(a["level"], int) and isinstance(a["effective"], str) else None
        if key and last and key < last:
            v.err(w, "alerts not sorted by level desc, effective desc")
        last = key or last


def check_alerts(v: V, a):
    w = "alerts.json"
    if not v.keys(w, a, ["generated_at", "levels", "diseases", "global", "country_count", "countries", "unmapped"], ["source"]):
        return
    if "source" in a:  # #41 r4: the download record of the levels (export.ALERTS_SOURCE_KEYS), checked against meta.json
        s = a["source"]
        if v.keys(w + ".source", s, ["fetched_at", "attempted_at", "ok", "degraded"]):
            for k in ("ok", "degraded"):
                if not isinstance(s[k], bool):
                    v.err(w + ".source", f"{k} must be true or false")
            for k in ("fetched_at", "attempted_at"):
                if s[k] is not None:
                    v.pat(w + ".source", s[k], TS, k)
                    # #41 r5: never later than the publish time of the file that carries it
                    if _iso(s[k]) and _iso(a.get("generated_at")) and _iso(s[k]) > _iso(a["generated_at"]):
                        v.err(w + ".source", f"{k} {s[k]} is later than generated_at {a['generated_at']}: a source time cannot come after the publish time")
            _check_download_order(v, w + ".source", "source", s)
    v.pat(w, a["generated_at"], TS, "generated_at")
    if v.keys(w + ".levels", a["levels"], ["1", "2", "3"]):
        for k, lv in a["levels"].items():
            if v.keys(f"{w}.levels.{k}", lv, ["zh", "en", "instruction_zh", "instruction_en"]):
                for f in lv.values():
                    v.typ(w, f, str, "level text")
    dis = a["diseases"]
    if isinstance(dis, dict):
        for k, d in dis.items():
            if v.keys(f"{w}.diseases.{k}", d, ["zh", "en"]):
                v.typ(w, d["zh"], str, "zh")
                v.typ(w, d["en"], str, "en")
                if not d["en"]:
                    v.err(w, f"disease {k!r} has empty en")
    else:
        v.err(w, "diseases must be an object")
        dis = {}
    gl = a["global"]
    gkeys, gexcl, gall, gunl, geff = set(), {}, set(), {}, {}
    if isinstance(gl, list):
        for i, g in enumerate(gl):
            gw = f"{w}.global[{i}]"
            if v.keys(gw, g, ["disease", "level", "effective", "countries", "status"],
                      ["applied_to_all", "basis", "source_url", "source_text", "verified_by", "verified_at", "excluded",
                       "unlisted"]):
                v.typ(w, g["level"], int, "global.level")
                v.pat(w, g["effective"], DATE, "global.effective")
                v.typ(w, g["countries"], int, "global.countries")
                if g["disease"] not in dis:
                    v.err(w, f"global disease {g['disease']!r} missing from diseases")
                gall.add((g["disease"], g["level"]))
                # #62: worldwide scope is declared by CDC and verified by a person, never inferred from a count
                if g.get("status") == "confirmed":
                    for f in ("source_url", "source_text", "verified_by", "verified_at"):
                        if not isinstance(g.get(f), str) or not g.get(f):
                            v.err(gw, f"confirmed global advisory needs {f}")
                    if isinstance(g.get("source_url"), str) and not CDC_URL.match(g["source_url"]):
                        v.err(gw, "source_url must be https on cdc.gov.tw")
                    v.pat(gw, g.get("verified_at", ""), DATE, "verified_at")
                    ex = g.get("excluded", [])
                    if not isinstance(ex, list) or not all(isinstance(c, str) and ISO2.match(c) for c in ex):
                        v.err(gw, "excluded must be a list of ISO alpha-2")
                        ex = []
                    gkeys.add((g["disease"], g["level"]))
                    gexcl[(g["disease"], g["level"])] = set(ex)
                    geff[(g["disease"], g["level"])] = g["effective"]  # the notice version declared (#62)
                elif g.get("status") == "unconfirmed":
                    if not isinstance(g.get("basis"), str) or not g.get("basis"):
                        v.err(gw, "unconfirmed global candidate needs a basis (the evidence it was listed on)")
                else:
                    v.err(gw, f"status must be 'confirmed' or 'unconfirmed', got {g.get('status')!r}")
                # #62 apply_to_unlisted: applied_to_all true <=> a confirmed entry with its list of unlisted places
                if "applied_to_all" in g and not isinstance(g["applied_to_all"], bool):
                    v.err(gw, "applied_to_all must be true or false")
                if g.get("applied_to_all") is True or "unlisted" in g:
                    ul = g.get("unlisted")
                    if g.get("status") != "confirmed" or g.get("applied_to_all") is not True:
                        v.err(gw, "unlisted / applied_to_all true only on a confirmed entry with applied_to_all true")
                    elif not isinstance(ul, list) or not all(isinstance(c, str) and ISO2.match(c) for c in ul):
                        v.err(gw, "applied_to_all needs unlisted: a list of ISO alpha-2")
                    elif ul != sorted(set(ul)):
                        v.err(gw, "unlisted must be sorted and without duplicates")
                    elif "TW" in ul or set(ul) & gexcl.get((g["disease"], g["level"]), set()):
                        v.err(gw, "unlisted must not contain TW or an excluded place")
                    else:
                        gunl[(g["disease"], g["level"])] = set(ul)
    else:
        v.err(w, "global must be a list")
    cs = a["countries"]
    if not isinstance(cs, dict):
        v.err(w, "countries must be an object")
        cs = {}
    if "country_count" in a and (not isinstance(a["country_count"], int) or isinstance(a["country_count"], bool) or a["country_count"] != len(cs)):
        v.err(w, f"country_count {a['country_count']!r} != number of countries {len(cs)}")
    for iso, c in cs.items():
        cw = f"{w}.countries.{iso}"
        if not ISO2.match(iso):
            v.err(cw, "key is not an upper-case ISO alpha-2")
        if not v.keys(cw, c, ["name_zh", "name_en", "max_level", "alerts"]):
            continue
        v.typ(cw, c["name_zh"], str, "name_zh")
        v.typ(cw, c["name_en"], str, "name_en")
        if not c["name_zh"] or not c["name_en"]:
            v.err(cw, "empty country name")
        if not isinstance(c["alerts"], list) or not c["alerts"]:
            v.err(cw, "alerts must be a non-empty list")
            continue
        _alert_items(v, cw, c["alerts"], dis)
        lv = [x.get("level") for x in c["alerts"] if isinstance(x, dict)]
        if lv and c["max_level"] != max(lv):
            v.err(cw, f"max_level {c['max_level']} != max of alerts {max(lv)}")
        for x in c["alerts"]:
            if not isinstance(x, dict):
                continue
            k = (x.get("disease"), x.get("level"))
            # #62: only the national rows of the declared notice version (global[].effective) are worldwide
            # a local row has an area name or an area code (an area CDC did not name, #62 r6)
            local = bool(x.get("area_zh") or x.get("iso_sub"))
            same = x.get("effective") == geff.get(k) and not local
            if k in gkeys and iso not in gexcl.get(k, ()) and same and not x.get("global"):
                v.err(cw, f"global advisory {x.get('disease')!r} must carry global: true")
            if x.get("global") and (k not in gkeys or iso in gexcl.get(k, ())):
                v.err(cw, f"{x.get('disease')!r} level {x.get('level')} carries global: true without a confirmed "
                          "declaration in alerts.json global (#62)")
            elif x.get("global") and local:
                v.err(cw, f"{x.get('disease')!r} level {x.get('level')} for the area "
                          f"{x.get('area_zh') or x.get('iso_sub')!r} carries "
                          "global: true; a sub-national row is never the worldwide notice (#62)")
            elif x.get("global") and not same:
                v.err(cw, f"{x.get('disease')!r} level {x.get('level')} effective {x.get('effective')} carries global: "
                          f"true but the declared worldwide notice is effective {geff.get(k)} (#62)")
            if x.get("unlisted") is True:
                if iso not in gunl.get(k, ()):
                    v.err(cw, f"{x.get('disease')!r} level {x.get('level')} unlisted item without a confirmed global "
                              "entry (applied_to_all true) that lists this place in unlisted (#62)")
                if sum(1 for y in c["alerts"] if isinstance(y, dict) and y.get("disease") == x.get("disease")) > 1:
                    v.err(cw, f"{x.get('disease')!r}: an unlisted item must be the place's only row of that disease")
    for k, ul in gunl.items():
        for iso in sorted(ul):
            c = cs.get(iso) if isinstance(cs.get(iso), dict) else {}
            if not any(isinstance(x, dict) and x.get("unlisted") is True and (x.get("disease"), x.get("level")) == k
                       for x in c.get("alerts") or []):
                v.err(f"{w}.countries.{iso}", f"listed in global unlisted for {k[0]!r} level {k[1]} but has no "
                                              "unlisted item of it (#62)")
    um = a["unmapped"]
    if isinstance(um, list):
        for i, c in enumerate(um):
            cw = f"{w}.unmapped[{i}]"
            if v.keys(cw, c, ["name_zh", "name_en", "max_level", "alerts"]):
                _alert_items(v, cw, c["alerts"], dis, mapped=False)
    else:
        v.err(w, "unmapped must be a list")


def check_epidemics(v: V, e, alerts):
    w = "epidemics.json"
    if not v.keys(w, e, ["generated_at", "window_start", "details_dir", "items", "overviews"]):
        return
    v.pat(w, e["generated_at"], TS, "generated_at")
    if e["details_dir"] != "epidemics/":
        v.err(w, f"details_dir must be 'epidemics/', got {e['details_dir']!r}")
    v.pat(w, e["window_start"], DATE, "window_start")
    items = e["items"]
    if not isinstance(items, list):
        v.err(w, "items must be a list")
        return
    ids, last = set(), None
    per_country: dict[str, int] = {}
    dis = (alerts or {}).get("diseases", {}) if isinstance(alerts, dict) else {}
    req = ["id", "date", "disease_zh", "disease_en", "headline_zh", "headline_en", "summary_zh", "summary_en",
           "countries", "area_zh", "area_en", "url", "ai", "has_full"]
    for i, it in enumerate(items):
        iw = f"{w}.items[{i}]"
        if not v.keys(iw, it, req, ["global"]) or any(k not in it for k in req):
            continue
        for k in req:
            if k in ("countries", "ai", "has_full"):
                continue
            v.typ(iw, it[k], str, k)
        v.typ(iw, it["ai"], bool, "ai")
        v.typ(iw, it["has_full"], bool, "has_full")
        if isinstance(it["url"], str) and it["url"] and not CDC_URL.match(it["url"]):
            v.err(iw, f"url must be https on cdc.gov.tw: {it['url'][:60]!r}")
        v.pat(iw, it["date"], DATE, "date")
        if not it["id"] or it["id"] in ids:
            v.err(iw, f"id {it['id']!r} empty or duplicated")
        ids.add(it["id"])
        if isinstance(it["date"], str):
            if last is not None and it["date"] > last:
                v.err(iw, "items not sorted by date desc")
            last = it["date"]
            if isinstance(e["window_start"], str) and it["date"] < e["window_start"]:
                v.err(iw, f"date {it['date']} is before window_start")
        if not it["headline_en"] or not it["summary_zh"] or not it["summary_en"]:
            v.err(iw, "empty headline/summary")
        if not isinstance(it["countries"], list) or not all(isinstance(c, str) and ISO2.match(c) for c in it["countries"]):
            v.err(iw, f"countries must be a list of upper-case alpha-2: {it['countries']!r}")
        else:
            if it.get("global") and it["countries"]:
                v.err(iw, "global item must have empty countries")
            for c in set(it["countries"]):
                per_country[c] = per_country.get(c, 0) + 1
        if "global" in it and it["global"] is not True:
            v.err(iw, "global, when present, must be true")
        if dis:
            from .common import split_diseases
            for d in split_diseases(it["disease_zh"]):
                if d not in dis:
                    v.err(iw, f"disease {d!r} missing from alerts.diseases")
                    break
    ov = e["overviews"]
    if not isinstance(ov, dict):
        v.err(w, "overviews must be an object")
        return
    for iso, o in ov.items():
        ow = f"{w}.overviews.{iso}"
        if not ISO2.match(iso):
            v.err(ow, "key is not an upper-case ISO alpha-2")
        if v.keys(ow, o, ["zh", "en", "items", "updated"], ["ai", "pending", "held"]):
            # pending (#55): an AI overview exists but was made from items or translations that changed since;
            # the exporter publishes the fallback text instead, never the old AI text
            if "pending" in o and (o["pending"] is not True or o.get("ai") is not False):
                v.err(ow, "pending must be true and only on a non-AI (fallback) overview")
            # held (#53): the AI overview is current but its figures failed the fact check; also a fallback
            if "held" in o and (o["held"] is not True or o.get("pending") is not True):
                v.err(ow, "held must be true and only with pending: true")
            v.typ(ow, o["zh"], str, "zh")
            v.typ(ow, o["en"], str, "en")
            v.typ(ow, o["items"], int, "items")
            v.pat(ow, o["updated"], DATE, "updated")
            if not o["zh"] or not o["en"]:
                v.err(ow, "empty overview text")
            if per_country.get(iso, 0) != o["items"]:
                v.err(ow, f"items={o['items']} but {per_country.get(iso, 0)} items reference this country")
    for iso in per_country:
        if iso not in ov:
            v.err(w, f"country {iso} has items but no overview")


def check_excerpt(v: V, where: str, val: dict) -> None:
    """A country excerpt of a multi-country notice (#58): {"zh": [segments], "en": [segments]}, every segment a verbatim,
    non-empty slice of the entry's own official Chinese text / stored translation (never rewritten), zh not empty."""
    ex = val.get("excerpt")
    if not v.keys(where + ".excerpt", ex, ["zh", "en"]) or any(k not in ex for k in ("zh", "en")):
        return
    for lang in ("zh", "en"):
        segs = ex[lang]
        src = val.get(lang) if isinstance(val.get(lang), str) else ""
        if not isinstance(segs, list) or not all(isinstance(x, str) and x.strip() for x in segs):
            v.err(where, f"excerpt.{lang} must be a list of non-empty strings")
            continue
        for x in segs:
            if x not in src:
                v.err(where, f"excerpt.{lang} segment is not in the {lang} text: {x[:24]!r}")
    if isinstance(ex["zh"], list) and not ex["zh"]:
        v.err(where, "excerpt.zh is empty")


def check_epidemic_details(v: V, d: Path, e):
    """epidemics/<KEY>.json files must agree with epidemics.json (ids, has_full, per-country placement)."""
    w = "epidemics/"
    items = e.get("items") if isinstance(e, dict) else None
    if not isinstance(items, list):
        return
    if not d.is_dir():
        if items:
            v.err(w, "directory is missing")
        return
    files: dict[str, dict] = {}
    for p in sorted(d.iterdir()):
        if not p.is_file() or not DETAIL_FILE.match(p.name):
            v.err(w + p.name, "file name must match <ISO2>.json or _global.json")
            continue
        try:
            body = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError) as ex:
            v.err(w + p.name, f"cannot read/parse: {ex}")
            continue
        if not isinstance(body, dict):
            v.err(w + p.name, "expected object")
            continue
        files[p.stem] = body
        for iid, val in body.items():
            if v.keys(f"{w}{p.name}.{iid}", val, ["zh", "en"], ["excerpt"]):
                v.typ(f"{w}{p.name}", val.get("zh"), str, f"{iid}.zh")
                v.typ(f"{w}{p.name}", val.get("en"), str, f"{iid}.en")
                if "excerpt" in val:
                    check_excerpt(v, f"{w}{p.name}.{iid}", val)
    ids = {it.get("id") for it in items if isinstance(it, dict)}
    for key, body in files.items():
        for iid in body:
            if iid not in ids:
                v.err(f"{w}{key}.json", f"id {iid!r} is not in epidemics.json items")
    for it in items:
        if not isinstance(it, dict) or it.get("has_full") is not True or not isinstance(it.get("countries"), list):
            continue
        for key in (it["countries"] or ["_global"]):
            if it.get("id") not in files.get(key, {}):
                v.err(f"{w}{key}.json", f"missing full text for item {it.get('id')!r}")


def check_flights(v: V, f):
    w = "flights.json"
    if not v.keys(w, f, ["date", "fetched_at", "source", "hub", "routes", "totals"], ["hubs"]):
        return
    v.pat(w, f["date"], DATE, "date")
    v.pat(w, f["fetched_at"], TS, "fetched_at")
    v.typ(w, f["source"], str, "source")
    if v.keys(w + ".hub", f["hub"], ["iata", "name_en", "name_zh", "lat", "lon"]):
        h = f["hub"]
        if h["iata"] != "TPE":
            v.err(w, "hub.iata must be TPE")
        v.typ(w, h["lat"], (int, float), "hub.lat")
        v.typ(w, h["lon"], (int, float), "hub.lon")
    _check_routes(v, w, f["routes"], f["totals"])
    hubs = f.get("hubs")
    if hubs is None:
        return
    if not isinstance(hubs, dict):
        v.err(w, "hubs must be an object")
        return
    for code, hb in hubs.items():
        hw = f"{w}.hubs.{code}"
        if code not in ("TSA", "RMQ", "TNN", "KHH"):
            v.err(hw, "unknown hub")
        if not v.keys(hw, hb, ["hub", "date", "routes", "totals"], ["fetched_at", "source"]):
            continue
        v.pat(hw, hb["date"], DATE, "date")
        if v.keys(hw + ".hub", hb["hub"], ["iata", "name_zh", "name_en", "short_zh", "short_en", "lat", "lon", "site"]):
            if hb["hub"]["iata"] != code:
                v.err(hw, "hub.iata must match its key")
            v.typ(hw, hb["hub"]["lat"], (int, float), "hub.lat")
            v.typ(hw, hb["hub"]["lon"], (int, float), "hub.lon")
            if not str(hb["hub"]["site"]).startswith("https://"):
                v.err(hw, "hub.site must be https")
        _check_routes(v, hw, hb["routes"], hb["totals"])


def _check_routes(v: V, w: str, routes, t):
    if not isinstance(routes, list):
        v.err(w, "routes must be a list")
        return
    seen, dep, arr = set(), 0, 0
    for i, r in enumerate(routes):
        rw = f"{w}.routes[{i}]"
        if not v.keys(rw, r, ["iata", "city_en", "city_zh", "country", "lat", "lon", "departures", "arrivals", "airlines"]):
            continue
        v.pat(rw, r["iata"], IATA, "iata")
        if r["iata"] in seen:
            v.err(rw, f"duplicate iata {r['iata']}")
        seen.add(r["iata"])
        for k in ("city_en", "city_zh", "country"):
            v.typ(rw, r[k], str, k)
        if isinstance(r["country"], str) and r["country"] and not ISO2.match(r["country"]):
            v.err(rw, f"country {r['country']!r} is not alpha-2")
        v.typ(rw, r["lat"], (int, float), "lat")
        v.typ(rw, r["lon"], (int, float), "lon")
        if isinstance(r["lat"], (int, float)) and not -90 <= r["lat"] <= 90:
            v.err(rw, "lat out of range")
        if isinstance(r["lon"], (int, float)) and not -180 <= r["lon"] <= 180:
            v.err(rw, "lon out of range")
        for k in ("departures", "arrivals"):
            if v.typ(rw, r[k], int, k) and r[k] < 0:
                v.err(rw, f"negative {k}")
        if not isinstance(r["airlines"], list) or not all(isinstance(x, str) for x in r["airlines"]):
            v.err(rw, "airlines must be a list of strings")
        if isinstance(r["departures"], int) and isinstance(r["arrivals"], int):
            dep += r["departures"]
            arr += r["arrivals"]
    if v.keys(w + ".totals", t, ["departures", "arrivals", "destinations"], ["unmatched"]):
        if t["departures"] != dep or t["arrivals"] != arr or t["destinations"] != len(routes):
            v.err(w, f"totals {t} do not match routes ({dep}/{arr}/{len(routes)})")


def _ts(v, where=None):
    """datetime of an arrivals.json time string, or None when malformed or not a real moment (isotime: fromisoformat
    would read 24:00 as the next day, #46 r7)."""
    if not isinstance(v, str) or not TS_ARR.match(v):
        return None
    return isotime.parse(v)


ARR_REFRESH_MAX = 180  # minutes; web/js/arrivals.js REFRESH_MAX_MIN, scripts/mirror/safetravel-sync.sh ARR_REFRESH_MAX


def check_arrivals(v: V, a):
    w = "arrivals.json"
    top = ["generated_at", "source", "endpoint", "tdx_updated", "window", "refresh_minutes", "quota", "airports", "flights"]
    if not v.keys(w, a, top) or any(k not in a for k in top):
        return
    v.pat(w, a["generated_at"], TS_ARR, "generated_at")
    if a["tdx_updated"] is not None:
        v.pat(w, a["tdx_updated"], TS_ARR, "tdx_updated")
    if a["source"] not in ("tdx", "tdx-anon"):
        v.err(w, f"source {a['source']!r} not in tdx | tdx-anon")
    v.typ(w, a["endpoint"], str, "endpoint")
    win = a["window"]
    if v.keys(w + ".window", win, ["from", "to"]):
        v.pat(w, win["from"], TS_ARR, "window.from")
        v.pat(w, win["to"], TS_ARR, "window.to")
        lo, hi, gen = _ts(win["from"]), _ts(win["to"]), _ts(a["generated_at"])
        if lo and hi and lo >= hi:
            v.err(w, "window.from must be before window.to")
        elif lo and hi and (hi - lo).total_seconds() > 86400:
            v.err(w, "window longer than 24 h")
        elif lo and hi and gen and not lo <= gen <= hi:
            # a fresh generated_at around yesterday's flights (#49 r6: the mirror refuses it too)
            v.err(w, "window does not contain generated_at")
    if v.keys(w + ".refresh_minutes", a["refresh_minutes"], ["day", "night"], ["night_until"]):
        for k in ("day", "night"):
            if (k in a["refresh_minutes"] and v.typ(w, a["refresh_minutes"][k], int, f"refresh_minutes.{k}")
                    and not 1 <= a["refresh_minutes"][k] <= ARR_REFRESH_MAX):
                # a larger interval would keep an old snapshot "fresh" on the board for days (#49)
                v.err(w, f"refresh_minutes.{k} must be 1-{ARR_REFRESH_MAX} minutes")
        nu = a["refresh_minutes"].get("night_until", 5)  # Taipei hour the night cadence ends (#42)
        if v.typ(w, nu, int, "refresh_minutes.night_until") and not 0 <= nu <= 23:
            v.err(w, "refresh_minutes.night_until must be an hour 0-23")
    q = a["quota"]
    if v.keys(w + ".quota", q, ["month", "calls_month", "cap_month", "day", "calls_day"]):
        v.pat(w, q["month"], re.compile(r"^\d{4}-\d{2}$"), "quota.month")
        v.pat(w, q["day"], DATE, "quota.day")
        ok = [v.typ(w, q[k], int, f"quota.{k}") for k in ("calls_month", "cap_month", "calls_day")]
        if all(ok):
            if min(q["calls_month"], q["cap_month"], q["calls_day"]) < 0:
                v.err(w, "quota counters must not be negative")
            if q["calls_day"] > q["calls_month"]:
                v.err(w, "quota.calls_day exceeds quota.calls_month")
        if isinstance(q["day"], str) and isinstance(q["month"], str) and not q["day"].startswith(q["month"]):
            v.err(w, "quota.day is not inside quota.month")
    airports = a["airports"]
    if not isinstance(airports, dict):
        v.err(w, "airports must be an object")
        airports = {}
    elif "TPE" not in airports:  # pipeline/arrivals.py always lists TPE, the board's default airport (#49 r6)
        v.err(w, "airports does not list TPE")
    counts: dict[str, int] = {}
    for iata, ap in airports.items():
        aw = f"{w}.airports.{iata}"
        if not IATA.match(iata):
            v.err(aw, "key is not an IATA code")
        if not v.keys(aw, ap, ["name_zh", "name_en", "lat", "lon", "flights", "checkpoints"]):
            continue
        for k in ("name_zh", "name_en"):
            if v.typ(aw, ap[k], str, k) and not ap[k]:
                v.err(aw, f"empty {k}")
        for k in ("lat", "lon"):
            if ap[k] is not None:
                v.typ(aw, ap[k], (int, float), k)
        if v.typ(aw, ap["flights"], int, "flights") and ap["flights"] < 0:
            v.err(aw, "negative flights")
        cps = ap["checkpoints"]
        if not isinstance(cps, list):
            v.err(aw, "checkpoints must be a list")
        else:
            for j, c in enumerate(cps):
                if v.keys(f"{aw}.checkpoints[{j}]", c, ["id", "terminal"]):
                    if c["id"] not in ("A", "B", "C", "D"):
                        v.err(aw, f"checkpoint id {c['id']!r} not in A-D")
                    v.typ(aw, c["terminal"], str, "checkpoint terminal")
    fl = a["flights"]
    if not isinstance(fl, list):
        v.err(w, "flights must be a list")
        return
    req = ["id", "airport", "flight", "airline", "codeshares", "from", "from_zh", "from_en", "country", "lat", "lon",
           "terminal", "gate", "checkpoint", "apron", "scheduled", "estimated", "actual", "status", "status_zh",
           "status_en", "aircraft"]
    ids, last = set(), None
    for i, f in enumerate(fl):
        fw = f"{w}.flights[{i}]"
        if not v.keys(fw, f, req, ["carousel"]) or any(k not in f for k in req):
            continue
        if "carousel" in f and not (isinstance(f["carousel"], str) and re.fullmatch(r"[0-9A-Z-]{0,4}", f["carousel"])):
            v.err(fw, f"carousel {str(f['carousel'])[:12]!r}: short code like '04' or ''")
        for k in ("id", "airport", "flight", "airline", "from", "from_zh", "from_en", "country", "terminal", "gate",
                  "apron", "status_zh", "status_en", "aircraft"):
            v.typ(fw, f[k], str, k)
        if not isinstance(f["codeshares"], list) or not all(isinstance(x, str) for x in f["codeshares"]):
            v.err(fw, "codeshares must be a list of strings")
        elif f["codeshares"] != sorted(f["codeshares"]):
            v.err(fw, "codeshares not sorted")
        if f["id"] in ids:
            v.err(fw, f"duplicate id {f['id']!r}")
        ids.add(f["id"])
        if f["airport"] not in airports:
            v.err(fw, f"airport {f['airport']!r} missing from airports")
        else:
            counts[f["airport"]] = counts.get(f["airport"], 0) + 1
        v.pat(fw, f["from"], IATA, "from")
        if not f["flight"]:
            v.err(fw, "empty flight")
        if isinstance(f["country"], str) and f["country"] and not re.fullmatch(r"[A-Z]{2}", f["country"]):
            v.err(fw, f"country {f['country']!r} is not alpha-2")
        if f["country"] == "TW":
            v.err(fw, "domestic origin (country TW) must not be listed")
        for k, lim in (("lat", 90), ("lon", 180)):
            if f[k] is not None and v.typ(fw, f[k], (int, float), k) and not -lim <= f[k] <= lim:
                v.err(fw, f"{k} out of range")
        if f["checkpoint"] is not None and f["checkpoint"] not in ("A", "B", "C", "D"):
            v.err(fw, f"checkpoint {f['checkpoint']!r} not in A-D | null")
        if f["status"] not in ARR_STATUS:
            v.err(fw, f"status {f['status']!r} not in {'|'.join(ARR_STATUS)}")
        v.pat(fw, f["scheduled"], TS_ARR, "scheduled")
        for k in ("estimated", "actual"):
            if f[k] is not None:
                v.pat(fw, f[k], TS_ARR, k)
        best = _ts(f["scheduled"]) if f["status"] == "cancelled" else (_ts(f["actual"]) or _ts(f["estimated"]) or _ts(f["scheduled"]))
        if best is None:
            continue
        if last is not None and best < last:
            v.err(fw, "flights not sorted by best time ascending")
        last = best
        lo, hi = _ts(win.get("from")) if isinstance(win, dict) else None, _ts(win.get("to")) if isinstance(win, dict) else None
        if lo and hi and not lo <= best <= hi:
            v.err(fw, "best time is outside window")
    for iata, ap in airports.items():
        if isinstance(ap, dict) and ap.get("flights") != counts.get(iata, 0):
            v.err(f"{w}.airports.{iata}", f"flights={ap.get('flights')} but {counts.get(iata, 0)} listed")


def check_watch(v: V, w, today: str | None = None):
    """web/data/watch.json (outbreak route watch), optional. today: YYYY-MM-DD (Asia/Taipei), default common.today()."""
    latest = today  # the latest day reviewed_on may carry
    if today is None:
        from .common import record_day, today as _today
        today, latest = _today().isoformat(), record_day().isoformat()
    if not v.keys("watch.json", w, ["sets"]):
        return
    if not isinstance(w["sets"], list):
        v.err("watch.json", "sets should be a list")
        return
    for i, s in enumerate(w["sets"]):
        where = f"watch.json.sets[{i}]"
        if not v.keys(where, s, ["id", "hub", "routes", "totals", "as_of", "title_zh", "title_en", "reason_zh", "reason_en",
                                  "source_zh", "source_en", "hub_zh", "hub_en"],
                      ["source_url", "outbreak_source_zh", "outbreak_source_en", "outbreak_url", "outbreak_as_of", "review_by",
                       "status", "owner_zh", "owner_en", "reviewed_by", "reviewed_on"]):
            continue
        for k in ("source_url", "outbreak_url"):
            if k in s and not str(s[k]).startswith("https://"):
                v.err(where, f"{k} must be an https:// URL")
        for k in ("outbreak_as_of", "review_by", "reviewed_on"):  # YYYY-MM-DD or "" (not given)
            if s.get(k):
                v.pat(where, s[k], DATE, k)
        # #51: confirmation level + review. Only "confirmed" AND reviewed (named reviewer + review day, not in the future,
        # not after review_by) is drawn as current; anything else is listed but never drawn (the page decides by date).
        sid = s.get("id")
        st = s.get("status")
        if st is None:
            v.warn(where, f"watch {sid!r} has no status: the map treats it as unconfirmed and does not draw it")
        elif st not in ("confirmed", "unconfirmed", "historical"):
            v.err(where, f"status {st!r} must be confirmed, unconfirmed or historical")
        ro = str(s.get("reviewed_on") or "")
        rby = str(s.get("reviewed_by") or "").strip()
        if DATE.fullmatch(ro):
            if ro > latest:
                v.err(where, f"reviewed_on {ro} is in the future")
            if DATE.fullmatch(str(s.get("review_by") or "")) and ro > s["review_by"]:
                v.err(where, f"reviewed_on {ro} is after review_by {s['review_by']}")
            if not rby:
                v.err(where, "reviewed_on is set but reviewed_by (who reviewed it) is empty")
        elif rby:
            v.err(where, "reviewed_by is set but reviewed_on (when) is missing")
        if st == "confirmed" and not (rby and ro):
            v.warn(where, f"watch {sid!r} is confirmed but not reviewed (reviewed_by + reviewed_on in data/manual/watch/): "
                          "the map does not draw it until someone reviews it")
        if st == "confirmed" and not s.get("outbreak_url"):
            v.err(where, "a confirmed outbreak needs outbreak_url (the public-health source that confirms it)")
        if not str(s.get("owner_zh") or "").strip():
            v.warn(where, f"watch {sid!r} has no owner (owner_zh / owner_en): name who keeps it up to date")
        # past review_by (or none): the page stops drawing the network and shows "needs review" (#51)
        rb = str(s.get("review_by") or "")
        if not rb:
            v.warn(where, f"watch {s.get('id')!r} has no review_by: the map will not draw it (needs review)")
        elif DATE.fullmatch(rb) and rb < today:
            v.warn(where, f"watch {s.get('id')!r} review_by {rb} has passed: re-check the outbreak source and extend "
                          "review_by in data/manual/watch/, or retire the set; the map no longer draws it")
        h = s["hub"]
        if v.keys(where + ".hub", h, ["iata", "country", "lat", "lon"]):
            v.pat(where + ".hub", h["iata"], IATA, "iata")
            v.typ(where + ".hub", h["lat"], (int, float), "lat")
            v.typ(where + ".hub", h["lon"], (int, float), "lon")
        routes = s["routes"] if isinstance(s["routes"], list) else []
        for j, r in enumerate(routes):
            rw = f"{where}.routes[{j}]"
            if not v.keys(rw, r, ["iata", "city_en", "city_zh", "country", "lat", "lon", "monthly"], ["note_zh", "note_en"]):
                continue
            v.pat(rw, r["iata"], IATA, "iata")
            if r["country"]:
                v.pat(rw, r["country"], ISO2, "country")
            v.typ(rw, r["lat"], (int, float), "lat")
            v.typ(rw, r["lon"], (int, float), "lon")
            if r["monthly"] is not None:  # null: the source lists the route without a frequency (not the same as 0)
                v.typ(rw, r["monthly"], int, "monthly")
                if isinstance(r["monthly"], int) and r["monthly"] < 0:
                    v.err(rw, "monthly must not be negative")
        t = s["totals"]
        known = [r for r in routes if isinstance(r, dict) and isinstance(r.get("monthly"), int)]
        if isinstance(t, dict) and (t.get("destinations") != len(routes) or t.get("monthly") != sum(r["monthly"] for r in known)
                                    or t.get("monthly_unknown", 0) != sum(1 for r in routes if isinstance(r, dict) and r.get("monthly") is None)):
            v.err(where, "totals do not match routes")


WEATHER_ICONS = {"sun", "partly", "cloud", "overcast", "rain", "showers", "thunder", "snow", "sleet", "fog"}


def check_weather(v: V, w):
    """web/data/weather.json (CWA world-city forecast, docs/DATA_CONTRACT.md#weatherjson), optional."""
    if not v.keys("weather.json", w, ["generated_at", "source", "regions", "days", "cities", "unmapped"]):
        return
    v.pat("weather.json", w["generated_at"], TS, "generated_at")
    if v.keys("weather.json.source", w["source"], ["dataset", "url", "issued", "fetched_at", "ok"]):
        if not str(w["source"]["url"]).startswith("https://opendata.cwa.gov.tw/"):
            v.err("weather.json.source", "url must point to opendata.cwa.gov.tw")
    region_ids = set()
    for i, r in enumerate(w["regions"] or []):
        if v.keys(f"weather.json.regions[{i}]", r, ["id", "zh", "en"]):
            region_ids.add(r["id"])
    for d in w["days"] or []:
        v.pat("weather.json.days", d, DATE, "day")
    if not isinstance(w["cities"], list) or not w["cities"]:
        v.err("weather.json.cities", "expected a non-empty list")
        return
    for i, c in enumerate(w["cities"]):
        where = f"weather.json.cities[{i}]"
        if not v.keys(where, c, ["id", "name_zh", "name_en", "iso", "region", "lat", "lon", "days"]):
            continue
        if not c["name_zh"]:
            v.err(where, "empty name_zh")
        if c["iso"] is not None:
            v.pat(where, c["iso"], ISO2, "iso")
        if c["region"] not in region_ids:
            v.err(where, f"unknown region {c['region']!r}")
        for j, d in enumerate(c["days"] or []):
            dw = f"{where}.days[{j}]"
            if not v.keys(dw, d, ["date", "wx_zh", "wx_en", "code", "icon", "max", "min"]):
                continue
            v.pat(dw, d["date"], DATE, "date")
            if d["icon"] not in WEATHER_ICONS:
                v.err(dw, f"unknown icon {d['icon']!r}")
            for k in ("max", "min"):
                if d[k] is not None and (not isinstance(d[k], int) or isinstance(d[k], bool) or not -90 <= d[k] <= 60):
                    v.err(dw, f"{k} must be an int in -90..60 or null")
            if isinstance(d["max"], int) and isinstance(d["min"], int) and d["max"] < d["min"]:
                v.err(dw, "max below min")


MAC_PLACES = ("CN", "HK", "MO")


def check_warnings(v: V, w):
    """web/data/warnings.json (MOFA/MAC travel warnings, docs/WARNINGS.md), optional."""
    if not v.keys("warnings.json", w, ["generated_at", "sources", "levels", "regions", "countries", "unmapped", "changes"]):
        return
    lv_ok = lambda x: x is None or (isinstance(x, int) and not isinstance(x, bool) and 0 <= x <= 4)
    for iso, c in (w["countries"] or {}).items():
        where = f"warnings.json.countries.{iso}"
        v.pat(where, iso, ISO2, "country key")
        if not v.keys(where, c, ["source", "region", "name_zh", "name_en", "level", "max_level", "date", "id", "url",
                                 "summary_zh", "areas"], ["confirmed", "summary_en"]):
            continue
        if c["source"] not in ("mofa", "mac"):
            v.err(where, f"source {c['source']!r}")
        if not lv_ok(c["level"]) or not lv_ok(c["max_level"]):
            v.err(where, f"level {c['level']!r} / max_level {c['max_level']!r} out of range")
        elif c["level"] is not None and c["max_level"] is not None and c["level"] > c["max_level"]:
            v.err(where, "level above max_level")
        if c["url"] and not re.match(r"^https://www\.(boca|mac)\.gov\.tw/", c["url"]):
            v.err(where, "url must point to boca.gov.tw or mac.gov.tw")
        for j, a in enumerate(c["areas"] if isinstance(c["areas"], list) else []):
            aw = f"{where}.areas[{j}]"
            if v.keys(aw, a, ["area_zh", "area_en", "level", "date", "id", "url", "summary_zh"], ["summary_en"]) and not lv_ok(a["level"]):
                v.err(aw, f"level {a['level']!r} out of range")
    # CN / HK / MO are rated by the Mainland Affairs Council only (a hand-kept list of exactly these, pipeline/mofa.py).
    # A publish without one of them, or with one under another source, leaves it with no rating the pages can show
    # (they say "cannot be determined", never MOFA's "none"): stop it here.
    countries = w["countries"] if isinstance(w["countries"], dict) else {}
    for iso in MAC_PLACES:
        c = countries.get(iso)
        if not isinstance(c, dict) or c.get("source") != "mac":
            v.err("warnings.json", f"countries.{iso} must be the Mainland Affairs Council entry (source 'mac')")
    for iso, c in countries.items():
        if isinstance(c, dict) and c.get("source") == "mac" and iso not in MAC_PLACES:
            v.err(f"warnings.json.countries.{iso}", "source 'mac' is only for CN, HK and MO")
    ch = w["changes"]
    if v.keys("warnings.json.changes", ch, ["mofa", "cdc"]):
        for k in ("mofa", "cdc"):
            for j, x in enumerate(ch[k] if isinstance(ch[k], list) else []):
                if not (isinstance(x, dict) and DATE.match(str(x.get("date", ""))) and lv_ok(x.get("from")) and lv_ok(x.get("to"))):
                    v.err(f"warnings.json.changes.{k}[{j}]", "bad change entry")


def check_epidemics_recent(v: V, doc, epid) -> None:
    """epidemics-recent.json: a recent slice of epidemics.json (same items, dates on or after `since`)."""
    w = "epidemics-recent.json"
    if not v.keys(w, doc, ["generated_at", "days", "since", "details_dir", "items"]):
        return
    v.pat(w, doc["since"], DATE, "since")
    if not isinstance(doc["items"], list):
        v.err(w, "items must be a list")
        return
    full = {it.get("id"): it for it in (epid or {}).get("items", []) if isinstance(it, dict)} if isinstance(epid, dict) else {}
    for i, it in enumerate(doc["items"]):
        iw = f"{w}.items[{i}]"
        if not isinstance(it, dict):
            v.err(iw, "expected object")
            continue
        if full and full.get(it.get("id")) != it:
            v.err(iw, f"id {str(it.get('id'))[:24]!r} differs from (or is missing in) epidemics.json")
        if str(it.get("date", "")) < str(doc["since"]):
            v.err(iw, f"date {it.get('date')!r} is before since {doc['since']!r}")


def check_places(v: V, doc) -> None:
    """web/data/places.json: [{code: IATA or "", iso, zh, en, alias?: [names]}] for the search boxes."""
    w = "places.json"
    if not v.keys(w, doc, ["version", "generated_at", "places"]) or not isinstance(doc.get("places"), list):
        v.err(w, "places must be a list")
        return
    for i, p in enumerate(doc["places"]):
        pw = f"{w}.places[{i}]"
        if not v.keys(pw, p, ["code", "iso", "zh", "en"], ["alias"]) or any(k not in p for k in ("code", "iso", "zh", "en")):
            continue
        al = p.get("alias", [])
        if not (isinstance(al, list) and len(al) <= 24 and all(isinstance(a, str) and 0 < len(a.strip()) <= 40 for a in al)):
            v.err(pw, "alias must be a list of up to 24 non-empty names")
        elif any(re.search(r"<\s*/?\s*[a-zA-Z]", a) for a in al):
            v.err(pw, "alias looks like HTML")
        if not (p["code"] == "" or re.fullmatch(r"[A-Z]{3}", str(p["code"]))):
            v.err(pw, f"code {str(p['code'])[:8]!r} must be an IATA code or ''")
        if not ISO2.match(str(p["iso"])):
            v.err(pw, f"iso {str(p['iso'])[:8]!r}")
        if not (isinstance(p["zh"], str) and p["zh"].strip()) or not isinstance(p["en"], str):
            v.err(pw, "zh must be a non-empty string, en a string")
        elif re.search(r"<\s*/?\s*[a-zA-Z]", p["zh"] + p["en"]):
            v.err(pw, "looks like HTML")


TM_DIS = ("vector", "food", "contact", "other")
TM_ADV = ("bites", "food", "animals", "water", "other")
TM_GROUPS = ("infants", "pregnancy", "chronic", "immuno", "longstay", "aid")
TM_SECTIONS = ("before", "vaccines", "diseases", "during", "after")
HOURS = re.compile(r"^[01]{3}$")


def _tm_block(v: V, where: str, b, n_terms: int, vaccines: dict, top: bool) -> None:
    opt = ("subs", "page") if top else ()
    if not v.keys(where, b, ["zh", "en", "vax", "dis", "adv"], opt):
        return
    for k in ("zh", "en"):
        if not isinstance(b[k], str) or not b[k]:
            v.err(where, f"{k} should be a non-empty string")
    if not isinstance(b["vax"], list) or any(x not in vaccines for x in b["vax"]):
        v.err(where, "vax should list keys of vaccines")
    for key, allowed in (("dis", TM_DIS), ("adv", TM_ADV)):
        m = b[key]
        if not isinstance(m, dict):
            v.err(where, f"{key} should be an object")
            continue
        for g, ids in m.items():
            if g not in allowed:
                v.err(where, f"{key} group {g!r} is not one of {allowed}")
            if not isinstance(ids, list) or not all(isinstance(i, int) and not isinstance(i, bool) and 0 <= i < n_terms for i in ids):
                v.err(where, f"{key}.{g} should list indexes into terms")
    if top and "page" in b:
        v.pat(where, b["page"], DATE, "page")
    for i, sb in enumerate(b.get("subs", []) if top else []):
        _tm_block(v, f"{where}.subs[{i}]", sb, n_terms, vaccines, False)


def check_travelmed(v: V, doc) -> None:
    """travelmed.json (pipeline/travelmed.py, docs/TRAVELMED.md)."""
    w = "travelmed.json"
    if not v.keys(w, doc, ["generated_at", "updated", "sha", "sources", "terms", "vaccines", "countries", "unmapped",
                           "cities", "clinics"]):
        return
    v.pat(w, doc["generated_at"], TS, "generated_at")
    v.pat(w, doc["updated"], DATE, "updated")
    terms = doc["terms"]
    if not isinstance(terms, list) or not terms:
        v.err(w, "terms should be a non-empty list")
        terms = []
    for i, t in enumerate(terms):
        if v.keys(f"{w}.terms[{i}]", t, ["zh", "en"], ["base"]):
            if not all(isinstance(t.get(k), str) and t.get(k) for k in ("zh", "en")):
                v.err(f"{w}.terms[{i}]", "zh/en should be non-empty strings")
    vac = doc["vaccines"] if isinstance(doc["vaccines"], dict) else {}
    for k, x in vac.items():
        if v.keys(f"{w}.vaccines[{k}]", x, ["zh", "en", "for"]):
            if x["zh"] != k or not isinstance(x["en"], str) or not isinstance(x["for"], list):
                v.err(f"{w}.vaccines[{k}]", "zh must equal the key; en a string; for a list")
    cs = doc["countries"]
    if not isinstance(cs, dict) or len(cs) < 150:
        v.err(w, "countries should hold at least 150 destinations")
        cs = {}
    for iso, b in cs.items():
        if not ISO2.match(iso):
            v.err(w, f"country key {iso!r} is not ISO alpha-2")
        _tm_block(v, f"{w}.countries[{iso}]", b, len(terms), vac, True)
    cities = {c.get("zh") for c in doc["cities"] if isinstance(c, dict)} if isinstance(doc["cities"], list) else set()
    cl = doc["clinics"]
    if not isinstance(cl, list) or len(cl) < 10:
        v.err(w, "clinics should list at least 10 clinics")
        cl = []
    ids = set()
    for i, c in enumerate(cl):
        cw = f"{w}.clinics[{i}]"
        if not v.keys(cw, c, ["id", "name", "name_en", "city", "zip", "addr", "lat", "lon", "dept", "dept_en", "tel", "url",
                               "since", "mpox", "hours"]):
            continue
        if not re.fullmatch(r"\d{6,12}", str(c["id"])) or c["id"] in ids:
            v.err(cw, f"id {c['id']!r} should be a unique medical institution code")
        ids.add(c["id"])
        if c["city"] not in cities:
            v.err(cw, f"city {c['city']!r} is missing from cities")
        for k in ("lat", "lon"):
            if c[k] is not None and not (isinstance(c[k], (int, float)) and -180 <= c[k] <= 180):
                v.err(cw, f"{k} out of range")
        if c["url"] and not re.match(r"^https?://", c["url"]):
            v.err(cw, "url must be http(s)")
        if c["since"]:
            v.pat(cw, c["since"], DATE, "since")
        v.typ(cw, c["mpox"], bool, "mpox")
        if c["hours"] is not None and (not isinstance(c["hours"], list) or len(c["hours"]) != 7
                                        or not all(isinstance(x, str) and HOURS.match(x) for x in c["hours"])):
            v.err(cw, "hours should be 7 strings of three 0/1 flags (Mon..Sun x morning/afternoon/evening)")


def _tm_lines(v: V, where: str, lines) -> None:
    if not isinstance(lines, list):
        v.err(where, "should be a list of lines")
        return
    for i, ln in enumerate(lines):
        lw = f"{where}[{i}]"
        if not v.keys(lw, ln, ["t"], ["d", "h", "k", "g", "e", "ke"]):
            continue
        if not isinstance(ln["t"], str) or not ln["t"] or "<" in ln["t"] and re.search(r"<\s*/?\s*[a-zA-Z]", ln["t"]):
            v.err(lw, "t should be plain non-empty text")
        for k in ("e", "ke"):  # English (data/manual/travelmed_lines_en.json): plain text, no Chinese left in it
            if k in ln and (not isinstance(ln[k], str) or not ln[k].strip() or re.search(r"<\s*/?\s*[a-zA-Z]", ln[k])
                            or re.search(r"[\u3400-\u9fff\uff01-\uff60\u3000-\u303f]", ln[k])):
                v.err(lw, f"{k} should be plain English text")
        if "ke" in ln and "k" not in ln:
            v.err(lw, "ke without k")
        if "g" in ln and ln["g"] not in TM_GROUPS:
            v.err(lw, f"g {ln['g']!r} is not one of {TM_GROUPS}")
        if "d" in ln and ln["d"] not in (1, 2, 3, 4):
            v.err(lw, "d should be 1..4")


def _tm_page(v: V, where: str, page) -> None:
    if not v.keys(where, page, ["sections", "vaccines", "hotline"]):
        return
    if not isinstance(page["sections"], dict):
        v.err(where, "sections should be an object")
    else:
        for k, lines in page["sections"].items():
            if k not in TM_SECTIONS:
                v.err(where, f"section {k!r} is not one of {TM_SECTIONS}")
            _tm_lines(v, f"{where}.sections.{k}", lines)
    for i, vx in enumerate(page["vaccines"] if isinstance(page["vaccines"], list) else []):
        if v.keys(f"{where}.vaccines[{i}]", vx, ["name", "lines"]):
            _tm_lines(v, f"{where}.vaccines[{i}].lines", vx["lines"])
    hl = page["hotline"]
    if not isinstance(hl, list):
        v.err(where, "hotline should be a list")
    else:
        for i, x in enumerate(hl):
            if v.keys(f"{where}.hotline[{i}]", x, ["where", "tel"], ["we"]):
                if not isinstance(x["where"], str) or not re.fullmatch(r"\+?[\d\-()]{6,30}", str(x["tel"])):
                    v.err(f"{where}.hotline[{i}]", "where should be a string, tel a phone number")


def check_travelmed_details(v: V, d: Path, doc) -> None:
    cs = doc.get("countries", {}) if isinstance(doc, dict) else {}
    if not d.is_dir():
        return
    for p in sorted(d.glob("*.json")):
        w = f"travelmed/{p.name}"
        iso = p.stem
        if not ISO2.match(iso) or iso not in cs:
            v.err(w, "file name must be <ISO2>.json of a country in travelmed.json")
            continue
        try:
            det = json.loads(p.read_text(encoding="utf-8"))
        except ValueError as e:
            v.err(w, f"cannot parse: {e}")
            continue
        if not v.keys(w, det, ["iso", "cid", "zh", "en", "checked", "url", "page", "subs"]):
            continue
        if det["iso"] != iso:
            v.err(w, "iso differs from the file name")
        if not CDC_URL.match(str(det["url"])):
            v.err(w, "url must be a cdc.gov.tw page")
        _tm_page(v, f"{w}.page", det["page"])
        for i, sb in enumerate(det["subs"] if isinstance(det["subs"], list) else []):
            if v.keys(f"{w}.subs[{i}]", sb, ["cid", "zh", "en", "checked", "page"]):
                _tm_page(v, f"{w}.subs[{i}].page", sb["page"])


MAL_RISK = ("drug", "bites", "none", "unknown")


def _mal_entry(v: V, where: str, e, sub: bool) -> None:
    req = ["zh", "en", "risk", "lines", "groups", "mef_resistant"]
    if not v.keys(where, e, req, () if sub else ("subs",)):
        return
    if e["risk"] not in MAL_RISK:
        v.err(where, f"risk {e['risk']!r} is not one of {MAL_RISK}")
    _tm_lines(v, f"{where}.lines", e["lines"])
    if not isinstance(e["groups"], dict) or any(g not in TM_GROUPS for g in e["groups"]):
        v.err(where, "groups should map traveller groups to lines")
    else:
        for g, lines in e["groups"].items():
            _tm_lines(v, f"{where}.groups.{g}", lines)
    v.typ(where, e["mef_resistant"], bool, "mef_resistant")
    for i, sb in enumerate(e.get("subs", []) if not sub else []):
        _mal_entry(v, f"{where}.subs[{i}]", sb, True)


def check_malaria(v: V, doc, travelmed) -> None:
    """malaria.json (pipeline/travelmed.py build_malaria, malaria.html)."""
    w = "malaria.json"
    if not v.keys(w, doc, ["generated_at", "source", "countries"], ["who"]):
        return
    if "who" in doc:
        who = doc["who"]
        if v.keys(f"{w}.who", who, ["source", "categories"], ["exclude", "verify", "notes", "refs"]):
            cats = who["categories"]
            seen: set = set()
            if not isinstance(cats, dict) or set(cats) - {"endemic", "certified", "zero3y", "na"}:
                v.err(f"{w}.who", "categories should be endemic / certified / zero3y / na")
            else:
                for k, lst in cats.items():
                    for iso in lst if isinstance(lst, list) else []:
                        if not ISO2.match(str(iso)) or iso in seen:
                            v.err(f"{w}.who.categories.{k}", f"{iso!r} is not a unique ISO alpha-2 code")
                        seen.add(iso)
            for iso, urls in (who.get("refs") or {}).items():
                if not ISO2.match(iso) or not all(re.match(r"^https://([a-z0-9-]+\.)*who\.int/", str(u)) for u in urls):
                    v.err(f"{w}.who.refs", f"{iso}: references must be https who.int pages")
            if not CDC_URL.match(str(who["source"].get("image", ""))):
                v.err(f"{w}.who", "source.image must be the cdc.gov.tw copy of the WHO map")
            if who["source"].get("via") and not CDC_URL.match(str(who["source"]["via"])):
                v.err(f"{w}.who", "source.via must be a cdc.gov.tw page")
    v.pat(w, doc["generated_at"], TS, "generated_at")
    if not CDC_URL.match(str(doc["source"])):
        v.err(w, "source must be a cdc.gov.tw page")
    cs = doc["countries"] if isinstance(doc["countries"], dict) else {}
    tm = (travelmed or {}).get("countries", {}) if isinstance(travelmed, dict) else {}
    if tm and set(cs) != set(tm):
        v.err(w, "countries should be exactly those of travelmed.json")
    for iso, e in cs.items():
        if not ISO2.match(iso):
            v.err(w, f"country key {iso!r} is not ISO alpha-2")
        _mal_entry(v, f"{w}.countries[{iso}]", e, False)


# the plain "none" of pages built before #60 r4 (no data-none / data-unknown marks)
OLD_NONE = ("<p>目前沒有</p>", "<p>None at present.</p>", '<p>目前沒有 <span lang="en">None at present</span></p>')
STATIC_TIME = re.compile(r'<meta name="safetravel-data-time" content="([^"]*)">')


def check_published(v: V, d: Path, meta: dict) -> None:
    """web/data/static.html (#60) and web/data/sources.json (#57), both rebuilt by every export from the data files
    (pipeline/published.py; on their own: python -m pipeline static)."""
    import hashlib
    from . import published as P
    gen = meta.get("generated_at")
    bad = sorted(k for k, x in (meta.get("sources") or {}).items() if isinstance(x, dict) and x.get("degraded") and k in ("alerts", "epidemics"))
    al, wa = P._load(d / "alerts.json"), P._load(d / "warnings.json")
    zero = [("cdc", P.cdc_zero_state(meta, al)), ("mofa", P.mofa_zero_state(meta, wa))]
    al, wa = al if isinstance(al, dict) else {}, wa if isinstance(wa, dict) else {}
    l3, l2, red, orange = (not P._cdc_rows(al, 3), not P._cdc_rows(al, 2), not P._mofa_rows(wa, 4), not P._mofa_rows(wa, 3))
    empty = {"cdc": {P.STATIC_FILE: l3 or l2, P.BRIEF_FILE: l3 or l2}, "mofa": {P.STATIC_FILE: red or orange, P.BRIEF_FILE: red}}
    for name in (P.STATIC_FILE, P.BRIEF_FILE):
        sp = d / name
        if not sp.is_file():
            v.err(name, "missing (python -m pipeline static)")
            continue
        html = sp.read_text(encoding="utf-8")
        m = STATIC_TIME.search(html)
        if not m or m.group(1) != gen:
            v.err(name, f"data time {m.group(1) if m else None!r} is not meta.json generated_at {gen!r} "
                        "(rebuild: python -m pipeline static)")
        if re.search(r"<script\b|\sstyle\s*=|\son[a-z]+\s*=", html, re.I):
            v.err(name, "must work without JavaScript: no script, inline style or event handler")
        if "Content-Security-Policy" not in html:
            v.err(name, "no Content-Security-Policy meta")
        # #60 r4: an empty list says "none" (data-none) only when the data can support it (published.zero_state, the
        # rule of util.js alertsFreshness().trusted); otherwise "cannot be determined" (data-unknown) or a dated "none"
        for src, zs in zero:
            if zs[0] != "ok" and f'data-none="{src}"' in html:
                v.err(name, f"says 'none' for {src} although the data cannot support it ({zs[0]}; rebuild: python -m pipeline static)")
            if zs[0] == "unknown" and empty[src][name] and f'data-unknown="{src}"' not in html:
                v.err(name, f"{src} data is missing or unvouched but the page does not say it cannot be determined (rebuild: python -m pipeline static)")
        if any(zs[0] != "ok" for _, zs in zero) and any(x in html for x in OLD_NONE):
            v.err(name, "says 'none' (older page) although the data cannot support it (rebuild: python -m pipeline static)")
        if bad and 'role="status"' not in html:  # #56: a reused CDC snapshot is marked on the page without JavaScript too
            v.err(name, f"meta.json marks {bad} degraded but the page does not say the data is reused (rebuild: python -m pipeline static)")
    w = P.SOURCES_FILE
    try:
        src = json.loads((d / w).read_text(encoding="utf-8"))
    except OSError:
        v.err(w, "missing (python -m pipeline static)")
        return
    except ValueError as e:
        v.err(w, f"cannot parse: {e}")
        return
    if not v.keys(w, src, ["generated_at", "about_zh", "about_en", "licences", "sources", "files"], ["degraded", "downloads"]):
        return
    if src["generated_at"] != gen:
        v.err(w, f"generated_at {src['generated_at']!r} is not meta.json's {gen!r} (rebuild: python -m pipeline static)")
    lic, srcs = src["licences"], src["sources"]
    if not isinstance(lic, dict) or not isinstance(srcs, dict) or not isinstance(src["files"], list):
        v.err(w, "licences and sources must be objects, files a list")
        return
    for k, l in lic.items():
        if v.keys(f"{w}.licences.{k}", l, ["name_zh", "name_en", "url"]) and not (l["name_zh"] and l["name_en"]):
            v.err(f"{w}.licences.{k}", "empty name")
    for k, s in srcs.items():
        sw = f"{w}.sources.{k}"
        if not v.keys(sw, s, ["name_zh", "name_en", "url", "licence", "redistribution", "fetched_at", "version", "attribution"],
                      ["attempted_at", "ok", "degraded"]):
            continue
        if s["licence"] not in lic:
            v.err(sw, f"licence {s['licence']!r} not in licences")
        for fld in ("redistribution", "version", "attribution"):  # #57: reuse scope, upstream version, required credit
            r = s[fld]
            if not (isinstance(r, dict) and r.get("zh") and r.get("en")):
                v.err(sw, f"{fld} needs zh and en")
        if k != "safetravel" and s["licence"] == "apache-2.0":
            v.err(sw, "the site's Apache licence must not be put on third-party data")
    want_bad = sorted(k for k, s in srcs.items() if isinstance(s, dict) and s.get("degraded"))
    if "degraded" in src and src["degraded"] != want_bad:
        v.err(w, f"degraded {src['degraded']!r} must list exactly the sources marked degraded {want_bad!r}")
    sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
    listed = set()
    for i, f in enumerate(src["files"]):
        fw = f"{w}.files[{i}]"
        if not v.keys(fw, f, ["path", "sources", "licences"],
                      ["bytes", "sha256", "data_time", "files", "note_zh", "note_en", "entries", "degraded"]):
            continue
        path = str(f["path"])
        if "apache-2.0" in (f.get("licences") or []):
            v.err(fw, f"{path}: the site's Apache licence must not be listed as a data licence")
        if "degraded" in src and isinstance(f.get("sources"), list) and len(f["sources"]) > 1:  # the #57 format
            e = f.get("entries")
            if not (isinstance(e, dict) and e.get("rule_zh") and e.get("rule_en")):
                v.err(fw, f"{path}: mixes sources {f['sources']!r}, so it needs entries{{rule_zh, rule_en}} telling each entry's origin")
        if f.get("degraded") is not None and (not isinstance(f["degraded"], list) or any(x not in want_bad for x in f["degraded"])):
            v.err(fw, f"{path}: degraded must list sources marked degraded")
        if not path.startswith("data/") or ".." in path:
            v.err(fw, f"path {path!r} must be under data/")
            continue
        if not f["sources"] or any(s not in srcs for s in f["sources"]):
            v.err(fw, f"{path}: sources {f['sources']!r} must be listed in sources (a new data file needs its "
                      "provenance in pipeline/published.py FILES)")
        if not f["licences"] or any(x not in lic for x in f["licences"]):
            v.err(fw, f"{path}: licences {f['licences']!r} must be listed in licences")
        rel = path[len("data/"):]
        if rel == "arrivals.json":
            continue  # not committed; published straight to Pages (no size or hash)
        if rel.endswith("/"):
            if not isinstance(f.get("files"), dict):
                v.err(fw, f"{path}: directory entry needs files")
                continue
            have = {p.name for p in (d / rel).glob("*") if p.is_file() and not p.name.startswith(".") and not p.name.endswith(".tmp")}
            for n in sorted(have ^ set(f["files"]))[:5]:
                v.err(fw, f"{path}{n}: {'not listed' if n in have else 'listed but missing'} (rebuild: python -m pipeline static)")
            for n, x in f["files"].items():
                p = d / rel / n
                if n in have and (not isinstance(x, dict) or x.get("bytes") != p.stat().st_size or x.get("sha256") != sha(p)):
                    v.err(fw, f"{path}{n}: size or sha256 differs from the file (rebuild: python -m pipeline static)")
            listed.add(rel.rstrip("/"))
            continue
        p = d / rel
        listed.add(rel)
        if not p.is_file():
            v.err(fw, f"{path}: listed but missing")
        elif f.get("bytes") != p.stat().st_size or f.get("sha256") != sha(p):
            v.err(fw, f"{path}: size or sha256 differs from the file (rebuild: python -m pipeline static)")
    for p in sorted(d.iterdir()):
        n = p.name
        if n.startswith(".") or n.endswith(".tmp") or n in P.NOT_LISTED:
            continue
        if n not in listed:
            v.err(w, f"data/{n}{'/' if p.is_dir() else ''} is published but not listed (rebuild: python -m pipeline static)")
    # #57 r4: the files people download from the pages, and the readable list every download links to
    for i, x in enumerate(src.get("downloads") or []):
        dw = f"{w}.downloads[{i}]"
        if not v.keys(dw, x, ["id", "page", "file", "sources", "licences", "note_zh", "note_en"]):
            continue
        if not x["sources"] or any(k not in srcs for k in x["sources"]):
            v.err(dw, f"{x['id']}: sources {x['sources']!r} must be listed in sources")
        if not x["licences"] or any(k not in lic for k in x["licences"]) or "apache-2.0" in x["licences"]:
            v.err(dw, f"{x['id']}: licences {x['licences']!r} must be data licences listed in licences")
    if "downloads" in src:
        sp = d / P.SOURCES_PAGE
        if not sp.is_file():
            v.err(P.SOURCES_PAGE, "missing (python -m pipeline static)")
        else:
            html = sp.read_text(encoding="utf-8")
            if html != P.build_sources_page(src):
                v.err(P.SOURCES_PAGE, "does not match sources.json (rebuild: python -m pipeline static)")
            if re.search(r"<script\b|\sstyle\s*=|\son[a-z]+\s*=", html, re.I):
                v.err(P.SOURCES_PAGE, "must work without JavaScript: no script, inline style or event handler")


def rollback_warnings(meta) -> list[str]:
    """#56: a CDC source whose published snapshot is an older copy accepted as CDC's withdrawal (accepted_rollback_at
    equal to its fetched_at, i.e. until the next download). Reported once per such snapshot, never a violation."""
    out = []
    for k, s in ((meta or {}).get("sources") or {}).items():
        if isinstance(s, dict) and s.get("accepted_rollback_at") and s.get("accepted_rollback_at") == s.get("fetched_at"):
            out.append(f"Taiwan CDC {k}: an older file served on every attempt for 24 h or more was accepted at "
                       f"{s['accepted_rollback_at']} as CDC's withdrawal of its newer rows; check the CDC site")
    return out


def resolution_warnings(conn=None) -> list[str]:
    """Maintainer resolutions (alert_resolutions.json, #62) that no longer describe CDC's data. Never a violation."""
    from . import common as C
    from . import db, export
    if conn is None:
        if not C.db_path().exists():
            return []
        conn = db.connect()
    return export.resolution_warnings(conn)


def global_scope_warnings(conn=None) -> list[str]:
    """Worldwide declarations (global_scope.json, #62) whose checked notice version CDC has since lifted, withdrawn or
    re-issued: ignored by the export and reported here. Never a violation. Empty when there is no database."""
    from . import common as C
    from . import db, export
    if conn is None:
        if not C.db_path().exists():
            return []
        conn = db.connect()
    return export.global_scope_warnings(conn)


def alert_order_warnings(conn=None) -> list[str]:
    """CDC advisory keys whose current level rests on an ambiguous order (#62): the two newest rows share a timestamp,
    differ in level, and only CDC's CSV order or a date-only stamp tells them apart. Reported (never a violation: the
    data is CDC's own); compare them with the CDC site. Empty when there is no database."""
    from . import common as C
    from . import db, export
    if conn is None:
        if not C.db_path().exists():
            return []
        conn = db.connect()
    return [f"CDC advisory order ambiguous: {k['key'][0]} {k['iso'] or k['key'][1]}"
            f"{' ' + k['key'][2] if k['key'][2] else ''} -> level {C.LEVEL_OF[k['chosen']['severity_level']]} "
            f"({k['basis']}{', date-only stamp' if k['date_only_tie'] else ''}); see alerts-report --conflicts"
            for k in export.resolve_alerts(conn) if k["ambiguous"]]


def validate_dir(d: Path) -> list[str]:
    d = Path(d)
    v = V()
    data = {}
    for name in ("meta", "alerts", "epidemics", "flights"):
        p = d / f"{name}.json"
        try:
            data[name] = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            v.err(p.name, f"cannot read/parse: {e}")
    if "meta" in data:
        check_meta(v, data["meta"])
    if "alerts" in data:
        check_alerts(v, data["alerts"])
    if "epidemics" in data:
        check_epidemics(v, data["epidemics"], data.get("alerts"))
    if "flights" in data:
        check_flights(v, data["flights"])
    from . import export as _X  # data/manual/alert_resolutions.json (#62): a malformed record is a violation
    for prob in _X.alert_resolutions()[1]:
        v.err(_X.RESOLUTIONS_FILE, prob)
    for prob in _X.global_declarations()[1]:  # data/manual/global_scope.json (#62): a malformed declaration
        v.err(_X.GLOBAL_SCOPE_FILE, prob)
    wn = d / "warnings.json"
    if wn.exists():
        try:
            check_warnings(v, json.loads(wn.read_text(encoding="utf-8")))
        except ValueError as e:
            v.err("warnings.json", f"cannot parse: {e}")
    ww = d / "weather.json"
    if ww.exists():
        try:
            check_weather(v, json.loads(ww.read_text(encoding="utf-8")))
        except json.JSONDecodeError as e:
            v.err("weather.json", f"cannot parse: {e}")
    er = d / "epidemics-recent.json"
    if er.exists():
        try:
            check_epidemics_recent(v, json.loads(er.read_text(encoding="utf-8")), data.get("epidemics"))
        except ValueError as e:
            v.err("epidemics-recent.json", f"cannot parse: {e}")
    pl = d / "places.json"
    if pl.exists():
        try:
            check_places(v, json.loads(pl.read_text(encoding="utf-8")))
        except ValueError as e:
            v.err("places.json", f"cannot parse: {e}")
    wp = d / "watch.json"
    if wp.exists():
        try:
            check_watch(v, json.loads(wp.read_text(encoding="utf-8")))
        except ValueError as e:
            v.err("watch.json", f"cannot parse: {e}")
    tm = d / "travelmed.json"
    if tm.exists():
        try:
            tmd = json.loads(tm.read_text(encoding="utf-8"))
            check_travelmed(v, tmd)
            check_travelmed_details(v, d / "travelmed", tmd)
            ml = d / "malaria.json"
            if ml.exists():
                check_malaria(v, json.loads(ml.read_text(encoding="utf-8")), tmd)
        except ValueError as e:
            v.err("travelmed.json", f"cannot parse: {e}")
    if "epidemics" in data:
        check_epidemic_details(v, d / "epidemics", data["epidemics"])
    if {"meta", "alerts", "epidemics"} <= set(data) and isinstance(data["meta"], dict):
        c = data["meta"].get("counts", {})
        if isinstance(c, dict) and isinstance(data["alerts"], dict):
            if c.get("countries_with_alerts") != len(data["alerts"].get("countries", {})):
                v.err("meta.json", "counts.countries_with_alerts does not match alerts.json")
            if c.get("epidemic_items") != len(data["epidemics"].get("items", [])):
                v.err("meta.json", "counts.epidemic_items does not match epidemics.json")
    if {"meta", "alerts"} <= set(data) and isinstance(data["alerts"], dict) and isinstance(data["alerts"].get("source"), dict):
        ms = ((data["meta"] or {}).get("sources") or {}).get("alerts") if isinstance(data["meta"], dict) else None
        if isinstance(ms, dict):  # #41 r4: one download record, the same in both files
            diff = [k for k, x in data["alerts"]["source"].items() if ms.get(k) != x]
            if diff:
                v.err("alerts.json", f"source {diff} differs from meta.json sources.alerts (re-export)")
    if "meta" in data and isinstance(data["meta"], dict):
        check_published(v, d, data["meta"])
    p = d / "arrivals.json"  # optional: published by arrivals.yml, never committed
    if p.exists():
        try:
            check_arrivals(v, json.loads(p.read_text(encoding="utf-8")))
        except (OSError, ValueError) as e:
            v.err(p.name, f"cannot read/parse: {e}")
    if v.warnings:  # non-fatal (e.g. a watch past its review_by, #51): logged, never a violation
        from .common import log
        for msg in v.warnings:
            log.warning("validate: %s", msg)
    return v.errors


# ---------------------------------------------------------------- web/slides/slides.json (slide.html, docs/SLIDES.md)
SLIDE_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$", re.I)
SLIDE_ASSET = re.compile(r"^slides/assets/[A-Za-z0-9._-]+\.(png|webp|jpe?g|svg|gif|avif)$")
SLIDE_HTML = re.compile(r"<\s*/?\s*[a-zA-Z]")
SLIDE_BASE = {"id", "template", "active", "lang", "from", "until", "duration", "alt", "measure"}
# temporary border measure on a poster (#63): the official bulletin (link + date), who checked it and when; the
# Taiwan-time end date is the slide's own `until`. Every active alert poster is a temporary measure.
MEASURE_KEYS = ("bulletin_url", "bulletin_date", "verified_by", "verified_on")
# template -> (required fields, optional fields)
SLIDE_FIELDS = {
    "alert": ({"kicker", "disease", "country", "rule"},
              {"category", "region_label", "country_en", "iso", "status", "ask", "note", "routes", "route_labels"}),
    "symptoms": ({"title", "symptoms", "steps"}, {"subtitle", "intro", "mascot"}),
    "report": ({"headline", "symptoms", "cta"}, {"tail", "condition", "sign"}),
    "germs": ({"headline", "message"}, {"art"}),
    "image": ({"src", "alt"}, {"brand", "src_landscape"}),
}
REPORT_ICONS = ("fever", "cough", "breath", "unwell")


def _slide_text(v: V, where: str, x, required: bool = True) -> None:
    """Plain string, or highlight segments [{"t": "...", "hl": true}] — never HTML."""
    if isinstance(x, str):
        if required and not x.strip():
            v.err(where, "empty text")
        if SLIDE_HTML.search(x):
            v.err(where, "looks like HTML; text is shown literally (use segments {t, hl} for highlights)")
        return
    if isinstance(x, list) and x:
        for j, seg in enumerate(x):
            sw = f"{where}[{j}]"
            if not isinstance(seg, dict) or not isinstance(seg.get("t"), str):
                v.err(sw, 'segment must be {"t": "text"} or {"t": "text", "hl": true}')
                continue
            for k in seg:
                if k not in ("t", "hl"):
                    v.err(sw, f"unexpected segment key {k!r}")
            if "hl" in seg and not isinstance(seg["hl"], bool):
                v.err(sw, "hl must be true/false")
            if SLIDE_HTML.search(seg["t"]):
                v.err(sw, "looks like HTML; text is shown literally")
        return
    v.err(where, "expected a string or a non-empty list of segments")


def _slide_bi(v: V, where: str, x) -> None:
    """{"zh": text, "en": text}."""
    if v.keys(where, x, ["zh", "en"]):
        _slide_text(v, f"{where}.zh", x["zh"])
        _slide_text(v, f"{where}.en", x["en"])


def _slide_asset(v: V, where: str, p, web: Path) -> None:
    if not isinstance(p, str) or not SLIDE_ASSET.match(p) or ".." in p:
        v.err(where, f"{str(p)[:60]!r}: must be slides/assets/<file>.(png|webp|jpg|svg|gif|avif)")
    elif not (web / p).is_file():
        v.err(where, f"{p} does not exist under web/")


def _slide_routes(v: V, where: str, routes, web: Path) -> None:
    """[["FIH", "CDG", "TPE"], ...]: 1-3 routes of 2-4 IATA codes listed in web/slides/airports.json."""
    try:
        known = {k for k in json.loads((web / "slides" / "airports.json").read_text(encoding="utf-8")) if not k.startswith("_")}
    except (OSError, ValueError) as e:
        v.err(where, f"cannot read slides/airports.json: {e}")
        return
    if not isinstance(routes, list) or not 1 <= len(routes) <= 3:
        v.err(where, "1-3 routes, each a list of airport codes")
        return
    for i, r in enumerate(routes):
        if not isinstance(r, list) or not 2 <= len(r) <= 4:
            v.err(f"{where}[{i}]", "2-4 airport codes, origin first")
            continue
        for c in r:
            if c not in known:
                v.err(f"{where}[{i}]", f"{str(c)[:8]!r} is not in web/slides/airports.json (add it there)")


def _slide_date(v: V, where: str, s) -> str | None:
    import datetime as _dt
    if not isinstance(s, str) or not DATE.match(s):
        v.err(where, f"{str(s)[:20]!r} must be YYYY-MM-DD (Asia/Taipei)")
        return None
    try:
        _dt.date.fromisoformat(s)
    except ValueError:
        v.err(where, f"{s} is not a calendar date")
        return None
    return s


def _slide_measure(v: V, where: str, ms, s: dict, until: str | None, today: str | None = None) -> None:
    """#63: a temporary-measure poster names its official bulletin (Taiwan CDC https link + bulletin date), who checked
    it and when, and ends on the slide's `until` (Asia/Taipei). Missing link / until / keys, bad or impossible dates
    are violations; a field left empty for the maintainer (bulletin date, checker name, check date) is a warning."""
    latest = today  # the latest day verified_on may carry
    if today is None:
        from .common import record_day, today as _today
        today, latest = _today().isoformat(), record_day().isoformat()
    if not isinstance(ms, dict):
        v.err(where, "must be an object {bulletin_url, bulletin_date, verified_by, verified_on}")
        return
    for k in MEASURE_KEYS:
        if k not in ms:
            v.err(where, f"missing key {k!r}")
    for k in ms:
        if k not in MEASURE_KEYS and not str(k).startswith("_"):
            v.err(where, f"unexpected key {k!r}")
    if not until:
        v.err(where, "a temporary measure needs the slide's 'until' date (end of the measure, Asia/Taipei)")
    url = ms.get("bulletin_url")
    if not (isinstance(url, str) and CDC_URL.match(url)):
        v.err(f"{where}.bulletin_url", "the official bulletin: an https link on cdc.gov.tw")
    days = {}
    for k in ("bulletin_date", "verified_on"):
        x = ms.get(k, "")
        if x in ("", None):
            days[k] = None
            continue
        days[k] = _slide_date(v, f"{where}.{k}", x)
    who = ms.get("verified_by", "")
    if not isinstance(who, str):
        v.err(f"{where}.verified_by", "must be a string (the name of who checked the bulletin)")
        who = ""
    if s.get("active") is not False:
        # #63 r4: one plain to-do per poster for the maintainer. Until it is done the operator panel lists the poster
        # as not checked yet (the poster itself adds no check line); these are inputs only a person can give, never
        # filled in by the pipeline.
        missing = [label for k, label, empty in (
            ("bulletin_date", f"bulletin_date (date of the bulletin that sets {until})", days.get("bulletin_date") is None),
            ("verified_by", "verified_by (name of who checked it)", not who.strip()),
            ("verified_on", "verified_on (day it was checked)", days.get("verified_on") is None)) if k in ms and empty]
        if missing:
            v.warn(where, f"TODO (maintainer) {s.get('id')}: open {url} and fill in " + ", ".join(missing)
                   + "; the poster says 'not yet checked' until then")
    vo, bd = days.get("verified_on"), days.get("bulletin_date")
    if vo and vo > latest:
        v.err(f"{where}.verified_on", f"{vo} is in the future")
    if vo and bd and vo < bd:
        v.err(f"{where}.verified_on", f"{vo} is before the bulletin date {bd}")
    if vo and not who.strip():
        v.err(f"{where}.verified_by", "verified_on is set but nobody is named")
    if bd and until and bd > until:
        v.err(f"{where}.bulletin_date", f"{bd} is after the end date {until}")


def check_slides(v: V, m, web: Path) -> None:
    w = "slides.json"
    if not v.keys(w, m, ["version", "slides"], ["interval", "brand"]):
        return
    if m["version"] != 1:
        v.err(w, "version must be 1")
    if "interval" in m and not (isinstance(m["interval"], int) and not isinstance(m["interval"], bool) and 3 <= m["interval"] <= 60):
        v.err(w, "interval must be an integer 3..60 (seconds)")
    b = m.get("brand")
    if b is not None and v.keys(f"{w}.brand", b, [], ["logo", "org_zh", "org_en", "hotline_zh", "hotline_en", "hotline", "url"]):
        for k in ("org_zh", "org_en", "hotline_zh", "hotline_en", "hotline"):
            if k in b:
                _slide_text(v, f"{w}.brand.{k}", b[k])
        if "logo" in b:
            _slide_asset(v, f"{w}.brand.logo", b["logo"], web)
        if "url" in b and not (isinstance(b["url"], str) and CDC_URL.match(b["url"])):
            v.err(f"{w}.brand.url", "only https links on cdc.gov.tw are allowed")
    slides = m["slides"]
    if not isinstance(slides, list) or not slides:
        v.err(w, "slides must be a non-empty list")
        return
    seen: set[str] = set()
    for i, s in enumerate(slides):
        where = f"{w}.slides[{i}]"
        if not isinstance(s, dict):
            v.err(where, "expected object")
            continue
        sid = s.get("id")
        if isinstance(sid, str):
            where = f"{w}[{sid}]"
        if not isinstance(sid, str) or not SLIDE_ID.match(sid):
            v.err(where, "id must be 1-64 letters, digits, '-' or '_'")
        elif sid in seen:
            v.err(where, "duplicate id")
        else:
            seen.add(sid)
        tpl = s.get("template")
        if tpl not in SLIDE_FIELDS:
            v.err(where, f"unknown template {tpl!r} (one of {', '.join(SLIDE_FIELDS)})")
            continue
        req, opt = SLIDE_FIELDS[tpl]
        keys = {k for k in s if not k.startswith("_")}  # "_comment" etc. are ignored
        for k in sorted(({"id", "template", "active", "lang"} | req) - keys):
            v.err(where, f"missing key {k!r}")
        for k in sorted(keys - SLIDE_BASE - req - opt):
            v.err(where, f"unexpected key {k!r} for template {tpl}")
        if "active" in s and not isinstance(s["active"], bool):
            v.err(where, "active must be true/false")
        if s.get("lang") not in ("zh", "en", "bi"):
            v.err(where, "lang must be 'zh', 'en' or 'bi'")
        d1 = _slide_date(v, f"{where}.from", s["from"]) if "from" in s else None
        d2 = _slide_date(v, f"{where}.until", s["until"]) if "until" in s else None
        if tpl == "alert" and "measure" not in s and s.get("active") is not False:
            # alert posters show temporary border measures: bulletin, checker and end date are required (#63)
            v.err(where, "alert slide (temporary border measure) needs 'measure': {bulletin_url, bulletin_date, "
                         "verified_by, verified_on} and an 'until' date (Asia/Taipei)")
        if "measure" in s:
            _slide_measure(v, f"{where}.measure", s["measure"], s, d2)
        if d1 and d2 and d1 > d2:
            v.err(where, "from is after until")
        if "duration" in s and not (isinstance(s["duration"], int) and not isinstance(s["duration"], bool) and 2 <= s["duration"] <= 600):
            v.err(where, "duration must be an integer 2..600 (seconds)")
        if "alt" in s and not isinstance(s["alt"], str):
            v.err(where, "alt must be a string")
        g = lambda k: s.get(k)  # noqa: E731
        if tpl == "alert":
            for k in ("kicker", "disease", "country", "rule", "category", "region_label", "country_en", "status", "ask", "note"):
                if k in s:
                    _slide_text(v, f"{where}.{k}", g(k))
            if "iso" in s and not (isinstance(g("iso"), str) and ISO2.match(g("iso"))):
                v.err(f"{where}.iso", "must be an ISO 3166 alpha-2 code like 'CD'")
            if "routes" in s:
                _slide_routes(v, f"{where}.routes", g("routes"), web)
            if "route_labels" in s and not isinstance(g("route_labels"), bool):
                v.err(f"{where}.route_labels", "route_labels must be true/false")
        elif tpl == "symptoms":
            for k in ("title", "subtitle"):
                if k in s:
                    _slide_text(v, f"{where}.{k}", g(k))
            if "intro" in s:
                _slide_bi(v, f"{where}.intro", g("intro"))
            if "mascot" in s:
                _slide_asset(v, f"{where}.mascot", g("mascot"), web)
            if not isinstance(g("symptoms"), list) or not g("symptoms"):
                v.err(f"{where}.symptoms", "must be a non-empty list")
            else:
                for j, x in enumerate(g("symptoms")):
                    if v.keys(f"{where}.symptoms[{j}]", x, ["icon", "zh", "en"]):
                        _slide_asset(v, f"{where}.symptoms[{j}].icon", x["icon"], web)
                        _slide_text(v, f"{where}.symptoms[{j}].zh", x["zh"])
                        _slide_text(v, f"{where}.symptoms[{j}].en", x["en"])
            if not isinstance(g("steps"), list) or not g("steps"):
                v.err(f"{where}.steps", "must be a non-empty list")
            else:
                for j, x in enumerate(g("steps")):
                    if v.keys(f"{where}.steps[{j}]", x, ["zh", "en"], ["note"]):
                        _slide_text(v, f"{where}.steps[{j}].zh", x["zh"])
                        _slide_text(v, f"{where}.steps[{j}].en", x["en"])
                        if "note" in x:
                            _slide_bi(v, f"{where}.steps[{j}].note", x["note"])
        elif tpl == "report":
            for k in ("headline", "cta", "tail", "condition"):
                if k in s:
                    _slide_text(v, f"{where}.{k}", g(k))
            if "sign" in s:
                _slide_bi(v, f"{where}.sign", g("sign"))
            if not isinstance(g("symptoms"), list) or not g("symptoms"):
                v.err(f"{where}.symptoms", "must be a non-empty list")
            else:
                for j, x in enumerate(g("symptoms")):
                    if v.keys(f"{where}.symptoms[{j}]", x, ["icon", "t"]):
                        if x["icon"] not in REPORT_ICONS:
                            v.err(f"{where}.symptoms[{j}].icon", f"one of {', '.join(REPORT_ICONS)}")
                        _slide_text(v, f"{where}.symptoms[{j}].t", x["t"])
        elif tpl == "germs":
            _slide_bi(v, f"{where}.headline", g("headline"))
            _slide_bi(v, f"{where}.message", g("message"))
            if "art" in s:
                _slide_asset(v, f"{where}.art", g("art"), web)
        elif tpl == "image":
            _slide_asset(v, f"{where}.src", g("src"), web)
            if "src_landscape" in s:
                _slide_asset(v, f"{where}.src_landscape", g("src_landscape"), web)
            _slide_text(v, f"{where}.alt", g("alt"))
            if "brand" in s and not isinstance(g("brand"), bool):
                v.err(f"{where}.brand", "brand must be true/false")


AUTO_SRC = re.compile(r"^slides/auto/[A-Za-z0-9._~%-]+\.(png|webp|jpe?g|gif|avif)$", re.I)
AUTO_KEYS = {"id", "template", "auto", "src", "alt", "active", "file"}
AUTO_OPT = {"src_landscape", "file_landscape", "from", "until", "duration", "lang", "brand"}


def _auto_src(v: V, where: str, p, web: Path) -> None:
    from urllib.parse import unquote
    if not isinstance(p, str) or not AUTO_SRC.match(p) or ".." in p:
        v.err(where, f"{str(p)[:60]!r}: must be slides/auto/<url-encoded file name>")
    elif not (web / unquote(p)).is_file():
        v.err(where, f"{unquote(p)} does not exist under web/")


def check_auto(v: V, a, web: Path, taken: set) -> None:
    """web/slides/auto/index.json, generated by python -m pipeline.slides_auto (image posters dropped in the folder)."""
    w = "slides/auto/index.json"
    if not v.keys(w, a, ["version", "folder", "slides"]):
        return
    if a["version"] != 1 or not isinstance(a["slides"], list):
        v.err(w, "version must be 1 and slides a list")
        return
    for i, s in enumerate(a["slides"]):
        where = f"{w}.slides[{i}]"
        if not v.keys(where, s, sorted(AUTO_KEYS), sorted(AUTO_OPT)) or any(k not in s for k in AUTO_KEYS):
            continue
        if not (isinstance(s["id"], str) and SLIDE_ID.match(s["id"]) and s["id"].startswith("auto-")):
            v.err(f"{where}.id", "must be auto-<hex>")
        elif s["id"] in taken:
            v.err(f"{where}.id", f"duplicate id {s['id']}")
        taken.add(s["id"])
        if s["template"] != "image" or s["auto"] is not True or s["active"] is not True:
            v.err(where, "template must be image, auto and active true")
        _auto_src(v, f"{where}.src", s["src"], web)
        if "src_landscape" in s:
            _auto_src(v, f"{where}.src_landscape", s["src_landscape"], web)
        _slide_text(v, f"{where}.alt", s["alt"])
        fr = _slide_date(v, f"{where}.from", s["from"]) if "from" in s else None
        un = _slide_date(v, f"{where}.until", s["until"]) if "until" in s else None
        if fr and un and fr > un:
            v.err(where, "from is after until")
        if "duration" in s and not (isinstance(s["duration"], int) and not isinstance(s["duration"], bool) and 3 <= s["duration"] <= 60):
            v.err(f"{where}.duration", "integer 3..60")
        if "lang" in s and s["lang"] not in ("zh", "en", "bi"):
            v.err(f"{where}.lang", "zh, en or bi")
        if "brand" in s and s["brand"] is not True:
            v.err(f"{where}.brand", "true when present")


def validate_slides(web: Path, warnings: list[str] | None = None) -> list[str]:
    """Check web/slides/slides.json (the poster carousel manifest) and the generated web/slides/auto/index.json.
    Returns violations (empty = ok); non-fatal warnings are appended to `warnings` when given."""
    web = Path(web)
    v = V()
    if warnings is not None:
        v.warnings = warnings
    p = web / "slides" / "slides.json"
    try:
        m = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        v.err("slides.json", f"cannot read/parse: {e}")
        return v.errors
    check_slides(v, m, web)
    ap = web / "slides" / "auto" / "index.json"
    if ap.exists():
        taken = {s.get("id") for s in (m.get("slides") or []) if isinstance(s, dict)} if isinstance(m, dict) else set()
        try:
            check_auto(v, json.loads(ap.read_text(encoding="utf-8")), web, taken)
        except (OSError, ValueError) as e:
            v.err("slides/auto/index.json", f"cannot read/parse: {e}")
    return v.errors


# ---------------------------------------------------------------- web/slides/export (PNG exports of the posters, #63)
EXPORT_PNG = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}-(portrait|landscape)\.png$")


def slide_render_hash(entry, brand) -> str:
    """The version of a poster an exported PNG shows: SHA-256 of {"brand", "slide"} as canonical JSON with "_"-keys
    left out at every level. web/js/slide-hash.js renderHash computes the same value (slide.html, the exporter)."""
    import hashlib

    def strip(x):
        if isinstance(x, dict):
            return {k: strip(v) for k, v in x.items() if not str(k).startswith("_")}
        if isinstance(x, list):
            return [strip(v) for v in x]
        return x
    text = json.dumps(strip({"brand": brand, "slide": entry}), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _posters(web: Path) -> tuple[dict, object]:
    """id -> entry of slides.json plus the auto folder's image posters (as slide.html merges them), and the brand."""
    m = json.loads((web / "slides" / "slides.json").read_text(encoding="utf-8"))
    own = [s for s in (m.get("slides") or []) if isinstance(s, dict)]
    out = {s.get("id"): s for s in own}
    ap = web / "slides" / "auto" / "index.json"
    if ap.exists():
        a = json.loads(ap.read_text(encoding="utf-8"))
        for s in (a.get("slides") or []) if isinstance(a, dict) else []:
            if isinstance(s, dict) and s.get("auto") is True and s.get("template") == "image" and s.get("id") not in out:
                out[s.get("id")] = s
    return out, m.get("brand")


def stale_exports(web: Path, today: str | None = None) -> list[tuple[str, str]]:
    """#63: PNG files in web/slides/export that must not be offered: [(file name, why)]. A PNG is current only when
    export/index.json lists it for a poster that is active and within its dates today (Asia/Taipei) and names the
    version (sha256 of entry + brand) it was rendered from, and that is the poster's current version. A renewed
    measure (new until / bulletin) therefore makes its old PNGs stale at once, an expired one at the Taipei midnight
    after its until, without anyone re-rendering."""
    web = Path(web)
    d = web / "slides" / "export"
    if not d.is_dir():
        return []
    if today is None:
        from .common import today as _today
        today = _today().isoformat()
    pngs = sorted(p.name for p in d.iterdir() if p.is_file() and p.suffix == ".png")
    try:
        idx = json.loads((d / "index.json").read_text(encoding="utf-8"))
        rows = [r for r in idx.get("slides") or [] if isinstance(r, dict)]
    except (OSError, ValueError, AttributeError):
        return [(f, "export/index.json is missing or unreadable") for f in pngs]
    try:
        posters, brand = _posters(web)
    except (OSError, ValueError) as e:
        return [(f, f"cannot read the poster list: {e}") for f in pngs]
    why: dict[str, str] = {}
    for r in rows:
        sid = r.get("id")
        sl = posters.get(sid)
        if sl is None:
            reason = f"{sid}: no longer in slides.json"
        elif sl.get("active") is False:
            reason = f"{sid}: poster is switched off"
        elif sl.get("until") and str(sl["until"]) < today:
            reason = f"{sid}: expired on {sl['until']} (Asia/Taipei)"
        elif sl.get("from") and str(sl["from"]) > today:
            reason = f"{sid}: starts on {sl['from']}"
        elif not isinstance(r.get("sha256"), str):
            reason = f"{sid}: the export does not say which version of the poster it shows (made before #63 r4)"
        elif r["sha256"] != slide_render_hash(sl, brand):
            reason = f"{sid}: rendered from an older version of the poster (e.g. before a renewal of its measure)"
        else:
            reason = ""
        for o in ("portrait", "landscape"):
            f = r.get(o)
            if isinstance(f, str):
                why[f] = reason
    return [(f, why[f] if f in why else "not listed in export/index.json") for f in pngs if why.get(f, "x")]


def prune_exports(web: Path, today: str | None = None) -> list[tuple[str, str]]:
    """Delete the stale PNGs from the working tree before a deploy (never committed): what is published is only what
    slide.html would offer. Returns what was removed. slides.yml renders the current versions and commits them."""
    gone = stale_exports(web, today)
    for f, _ in gone:
        (Path(web) / "slides" / "export" / f).unlink(missing_ok=True)
    return gone


if __name__ == "__main__":  # python -m pipeline.validate [web-dir]: slides manifest only (stdlib, no pipeline deps)
    import sys
    # --exports: stale PNG exports are violations (default: warnings; slides.yml re-renders them)
    # --prune-exports: delete stale PNG exports from the working tree first (deploys; never committed), then as --exports
    flags = {a for a in sys.argv[1:] if a.startswith("--")}
    pos = [a for a in sys.argv[1:] if not a.startswith("--")]
    web_dir = Path(pos[0] if pos else Path(__file__).resolve().parent.parent / "web")
    warns: list[str] = []
    errs = validate_slides(web_dir, warns)
    if "--prune-exports" in flags:
        for f, why in prune_exports(web_dir):
            print(f"pruned slides/export/{f}: {why}")
    for f, why in stale_exports(web_dir):
        msg = f"slides/export/{f}: {why}; not offered on slide.html, left out of deploys, slides.yml renders the new one"
        if flags & {"--exports", "--prune-exports"}:
            errs.append(msg)
        else:
            warns.append(msg)
    import os
    for e in warns:
        print(f"::warning title=slides.json::{e}" if os.environ.get("GITHUB_ACTIONS") else f"WARNING: {e}")
    for e in errs:
        print("VIOLATION:", e)
    print("validate slides:", "FAILED" if errs else "ok", f"({len(errs)} violations)")
    sys.exit(1 if errs else 0)
