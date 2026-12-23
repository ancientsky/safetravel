"""Export SQLite -> web/data/*.json following docs/DATA_CONTRACT.md."""
from __future__ import annotations

import json
import re
import unicodedata
from collections import Counter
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


def _name_fix() -> dict:
    """territories.json "_name_fix": CDC area names printed with a neighbour's alpha-2 → their own alpha-2."""
    d = (C.load_json(C.manual_dir() / "territories.json", {}) or {}).get("_name_fix") or {}
    return {k: v for k, v in d.items() if not k.startswith("_") and isinstance(v, str)}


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
    # CDC codes some territories with their neighbour's alpha-2 (法屬聖巴瑟米 / 法屬聖馬丁 as GP): a name listed in
    # territories.json "_name_fix" wins over the printed code
    fix = territories.get("_name_fix") or {}
    for k in (row["areaDesc"], row["areaDesc_EN"]):
        if k and fix.get(k):
            return fix[k]
    iso = (row["ISO3166"] or "").strip().upper()
    if re.fullmatch(r"[A-Z]{2}", iso):
        return iso
    for k in (row["areaDesc_EN"], row["areaDesc"]):
        v = territories.get(k) if k and not k.startswith("_") else None
        if isinstance(v, str) and v:
            return v
    return ""


# what CDC prints in areaDetail / ISO3166_2 when there is no area (compared upper-case, after NFKC)
_NO_AREA = {"", "-", "--", "—", "–", "_", ".", "NA", "N/A", "NONE", "NULL", "無", "空白"}


def row_area(r, iso: str = "") -> tuple[str, str]:
    """(area name, area code) of one CDC level row (#62). ("", "") is a NATIONAL row; anything else is a local
    (sub-national) notice. The name is areaDetail; blank, "-" or "NA" is no name. The code is ISO3166_2; blank, a
    placeholder, or the country's own code (ISO3166 or the resolved place, e.g. "NA" on a Namibian row: Namibia's code
    is NA, read as a code, never as a missing value) is no code. So a row with an area CODE but no NAME is local, with
    an area CDC did not name: never national, never the worldwide notice. NULL columns (older databases) read as ""."""
    name = C.nfkc(r["areaDetail"])
    if name.upper() in _NO_AREA:
        name = ""
    code = C.nfkc(r["ISO3166_2"]).upper()
    if code in _NO_AREA or code in {C.nfkc(r["ISO3166"]).upper(), (iso or "").upper()}:
        code = ""
    return name, code


def alert_key(r, iso: str) -> tuple:
    """Version key of a CDC level row (#62): (disease, place, area name, area code of an unnamed area). Rows of one key
    are versions of one notice (version_key). A local row with only a code is its own key: it never competes with
    (or replaces) the national row of the same disease, nor with another unnamed area."""
    name, code = row_area(r, iso)
    return (r["alert_disease"], iso or r["areaDesc"], name, "" if name else code)


_DATE_ONLY = re.compile(r"\d{4}-\d{2}-\d{2}")


def latest_load(conn) -> int | None:
    """alert_loads.seq of the newest TCDCTravelAlertAll.csv loaded (None before download tracking, #62)."""
    r = conn.execute("SELECT MAX(seq) m FROM alert_loads").fetchone()
    return r["m"] if r else None


def _eff_keys(rows) -> dict:
    """{row id: comparable effective time}. A date-only stamp ("2025-03-05") says nothing about the hour, so every row of
    the same key on that Taipei day compares at day precision (midnight): the downloads decide between them, not the
    hour CDC happened to print on one of them."""
    ts = {r["id"]: _ts(r["effective"]) for r in rows}
    days = {ts[r["id"]].date() for r in rows if _DATE_ONLY.fullmatch((r["effective"] or "").strip())}
    return {i: (t.replace(hour=0, minute=0, second=0, microsecond=0) if t.date() in days else t) for i, t in ts.items()}


def version_key(r, eff: datetime, latest: int | None) -> tuple:
    """Sort key (larger = newer) of one alerts_raw row within its (disease, place, areaDetail) key (#62).

    1. the later `effective` (at day precision against a date-only stamp of the same day, _eff_keys);
    2. on a tie, a row CDC's latest file still lists beats one it no longer lists (a lift that was withdrawn, so the
       level is restored);
    3. then the row listed again most recently (since_load: it came back after a gap, or was printed once more); rows
       stored before download tracking fall back to their first download (first_seen) and count as older than any
       tracked load;
    4. then the position in the latest file that lists both (CDC prints newer rows first), else the insert order.
    The level never decides. CDC's CSV has no version field; this is the order the downloads show."""
    listed = latest is None or r["last_load"] == latest
    pos = r["seen_pos"] if listed and r["seen_pos"] is not None else r["id"]
    return (eff, listed, r["since_load"] or 0, r["first_seen"] or "", -pos)


def withdrawn(r, latest: int | None) -> bool:
    """An alerts_raw row listed by an earlier tracked file that the latest loaded file no longer lists (#56)."""
    return latest is not None and r["last_load"] is not None and r["last_load"] != latest


def _basis(win, lose, ew, el, latest) -> str:
    """Why row `win` replaced row `lose` of the same key (version_key)."""
    kw, kl = version_key(win, ew, latest), version_key(lose, el, latest)
    if kw[0] != kl[0]:
        return "later_effective"
    if kw[1] != kl[1]:
        return "same_effective_still_listed"
    if kw[2:4] != kl[2:4]:
        return "same_effective_later_download"
    return "same_effective_csv_order"


RESOLUTIONS_FILE = "alert_resolutions.json"
_CDC_HOST = re.compile(r"^https://(?:[a-z0-9-]+\.)*cdc\.gov\.tw/\S*$")


def alert_resolutions() -> tuple[dict[tuple, dict], list[str]]:
    """data/manual/alert_resolutions.json -> ({(disease, iso, area_detail): entry}, problems) (#62). A maintainer's
    record of the level the CDC site shows where CDC's CSV lists two levels for one place at one time. An incomplete or
    malformed entry is ignored (listed in problems; `pipeline validate` fails on it)."""
    d = C.load_json(C.manual_dir() / RESOLUTIONS_FILE, {}) or {}
    out, problems = {}, []
    items = d.get("resolutions") if isinstance(d, dict) else None
    if items is None:
        items = []
    if not isinstance(items, list):
        return {}, ["resolutions must be a list"]
    allowed = {"disease", "iso", "area_detail", "effective", "level", "source_url", "source_text", "verified_by",
               "verified_at"}
    for i, x in enumerate(items):
        if not isinstance(x, dict):
            problems.append(f"resolutions[{i}]: not an object")
            continue
        why = []
        miss = [f for f in ("disease", "iso", "effective", "level", "source_url", "source_text", "verified_by",
                            "verified_at") if x.get(f) in (None, "")]
        if miss:
            why.append("missing " + ", ".join(miss))
        extra = sorted(set(x) - allowed)
        if extra:
            why.append("unknown keys " + ", ".join(extra))
        if x.get("iso") and not re.fullmatch(r"[A-Z]{2}", str(x["iso"])):
            why.append("iso must be an upper-case ISO alpha-2 code")
        if "area_detail" in x and not isinstance(x["area_detail"], str):
            why.append("area_detail must be a string")
        if x.get("level") not in (None, "") and (isinstance(x["level"], bool) or x["level"] not in (0, 1, 2, 3)):
            why.append("level must be 0, 1, 2 or 3")
        if x.get("source_url") and not _CDC_HOST.match(str(x["source_url"])):
            why.append("source_url must be an https page on cdc.gov.tw")
        for f in ("effective", "verified_at"):
            if x.get(f):
                try:
                    date.fromisoformat(str(x[f]))
                    if len(str(x[f])) != 10:
                        raise ValueError
                except ValueError:
                    why.append(f"{f} must be YYYY-MM-DD")
        if not why and date.fromisoformat(x["verified_at"]) > C.record_day():
            why.append("verified_at is in the future")
        if not why:
            key = (C.nfkc(x["disease"]), x["iso"], C.nfkc(x.get("area_detail") or ""))
            if key in out:
                why.append("a second entry for the same disease / place")
        if why:
            problems.append(f"resolutions[{i}] ({x.get('disease')!r} {x.get('iso')!r}): " + "; ".join(why))
            continue
        out[key] = dict(x, disease=key[0], area_detail=key[2], source_text=C.nfkc(x["source_text"]),
                        verified_by=C.nfkc(x["verified_by"]))
    return out, problems


def _apply_resolution(x: dict | None, cur: list, eff: dict) -> tuple[object, str | None]:
    """(row to choose, None) when resolution `x` still describes the key's tie: the newest effective time of the rows in
    effect falls on x["effective"] (Taipei day), two or more rows at that time differ in level, and one has x["level"].
    Otherwise (None, why it is stale). The record never outranks later CDC data."""
    if not x:
        return None, None
    top = eff[cur[0]["id"]]
    if top.date().isoformat() != x["effective"]:
        return None, f"the newest row in effect is from {top.date().isoformat()}, not {x['effective']}"
    tied = [r for r in cur if eff[r["id"]] == top]
    levels = {C.LEVEL_OF[r["severity_level"]] for r in tied}
    if len(levels) < 2:
        return None, "CDC no longer lists two levels at that time"
    hit = [r for r in tied if C.LEVEL_OF[r["severity_level"]] == x["level"]]
    if not hit:
        return None, f"no row at that time has level {x['level']} (levels {sorted(levels)})"
    return hit[0], None


def resolve_alerts(conn, now: datetime | None = None, stale: list | None = None) -> list[dict]:
    """Every (disease, iso-or-area, areaDetail) key with its current row and the reason (#62).

    A row whose `effective` is still in the future (Asia/Taipei) is not current yet and takes over on the first export
    at or after that time; among the others the newest by version_key wins: the latest `effective`; on equal
    `effective` the row CDC's latest file still lists, then the row (re)listed in the latest download, then CDC's CSV
    order. The level never decides. Returns [{"key", "iso", "chosen": row, "basis", "ambiguous", "date_only_tie",
    "rows": [all raw rows of the key, newest first], "future": [rows not yet in effect]}]. `ambiguous`: the two newest
    rows differ in level and only the CSV order (or a date-only stamp) tells them apart; such keys are logged by the
    export and listed by `alerts-report --conflicts`. 嚴重特殊傳染性肺炎 rows are discarded entirely; rows with an
    unknown severity are skipped."""
    now = now or C.now()
    latest = latest_load(conn)
    resolutions, _ = alert_resolutions()
    used: set = set()
    territories = _manual("territories.json")
    territories["_name_fix"] = _name_fix()
    keys: dict[tuple, dict] = {}
    for r in conn.execute("SELECT * FROM alerts_raw WHERE alert_disease != ?", (C.COVID_OLD,)):
        if C.LEVEL_OF.get(r["severity_level"]) is None:
            C.log.warning("unknown severity_level %r", r["severity_level"])
            continue
        iso = resolve_iso(r, territories)
        key = alert_key(r, iso)
        keys.setdefault(key, {"key": key, "iso": iso, "rows": []})["rows"].append(r)
    out = []
    for k in keys.values():
        eff = _eff_keys(k["rows"])
        rows = sorted(k["rows"], key=lambda r: version_key(r, eff[r["id"]], latest), reverse=True)
        k["rows"] = rows
        # a row an earlier tracked file listed and the latest one no longer does was withdrawn by CDC (#56): it stays
        # in alerts_raw and in alerts-report but never decides (rows not tracked yet, last_load NULL, still count)
        k["withdrawn"] = [r for r in rows if withdrawn(r, latest)]
        live = [r for r in rows if not withdrawn(r, latest)]
        k["future"] = [r for r in live if _ts(r["effective"]) > now]
        cur = [r for r in live if _ts(r["effective"]) <= now]
        if not cur:
            continue  # nothing in effect yet: the key appears once its first row takes effect
        k["chosen"] = cur[0]
        k["basis"], k["ambiguous"], k["date_only_tie"] = "only_row", False, False
        if len(cur) > 1:
            w, l = cur[0], cur[1]
            k["basis"] = _basis(w, l, eff[w["id"]], eff[l["id"]], latest)
            k["date_only_tie"] = eff[w["id"]] == eff[l["id"]] and _ts(w["effective"]) != _ts(l["effective"])
            differ = w["severity_level"] != l["severity_level"]
            if k["basis"] == "same_effective_csv_order" and differ:
                k["basis"] = "same_effective_csv_order_conflict"
            k["ambiguous"] = differ and (k["basis"] == "same_effective_csv_order_conflict" or k["date_only_tie"])
        # a maintainer's record of the CDC site settles a tie of two levels at one time, only while it still describes
        # that tie (alert_resolutions.json, #62)
        # (a record names an area by its name: an unnamed area, key[3], is never matched)
        x = resolutions.get((k["key"][0], k["iso"], k["key"][2])) if k["iso"] and not k["key"][3] else None
        k["resolution"] = None
        if x:
            used.add((k["key"][0], k["iso"], k["key"][2]))
            row, why = _apply_resolution(x, cur, eff)
            if row is not None:
                k["chosen"], k["basis"], k["ambiguous"], k["resolution"] = row, "maintainer_resolution", False, x
            elif stale is not None:
                stale.append({**x, "why": why})
        out.append(k)
    if stale is not None:
        stale.extend({**x, "why": "no advisory row in effect for this disease and place"}
                     for kk, x in resolutions.items() if kk not in used)
    return out


def resolution_warnings(conn) -> list[str]:
    """Records in alert_resolutions.json that no longer apply (CDC's data changed after the check): reported, never a
    violation, so a CDC update never breaks the pipeline. Remove or update them after checking the CDC site."""
    stale: list = []
    resolve_alerts(conn, stale=stale)
    return [f"{RESOLUTIONS_FILE}: {x['disease']} {x['iso']}{' ' + x['area_detail'] if x['area_detail'] else ''} "
            f"{x['effective']} level {x['level']} (checked by {x['verified_by']} on {x['verified_at']}) no longer "
            f"applies: {x['why']}; CDC's data decides" for x in stale]


def latest_alerts(conn, now: datetime | None = None) -> list[dict]:
    """Current row per (disease, iso-or-area, areaDetail) as resolved by resolve_alerts, lifted (解除, level 0) rows
    included. Ties on the `effective` timestamp resolve by download, then CSV row order (_row_order), never by level;
    rows not yet in effect are left out."""
    out = []
    for k in resolve_alerts(conn, now):
        r = k["chosen"]
        name, code = row_area(r, k["iso"])
        out.append({"ts": _ts(r["effective"]), "level": C.LEVEL_OF[r["severity_level"]], "iso": k["iso"], "row": r,
                    "disease": r["alert_disease"], "k": k["iso"] or r["areaDesc"], "basis": k["basis"],
                    "ambiguous": k["ambiguous"], "area_zh": name, "iso_sub": code,
                    "local": bool(name or code)})  # #62: a code without a name is local too
    return out


def alerts_report(conn, now: datetime | None = None) -> list[dict]:
    """`python -m pipeline alerts-report`: for every key, the row in effect, why, and every raw row behind it (#62)."""
    def raw(r):
        return {"id": r["id"], "effective": r["effective"], "level": C.LEVEL_OF.get(r["severity_level"]),
                "severity_level": r["severity_level"], "first_seen": r["first_seen"], "areaDesc": r["areaDesc"],
                "ISO3166": r["ISO3166"], "areaDetail": r["areaDetail"], "listed_in_latest_file": r["last_load"] == latest
                if latest is not None else None, "position": r["seen_pos"], "times_listed": r["seen_count"]}
    latest = latest_load(conn)
    out = []
    for k in resolve_alerts(conn, now):
        d, _, detail, code = k["key"]
        out.append({"disease": d, "iso": k["iso"], "area": k["key"][1], "area_detail": detail, "area_code": code,
                    "level": C.LEVEL_OF[k["chosen"]["severity_level"]], "effective": k["chosen"]["effective"],
                    "basis": k["basis"], "ambiguous": k["ambiguous"], "date_only_tie": k["date_only_tie"],
                    "resolution": {f: k["resolution"][f] for f in ("effective", "level", "source_url", "source_text",
                                                                   "verified_by", "verified_at")} if k["resolution"] else None,
                    "chosen_id": k["chosen"]["id"], "rows": [raw(r) for r in k["rows"]],
                    "not_yet_effective": [r["id"] for r in k["future"]],
                    "withdrawn": [r["id"] for r in k["withdrawn"]]})
    out.sort(key=lambda x: (x["disease"], x["area"], x["area_detail"], x["area_code"]))
    return out


def active_alerts(conn, latest: list[dict] | None = None) -> list[dict]:
    """latest_alerts() without the lifted (解除) keys."""
    return [v for v in (latest if latest is not None else latest_alerts(conn)) if v["level"] > 0]


GLOBAL_SCOPE_FILE = "global_scope.json"
_CDC_PAGE = re.compile(r"^https://(?:www\.)?cdc\.gov\.tw/\S+$")


def global_declarations() -> tuple[dict[tuple, dict], list[str]]:
    """data/manual/global_scope.json -> ({(disease, level): declaration}, problems). A declaration counts only when
    complete: scope "global", the CDC page (https on cdc.gov.tw), CDC's wording, who verified it and when (a date
    not after today), the effective day of the CDC notice that was checked (`effective`, YYYY-MM-DD) and
    `apply_to_unlisted`, when present, true or false. An incomplete or malformed one is ignored (listed in problems,
    which `pipeline validate` reports; that disease + level stays unconfirmed). Whether a valid declaration still
    applies to CDC's current data is decided by declaration_status()."""
    d = C.load_json(C.manual_dir() / GLOBAL_SCOPE_FILE, {}) or {}
    out, problems = {}, []
    for i, x in enumerate(d.get("declarations") or []):
        if not isinstance(x, dict):
            problems.append(f"declarations[{i}]: not an object")
            continue
        miss = [f for f in ("disease", "level", "scope", "source_url", "source_text", "verified_by", "verified_at",
                            "effective") if x.get(f) in (None, "")]
        why = []
        if miss:
            why.append("missing " + ", ".join(miss))
        if x.get("scope") not in (None, "", "global"):
            why.append("scope must be 'global'")
        if x.get("level") not in (None, "") and x.get("level") not in (1, 2, 3):
            why.append("level must be 1, 2 or 3")
        if x.get("source_url") and not _CDC_PAGE.match(str(x["source_url"])):
            why.append("source_url must be an https page on cdc.gov.tw")
        if "apply_to_unlisted" in x and not isinstance(x["apply_to_unlisted"], bool):
            why.append("apply_to_unlisted must be true or false")
        va = str(x.get("verified_at") or "")
        if va:
            try:
                if date.fromisoformat(va) > C.record_day():
                    why.append("verified_at is in the future")
            except ValueError:
                why.append("verified_at must be YYYY-MM-DD")
        ef = x.get("effective")
        if ef not in (None, ""):  # the notice version checked (#62): CDC's effective day of the rows, Asia/Taipei
            try:
                if not isinstance(ef, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", ef):
                    raise ValueError(ef)
                date.fromisoformat(ef)
            except ValueError:
                why.append("effective must be YYYY-MM-DD (the effective day of the CDC notice that was checked)")
        exc = x.get("exclude") or []
        if not isinstance(exc, list) or not all(isinstance(e, str) and re.fullmatch(r"[A-Z]{2}", e) for e in exc):
            why.append("exclude must be a list of upper-case ISO alpha-2 codes")
        if why:
            problems.append(f"declarations[{i}] ({x.get('disease')!r} level {x.get('level')!r}): " + "; ".join(why))
            continue
        out[(C.nfkc(x["disease"]), x["level"])] = dict(x, disease=C.nfkc(x["disease"]), exclude=sorted(set(exc)),
                                                       apply_to_unlisted=x.get("apply_to_unlisted") is True)
    return out, problems


def declaration_status(act: list[dict], decl: dict[tuple, dict]) -> tuple[dict[tuple, dict], list[dict]]:
    """Which valid declarations still describe CDC's data (#62): ({(disease, level): declaration} current, [stale]).

    A declaration covers the one notice version the maintainer checked: the rows of its disease + level whose
    effective day (Asia/Taipei) is its `effective`. It is CURRENT only while the rows in effect (`act`, lifted rows
    excluded) of that version still cover at least C.GLOBAL_MIN_COUNTRIES places. CDC adding, fixing or lifting a few
    places keeps it current (each place still shows exactly what CDC lists); CDC lifting the notice, withdrawing its
    rows, re-issuing it with a new effective day, or a list that collapses below what "worldwide" can mean makes it
    STALE: then it is ignored entirely and reported (validate WARNING, alerts-report stale_declarations), never a
    violation, so a CDC update never breaks the pipeline. Every consumer of the declarations uses this one decision.
    Each stale entry is the declaration plus "why"."""
    current, stale = {}, []
    for k, x in decl.items():
        rows = [a for a in act if (a["disease"], a["level"]) == k]
        # the worldwide notice is the NATIONAL rows of that day; a sub-national row never counts (nor is it marked)
        same = {a["k"] for a in rows if a["ts"].date().isoformat() == x["effective"] and not a["local"]}
        if len(same) >= C.GLOBAL_MIN_COUNTRIES:
            current[k] = x
            continue
        if not rows:
            why = f"Taiwan CDC lists no {k[0]} level {k[1]} notice in effect (lifted or withdrawn)"
        else:
            days = Counter(a["ts"].date().isoformat() for a in rows)
            other = ", ".join(f"{d} ({n})" for d, n in sorted(days.items(), key=lambda t: (-t[1], t[0]))
                              if d != x["effective"])
            why = (f"only {len(same)} place(s) still carry the {x['effective']} notice (fewer than "
                   f"{C.GLOBAL_MIN_COUNTRIES}); rows in effect of that level by effective day: {other}") if same else (
                   f"no national {k[0]} level {k[1]} row in effect carries effective {x['effective']} any more; CDC's rows of "
                   f"that level by effective day: {other}")
        stale.append({**x, "why": why})
    return current, stale


def stale_declarations(conn) -> list[dict]:
    """The valid declarations of global_scope.json that no longer describe CDC's data (declaration_status)."""
    decl, _ = global_declarations()
    return declaration_status(active_alerts(conn), decl)[1]


def global_scope_warnings(conn) -> list[str]:
    """`pipeline validate` WARNING lines for stale declarations (#62). Never a violation."""
    return [f"{GLOBAL_SCOPE_FILE}: {x['disease']} level {x['level']} worldwide declaration for the notice effective "
            f"{x['effective']} (checked by {x['verified_by']} on {x['verified_at']}) no longer matches CDC's data: "
            f"{x['why']}; it is ignored (no worldwide label, nothing added to unlisted places) - check the CDC level "
            f"page and update or remove it" for x in stale_declarations(conn)]


def listed_places(conn, disease: str) -> set[str]:
    """ISO codes CDC's file names for `disease` in any way: any level, lifted (解除), sub-national or not yet in effect.
    Rows CDC withdrew (no longer in the latest file, #56) do not count. Used by apply_to_unlisted (#62): only a place
    with none of these is "not in CDC's country-by-country list"."""
    latest = latest_load(conn)
    territories = _manual("territories.json")
    territories["_name_fix"] = _name_fix()
    out = set()
    for r in conn.execute("SELECT * FROM alerts_raw"):
        if C.nfkc(r["alert_disease"] or "") != disease or withdrawn(r, latest):
            continue
        iso = resolve_iso(r, territories)
        if iso:
            out.add(iso)
    return out


def unlisted_places(conn, x: dict, geo: dict) -> list[str]:
    """Places a confirmed declaration with apply_to_unlisted adds the advisory to (#62): every ISO code of the site's
    country list (countries.json) that CDC's file never names for that disease, except TW (home) and the declaration's
    `exclude`. Sorted; [] when the flag is off."""
    if not x.get("apply_to_unlisted"):
        return []
    listed = listed_places(conn, x["disease"])
    return sorted(i for i in geo if re.fullmatch(r"[A-Z]{2}", i) and i != "TW" and i not in x["exclude"]
                  and i not in listed)


def build_alerts(conn, generated_at: str, names: Names) -> dict:
    latest = latest_alerts(conn)
    act = active_alerts(conn, latest)
    amb = sorted(f"{a['disease']} {a['k']}" for a in latest if a["ambiguous"])
    if amb:  # #62: only CDC's CSV order (or a date-only stamp) separates two levels; see alerts-report --conflicts
        C.log.warning("CDC advisory order ambiguous for %d keys (check on the CDC site): %s", len(amb), "; ".join(amb[:20]))
    # "global" scope (#62) is declared, never inferred: a disease + level is global only when data/manual/
    # global_scope.json holds a verified declaration of CDC's own worldwide wording. Then its rows carry
    # "global": true (except in countries the declaration excludes). A disease + level CDC lists for >= 150 places
    # without such a declaration is only a candidate: its rows stay ordinary national rows and alerts.json "global"
    # lists it with status "unconfirmed" and the count as the evidence. Each country CDC lists keeps exactly the rows
    # CDC lists. By default an advisory is never extended to a place CDC did not list (e.g. Palestine, Åland,
    # Jersey); only a confirmed declaration with apply_to_unlisted (the maintainer read 國家/區域 「全球」 on the CDC
    # level page) gives each place CDC's file never names for that disease one national item, "unlisted": true.
    groups: dict[tuple, list] = {}
    for a in act:
        groups.setdefault((a["disease"], a["level"]), []).append(a)
    decl, problems = global_declarations()
    for p in problems:
        C.log.warning("global_scope.json: %s (ignored)", p)
    count = {k: len({a["k"] for a in g}) for k, g in groups.items()}
    # only a declaration that still describes CDC's data (the notice version checked) applies (#62)
    confirmed, stale = declaration_status(act, decl)
    for x in stale:
        C.log.warning("global_scope.json: %s level %s (effective %s) is stale: %s (ignored)", x["disease"], x["level"],
                      x["effective"], x["why"])
    candidates = {k for k, n in count.items() if n >= C.GLOBAL_MIN_COUNTRIES and k not in confirmed}
    cnames_geo = C.load_json(C.web_data() / "countries.json", {}) or {}
    # apply_to_unlisted (#62): {(disease, level): sorted ISO codes CDC's file never names for that disease}
    unlisted = {k: unlisted_places(conn, x, cnames_geo) for k, x in confirmed.items() if x.get("apply_to_unlisted")}
    glob = []
    for d, lv in sorted(set(confirmed) | candidates):
        # a confirmed entry is dated with the notice version declared (#62); a candidate with its newest row
        g = {"disease": d, "level": lv, "effective": confirmed[(d, lv)]["effective"] if (d, lv) in confirmed
             else max(a["ts"] for a in groups[(d, lv)]).date().isoformat(),
             "countries": count[(d, lv)], "applied_to_all": (d, lv) in unlisted}
        if (d, lv) in confirmed:
            x = confirmed[(d, lv)]
            g.update({"status": "confirmed", "source_url": x["source_url"], "source_text": C.nfkc(x["source_text"]),
                      "verified_by": C.nfkc(x["verified_by"]), "verified_at": x["verified_at"], "excluded": x["exclude"]})
            if (d, lv) in unlisted:
                g["unlisted"] = unlisted[(d, lv)]
        else:
            g.update({"status": "unconfirmed",
                      "basis": f"listed for {count[(d, lv)]} places; no verified Taiwan CDC statement of worldwide "
                               f"scope in data/manual/{GLOBAL_SCOPE_FILE}"})
        glob.append(g)

    cnames_manual = _manual("country_names.json")

    # country names as printed by CDC on rows that carry the alpha-2 themselves (latest wins)
    direct: dict[str, tuple] = {}
    name_fix = _name_fix()
    for r in conn.execute("SELECT ISO3166, areaDesc, areaDesc_EN, effective FROM alerts_raw WHERE ISO3166 != ''"):
        if r["areaDesc"] in name_fix or r["areaDesc_EN"] in name_fix:
            continue  # e.g. 法屬聖馬丁 printed as GP: not a name for GP
        iso = r["ISO3166"].upper()
        if re.fullmatch(r"[A-Z]{2}", iso):
            t = _ts(r["effective"])
            if iso not in direct or t > direct[iso][0]:
                direct[iso] = (t, r["areaDesc"], r["areaDesc_EN"])

    def item(a):
        # #62: area_zh / iso_sub as row_area reads them: an unnamed area has area_zh "" and its code in iso_sub (the
        # pages show it as a local notice whose area is not named); a national row has both "" (never NULL)
        it = {"disease": a["disease"], "level": a["level"], "effective": a["ts"].date().isoformat(),
              "area_zh": a["area_zh"], "area_en": names.area_en(a["area_zh"]) if a["area_zh"] else "",
              "iso_sub": a["iso_sub"]}
        x = confirmed.get((a["disease"], a["level"]))
        # only the national rows of the declared notice version: a row of the same disease + level with another
        # effective day (a re-issue for that place), or a sub-national row even of the same day (a local notice that
        # happens to start with the worldwide one), is an ordinary national / sub-national row (#62)
        if x and a["iso"] not in x["exclude"] and it["effective"] == x["effective"] and not a["local"]:
            it["global"] = True
        return it

    def sort_key(it):
        return (-it["level"], _neg(it["effective"]), it["disease"], it["area_zh"])

    countries: dict[str, dict] = {}
    unmapped: dict[str, dict] = {}

    def country(iso):
        c = countries.get(iso)
        if c is None:
            d = direct.get(iso)
            zh = (d[1] if d else "") or cnames_manual.get(iso, {}).get("zh") or cnames_geo.get(iso, {}).get("zh") or iso
            en = (cnames_manual.get(iso, {}).get("en") or cnames_geo.get(iso, {}).get("en")
                  or (C.clean_en_name(d[2]) if d else "") or zh)
            c = countries[iso] = {"name_zh": zh, "name_en": en, "max_level": 0, "alerts": []}
        return c

    for a in act:
        it = item(a)
        if a["iso"]:
            c = country(a["iso"])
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
    # apply_to_unlisted (#62): one national item per place CDC's file never names for the disease, dated with the
    # notice version the declaration covers (only a current declaration gets here)
    for (d, lv), isos in unlisted.items():
        eff = confirmed[(d, lv)]["effective"]
        for iso in isos:
            c = country(iso)
            c["alerts"].append({"disease": d, "level": lv, "effective": eff, "area_zh": "", "area_en": "", "iso_sub": "",
                                "global": True, "unlisted": True})
            c["max_level"] = max(c["max_level"], lv)
    for c in list(countries.values()) + list(unmapped.values()):
        c["alerts"].sort(key=sort_key)
    countries = dict(sorted(countries.items()))
    unmapped_list = sorted(unmapped.values(), key=lambda c: (-c["max_level"], c["name_zh"]))

    return {"generated_at": generated_at, "levels": LEVELS, "diseases": {},  # diseases filled by export_all
            "global": glob, "country_count": len(countries), "countries": countries, "unmapped": unmapped_list}


def global_unlisted_report(alerts: dict, names: Names | None = None) -> list[dict]:
    """`alerts-report` global_unlisted (#62): per confirmed declaration with apply_to_unlisted, the disease, level, its
    source and the places CDC's country-by-country list leaves out (ISO, Chinese and English name) — the list the
    maintainer forwards to Taiwan CDC."""
    dis = alerts.get("diseases") or {}
    out = []
    for g in alerts.get("global") or []:
        if g.get("status") != "confirmed" or not g.get("applied_to_all"):
            continue
        cs = alerts.get("countries") or {}
        en = names.disease(g["disease"]) if names else (dis.get(g["disease"]) or {}).get("en")
        out.append({"disease": g["disease"], "disease_en": en or g["disease"],
                    "level": g["level"], "source_url": g["source_url"], "source_text": g["source_text"],
                    "verified_by": g["verified_by"], "verified_at": g["verified_at"],
                    "places_listed_by_cdc": g["countries"], "excluded": g.get("excluded") or [],
                    "places": [{"iso": i, "zh": (cs.get(i) or {}).get("name_zh") or i,
                                "en": (cs.get(i) or {}).get("name_en") or i} for i in g.get("unlisted") or []]})
    return out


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


_check_cache: dict[tuple, list] = {}


def translation_text_hash(t: dict | None) -> str:
    """Hash of a stored digest translation's text (what a review in translation_reviews accepts)."""
    return _translation_hash(t)


def held_translations(conn, trans: dict | None = None) -> dict[str, list]:
    """{content_hash: [(field, notes)]} for stored digest translations that fail the high-risk fact checks
    (factcheck.digest_checks: numbers, months, units, contact details, polarity, obligation / prohibition, place /
    number attribution) and that no person accepted (translation_reviews, kind "digest", for that exact text).
    Such a translation is not published: the export shows CDC's Chinese (ai: false), the overview payload uses the
    Chinese, and `pending` offers the item for translation again (#53, Chinese original first). A translation that
    got in before a rule existed, or by hand, is caught here too."""
    from . import factcheck
    trans = db.get_translations(conn) if trans is None else trans
    if not trans:
        return {}
    ok = db.reviewed(conn, "digest")
    out = {}
    for r in conn.execute("SELECT content_hash, headline, description FROM epidemics"):
        t = trans.get(r["content_hash"])
        if not t:
            continue
        th = _translation_hash(t)
        k = (r["content_hash"], th)
        if k not in _check_cache:
            _check_cache[k] = factcheck.digest_checks(r["headline"], r["description"], t)
        if _check_cache[k] and k not in ok:
            out[r["content_hash"]] = _check_cache[k]
    return out


def published_translations(conn) -> dict:
    """db.get_translations without the held ones (held_translations): what the site, the overview payload and the
    overview fingerprint use."""
    trans = db.get_translations(conn)
    held = held_translations(conn, trans)
    return {k: v for k, v in trans.items() if k not in held}


def overview_fingerprint_v2(rows, trans: dict) -> str:
    """Previous fingerprint (stored as "v2:..."): every row as id + content_hash + a hash of its translation."""
    return "v2:" + C.sha1(*sorted(f"{r['id']}:{r['content_hash']}:{_translation_hash(trans.get(r['content_hash']))}"
                                 for r in rows))


OVERVIEW_MAX_NOTICES = 80  # notices per country handed to the model (newest first)


def overview_payload(iso: str, rows, trans: dict, geo: dict | None = None) -> dict:
    """Exactly what the model receives for one country's overview (gemini.SYS_OVERVIEW, `pipeline pending`):
    country names, the number of notices in the two-year window and the newest OVERVIEW_MAX_NOTICES of them in order,
    each as date, disease and a one-line Chinese summary (the stored summary_zh, else the first sentence of CDC's
    description)."""
    if geo is None:
        geo = C.load_json(C.web_data() / "countries.json", {}) or {}
    items = []
    for r in rows[:OVERVIEW_MAX_NOTICES]:
        t = trans.get(r["content_hash"])
        items.append({"date": _day(r["effective"]), "disease": r["disease"],
                      "summary": (t and t["summary_zh"]) or first_sentence(r["description"], r["headline"], 80)})
    return {"iso": iso, "name_zh": geo.get(iso, {}).get("zh", iso), "name_en": geo.get(iso, {}).get("en", iso),
            "notice_count": len(rows), "notices": items}


def overview_fingerprint(rows, trans: dict, iso: str, geo: dict | None = None) -> str:
    """Fingerprint of what an overview is made from (#55), stored as overviews.items_hash ("v3:..."): the exact payload
    the model receives (overview_payload: names, count, order, dates, diseases, summaries; a notice ageing out of the
    two-year window changes it) plus the CDC version (id:content_hash) of each notice in it, so a correction CDC
    publishes under the same id, or a revised Chinese summary, changes it. Text the model never sees (the English
    translations of the notices, notices beyond the newest OVERVIEW_MAX_NOTICES other than through the count) does not."""
    p = overview_payload(iso, rows, trans, geo)
    return "v3:" + C.sha1(json.dumps(p, ensure_ascii=False, sort_keys=True),
                          *(f"{r['id']}:{r['content_hash']}" for r in rows[:OVERVIEW_MAX_NOTICES]))


def overview_source(iso: str, rows, trans: dict, geo: dict | None = None) -> str:
    """What an overview's facts may come from (#53, factcheck.overview_notes): the payload the model receives (notice
    count, each notice's date written as 2026年3月2日, disease and Chinese summary), CDC's own headline and text of
    those notices, and the two-year window the count covers."""
    p = overview_payload(iso, rows, trans, geo)
    parts = [f"近兩年 2年 notice_count {p['notice_count']} 則"]
    for it, r in zip(p["notices"], rows[:OVERVIEW_MAX_NOTICES]):
        y, m, d = (it["date"] + "--").split("-")[:3]
        parts.append(f"{int(y)}年{int(m)}月{int(d)}日 {it['disease']} {it['summary']} {r['headline'] or ''} {r['description'] or ''}"
                     if y.isdigit() and m.isdigit() and d.isdigit() else f"{it['disease']} {it['summary']}")
    return "\n".join(parts)


def held_overviews(conn, rows_by_iso: dict, trans: dict, geo: dict | None = None) -> dict[str, list[str]]:
    """{iso: notes} for stored overviews whose numbers do not come from what they were written from
    (factcheck.overview_notes, #53) and that no person accepted (translation_reviews, kind "overview", for that exact
    zh + en). Such an overview is not published: the export shows the CDC notices instead, as for a stale one."""
    from . import factcheck
    if geo is None:
        geo = C.load_json(C.web_data() / "countries.json", {}) or {}
    ok = db.reviewed(conn, "overview")
    out = {}
    for o in conn.execute("SELECT iso, zh, en FROM overviews"):
        rs = rows_by_iso.get(o["iso"])
        if not rs or not o["zh"] or not o["en"]:
            continue
        th = overview_text_hash(o["zh"], o["en"])
        k = ("ov", o["iso"], th, overview_fingerprint(rs, trans, o["iso"], geo))
        if k not in _check_cache:
            _check_cache[k] = factcheck.overview_notes(overview_source(o["iso"], rs, trans, geo), o["zh"], o["en"])
        if _check_cache[k] and (o["iso"], th) not in ok:
            out[o["iso"]] = _check_cache[k]
    return out


def overview_text_hash(zh: str, en: str) -> str:
    """Hash of an overview's text (what a review in translation_reviews, kind "overview", accepts)."""
    return C.sha1(C.nfkc(zh or ""), C.nfkc(en or ""))[:16]


def overview_current(o, rows, trans: dict, iso: str, geo: dict | None = None) -> bool:
    """Whether the stored overview `o` (an overviews row) was made from exactly what the model would receive now: its
    "v3:" fingerprint equals the current one. Older fingerprints ("v2:", and the first id + content_hash form,
    overview_hash / overview_fingerprint_v2) never recorded what the model was given (dates, diseases, Chinese
    summaries, country names, the count; a change later on the overview's own day went unnoticed), so such an
    overview is never current: the country is offered for a new overview and the export shows the CDC fallback (#55)."""
    if not o:
        return False
    h = o["items_hash"] or ""
    return h.startswith("v3:") and h == overview_fingerprint(rows, trans, iso, geo)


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
    all_trans = db.get_translations(conn)
    held = held_translations(conn, all_trans)
    if held:
        C.log.warning("translations held back by the fact check (Chinese shown until fixed or reviewed): %d", len(held))
    trans = {k: v for k, v in all_trans.items() if k not in held}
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
    geo = C.load_json(C.web_data() / "countries.json", {}) or {}
    ov_held = held_overviews(conn, src_rows, trans, geo)
    if ov_held:
        C.log.warning("overviews held back by the fact check (CDC notices shown until fixed or reviewed): %s",
                      " ".join(sorted(ov_held)))
    overviews = {}
    for iso in sorted(by_c):
        its = by_c[iso]
        o = ov_rows.get(iso)
        current = bool(o and o["zh"] and o["en"] and overview_current(o, src_rows.get(iso, []), trans, iso, geo))
        if current and iso not in ov_held:
            overviews[iso] = {"zh": o["zh"], "en": o["en"], "items": len(its), "updated": o["updated"], "ai": True}
        else:
            # no AI overview, or one made from items CDC has since corrected, added or removed, or from a translation
            # corrected since (#55): never publish it beside the new items; fall back to the CDC notices themselves.
            # A current one whose numbers do not come from its notices (held_overviews, #53) falls back the same way.
            pending = bool(o and o["zh"] and o["en"])
            held = current and iso in ov_held
            overviews[iso] = {
                "zh": ("AI 概況待人工確認（數字與疾管署公告不符），請以下方疾管署公告為準。" if held
                       else "AI 概況更新中（疾管署更正或新增公告），請以下方疾管署公告為準。" if pending else "")
                      + f"近兩年共 {len(its)} 則疫情摘要，最新為「{its[0]['headline_zh']}」。",
                "en": ("AI overview held for review (its figures do not match the CDC notices); rely on the CDC "
                       "notices below. " if held
                       else "AI overview being updated (Taiwan CDC corrected or added a notice); rely on the CDC "
                       "notices below. " if pending else "")
                      + f"{len(its)} epidemic digests in the past two years; latest: {its[0]['headline_en']}.",
                "items": len(its), "updated": C.today().isoformat(), "ai": False}
            if pending:
                overviews[iso]["pending"] = True
            if held:
                overviews[iso]["held"] = True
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


# ------------------------------------------------------- per-country excerpts of multi-country notices (#58)
# One CDC notice can cover several countries (the CSV row's ISO list = its official scope) while its one-line summary is
# about one of them. For the country cards, each listed country gets the sentences of the official Chinese text that
# name it, by rule; English only when the stored translation has a matching passage that passes a check. Every
# excerpt is a verbatim slice of the stored text (validate checks that), never a rewrite. No excerpt → the card shows
# the "multi-country report" note and the link to the full text.
EXCERPT_ALIASES = {  # names the notices use besides countries.json (zh, en)
    "US": (["美國"], ["United States", "USA", "U.S."]), "GB": (["英國"], ["United Kingdom", "UK", "Britain"]),
    "KR": (["韓國", "南韓"], ["South Korea", "Republic of Korea"]), "KP": (["北韓"], ["North Korea"]),
    "CD": (["剛果民主共和國", "剛果(金)", "民主剛果", "DRC"], ["Democratic Republic of the Congo", "DR Congo", "DRC"]),
    "CG": (["剛果共和國", "剛果(布)"], ["Republic of the Congo"]), "AU": (["澳洲", "澳大利亞"], ["Australia"]),
    "CZ": (["捷克"], ["Czechia", "Czech Republic"]), "AE": (["阿聯", "阿拉伯聯合大公國"], ["United Arab Emirates", "UAE"]),
    "SA": (["沙烏地阿拉伯", "沙國"], ["Saudi Arabia"]), "NL": (["荷蘭"], ["Netherlands"]), "PH": (["菲律賓"], ["Philippines"]),
    "MM": (["緬甸"], ["Myanmar"]), "LA": (["寮國"], ["Laos"]), "CN": (["中國大陸", "中國"], ["China", "Mainland China"]),
    "VN": (["越南"], ["Vietnam", "Viet Nam"]), "DO": (["多明尼加"], ["Dominican Republic"]), "TR": (["土耳其"], ["Türkiye", "Turkey"]),
}
_RADICAL = {"⺠": "民", "⻔": "門", "⻑": "長", "⻄": "西", "⻘": "青", "⻝": "食", "⻢": "馬", "⻤": "鬼"}


def _fold1(text: str) -> str:
    """Same-length fold for name matching: CJK radical look-alikes → the normal character (offsets stay valid)."""
    out = []
    for ch in text:
        if ch in _RADICAL:
            ch = _RADICAL[ch]
        elif 0x2F00 <= ord(ch) <= 0x2FDF:
            n = unicodedata.normalize("NFKC", ch)
            ch = n if len(n) == 1 else ch
        out.append(ch)
    return "".join(out)


def excerpt_names(countries: dict | None = None) -> dict[str, tuple[list[str], list[str]]]:
    """iso → (Chinese names, English names) for matching: countries.json (zh / en) + EXCERPT_ALIASES."""
    if countries is None:
        countries = C.load_json(C.web_data() / "countries.json", {}) or {}
    out: dict[str, tuple[list[str], list[str]]] = {}
    for iso, c in countries.items():
        if re.fullmatch(r"[A-Z]{2}", iso) and isinstance(c, dict):
            out[iso] = ([x for x in [c.get("zh")] if x], [x for x in [c.get("en")] if x])
    for iso, (zh, en) in EXCERPT_ALIASES.items():
        z, e = out.setdefault(iso, ([], []))
        z.extend(x for x in zh if x not in z)
        e.extend(x for x in en if x not in e)
    return out


def _matcher(names: dict, lang: int):
    """Regex over every country name of one language; longest first, so 印度尼西亞 is not 印度 and the DRC not CG."""
    pairs = sorted({(n, iso) for iso, v in names.items() for n in v[lang] if len(n) >= 2}, key=lambda p: -len(p[0]))
    owner = {}
    for n, iso in pairs:
        owner.setdefault(n, iso)
    alt = "|".join(re.escape(n) for n in owner)
    rx = re.compile(alt) if lang == 0 else re.compile(rf"(?<![A-Za-z])(?:{alt})(?![A-Za-z])")
    return rx, owner


def _mentions(rx, owner, text: str) -> set[str]:
    return {owner[m.group(0)] for m in rx.finditer(_fold1(text))}


_ANAPHORA = re.compile(r"^\s*(另|此外|而)?(該國|該州|該地|當地|其|同時該國)")
_CONTINUES = re.compile(r"^\s*(目前|累計|截至|另|此外|該國|該州|該地|當地|當局|其中|同時)")  # a paragraph that goes on about the same place


def _zh_units(text: str) -> list[str]:
    """Sentences of the Chinese text (ending in 。！？), verbatim, whitespace kept at the end of each."""
    return [u for u in re.findall(r"[^。！？]+[。！？]?\s*", text) if u.strip()]


def _paragraphs(text: str) -> list[str]:
    """Paragraphs: CDC separates them with a space or line break after the full stop."""
    return [p for p in re.split(r"(?<=[。！？])\s+", text) if p.strip()]


def _en_units(text: str) -> list[str]:
    return [u for u in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9“\"(])", text) if u.strip()]


def _nums(text: str, zh: bool) -> set[int]:
    """Whole numbers of 100 or more, not dates (12/5) or decimals; 4萬1,515 → 41515."""
    out = set()
    pat = r"(?<![\d./,])(\d+(?:,\d{3})*)(?:萬(\d+(?:,\d{3})*)?)?(?![\d/]|[.,]\d)" if zh else r"(?<![\d./,])(\d+(?:,\d{3})*)(?![\d/]|[.,]\d)"
    for m in re.finditer(pat, text):
        v = int(m.group(1).replace(",", ""))
        if zh and "萬" in m.group(0):
            v = v * 10000 + int((m.group(2) or "0").replace(",", ""))
        if v >= 100:
            out.add(v)
    return out


def country_excerpt(desc_zh: str, desc_en: str, iso: str, listed: list[str], names: dict, rx=None) -> dict | None:
    """{"zh": [segments], "en": [segments]} for one listed country of a multi-country notice, or None.

    zh: a paragraph that names `iso` and no other listed country, whole (with the paragraphs right after it that name
    no listed country and open as a continuation: 目前 / 累計 / 另 / 該國 …); in a paragraph that names several, the
    sentences that name `iso` plus a directly following sentence that refers back to it (該國 / 當地 …) and names no
    other listed country. en: the run of translated sentences from one that names `iso` up to the next that names
    another listed country — kept only when the zh excerpt exists and both contain the same numbers of 100 or more.
    """
    rz, oz = rx[0] if rx else _matcher(names, 0)
    re_, oe = rx[1] if rx else _matcher(names, 1)
    others = set(listed) - {iso}
    segs: list[str] = []
    whole = False  # the previous paragraph was about `iso` alone: a following paragraph naming no country continues it
    for para in _paragraphs(desc_zh or ""):
        men = _mentions(rz, oz, para)
        if (iso in men and not (men & others)) or (whole and not (men & set(listed)) and _CONTINUES.match(para)):
            segs.append(para.strip())
            whole = True
            continue
        whole = False
        if iso not in men:
            continue
        take = False
        for u in _zh_units(para):
            um = _mentions(rz, oz, u)
            if iso in um or (take and not (um & others) and _ANAPHORA.match(u)):
                segs.append(u.strip())
                take = True
            else:
                take = False
    if not segs:
        return None
    en: list[str] = []
    run = False
    for u in _en_units(desc_en or ""):
        um = _mentions(re_, oe, u)
        if iso in um:
            run = True
        elif um & others:
            run = False
        if run:
            en.append(u.strip())
    if en and _nums("".join(segs), True) != _nums(" ".join(en), False):
        en = []  # the translation does not line up with the Chinese excerpt: no English excerpt
    return {"zh": segs, "en": en}


def country_excerpts(items: list[dict], names: dict | None = None) -> dict[str, dict]:
    """{item id: {iso: {"zh": [..], "en": [..]}}} for the multi-country items of build_epidemics()."""
    names = names if names is not None else excerpt_names()
    rx = (_matcher(names, 0), _matcher(names, 1))
    out: dict[str, dict] = {}
    for it in items:
        listed = list(it.get("countries") or [])
        if len(listed) < 2:
            continue
        per = {}
        for iso in listed:
            ex = country_excerpt(it.get("description_zh") or "", it.get("description_en") or "", iso, listed, names, rx)
            if ex:
                per[iso] = ex
        if per:
            out[it["id"]] = per
    return out


def add_country_excerpts(items: list[dict], details: dict[str, dict], names: dict | None = None) -> None:
    """Put each country's excerpt into its own epidemics/<ISO>.json entry: {"zh", "en", "excerpt": {"zh": [segments],
    "en": [segments]}} (en may be empty). The country card loads that file only when it shows a multi-country item."""
    for iid, per in country_excerpts(items, names).items():
        for iso, ex in per.items():
            entry = details.get(iso, {}).get(iid)
            if entry is not None:
                entry["excerpt"] = ex


def widen_epidemics(index: dict, details: dict[str, dict]) -> None:
    """Full-width punctuation in the Chinese texts people read. The last step before writing: the database, the
    translation hashes and the fact checks keep the NFKC text."""
    for it in index["items"]:
        C.widen(it, "summary_zh", "summary_en")
    for o in index["overviews"].values():
        C.widen(o)
    for body in details.values():
        for entry in body.values():
            raw = {k: entry.get(k) or "" for k in ("zh", "en")}
            C.widen(entry)
            for k, segs in (entry.get("excerpt") or {}).items():
                # widths change, lengths do not: cut each segment out of the new text at its old place, so that it
                # stays a part of that text (the English side is Chinese too while there is no translation)
                at = [raw[k].find(s) for s in segs]
                entry["excerpt"][k] = [entry[k][i:i + len(s)] if i >= 0 else s for i, s in zip(at, segs)]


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
    if not day:  # nothing stored: unknown times stay unknown, never the export time (#56)
        info = source_clock(dict(st, ok=0, fetched_at=st.get("fetched_at") or (previous or {}).get("fetched_at"),
                                 reason=st.get("reason") or "no flight data has been fetched yet",
                                 url=st.get("url") or (previous or {}).get("source")), C.FLIGHT_PAGE_URL)
        info["date"] = (previous or {}).get("date") or None
        return None, info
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
    # fetched_at: when the published day was downloaded (its rows' time), not the last attempt
    info = source_clock(dict(st, fetched_at=fetched or st.get("fetched_at"), ok=1 if ok else 0, reason=reason,
                             url=out["source"]), C.FLIGHT_PAGE_URL, {"from": day, "to": day})
    info["date"] = day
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
def error_code(reason: str | None) -> str:
    """meta.json sources.<id>.error: a short machine code for why the latest attempt failed (#56); `reason` keeps the
    full text."""
    r = (reason or "").lower()
    if not r:
        return "unknown"
    if r.startswith("crash"):
        return "crash"
    if "older than the snapshot" in r:  # a 200 answer with an older copy of the file (#56)
        return "rolled_back"
    if "fewer rows" in r or "smaller than" in r or "shrunk" in r:
        return "shrunk"
    if r.startswith("rejected") or "header mismatch" in r or "truncated" in r or "malformed" in r or "no data rows" in r:
        return "rejected"
    if r.startswith("download failed") or "timeout" in r or "timed out" in r or r.startswith("http "):
        return "download_failed"
    if "not set" in r or "no key" in r:
        return "not_configured"
    if "never" in r or "no flight data" in r:
        return "never_fetched"
    if "static" in r or "fallback" in r:
        return "fallback"
    if "latest flight data is from" in r:
        return "old_day"
    return "failed"


def source_clock(st: dict, default_url: str, period: dict | None = None) -> dict:
    """One meta.json sources.<id> entry with its four clocks kept apart (#56):

    - attempted_at: the last download attempt, successful or not (null when none was ever recorded);
    - fetched_at: the last *successful* download (null when there never was one). A failed attempt leaves it alone,
      and it is never filled in with the export time or a file's time, so a re-export of an old snapshot does not look
      fresh;
    - changed_at: the last successful download whose content differed from the one before (omitted when unknown);
    - period: {from, to}, the dates the data itself covers (omitted when unknown).

    ok: whether the latest attempt succeeded (false, error "never_fetched", when none ever did); error / reason: why
    not. degraded: true whenever the published snapshot is not a successful download of the latest attempt (failed,
    or never fetched): every screen, export and the mirror mark it as reused data."""
    st = st or {}
    fetched = st.get("fetched_at") or None
    attempted = st.get("attempted_at") or None
    ok = bool(st.get("ok", 1)) if st else False
    reason = st.get("reason")
    if not fetched and ok:  # no successful download on record (first run without a snapshot, or loaded from disk)
        ok, reason = False, reason or "never fetched successfully"
    info = {"url": st.get("url") or default_url, "fetched_at": fetched, "attempted_at": attempted, "ok": ok}
    if st.get("changed_at"):
        info["changed_at"] = st["changed_at"]
    if st.get("hold_sha256"):  # an older copy of the file is being held back (#56 rollback hold)
        info["rollback_hold"] = {"since": st.get("hold_since"), "sha256": st["hold_sha256"],
                                 "attempts": int(st.get("hold_attempts") or 0)}
    if st.get("accepted_rollback_at"):  # the last time such a copy was accepted as CDC's withdrawal
        info["accepted_rollback_at"] = st["accepted_rollback_at"]
    if period and period.get("from") and period.get("to"):
        info["period"] = {"from": period["from"], "to": period["to"]}
    if not ok:
        info["error"] = "never_fetched" if not fetched and not attempted else error_code(reason)
        info["reason"] = reason or "unknown"
    info["degraded"] = (not ok) or not fetched
    return info


def cdc_source_info(st: dict, default_url: str, period: dict | None = None) -> dict:
    """meta.json sources.alerts / sources.epidemics (source_clock + rows)."""
    info = source_clock(st, default_url, period)
    info["rows"] = (st or {}).get("rows") or 0
    return info


def _alerts_period(alerts: dict) -> dict:
    days = [a.get("effective") for c in list((alerts.get("countries") or {}).values()) + list(alerts.get("unmapped") or [])
            for a in c.get("alerts") or [] if a.get("effective")]
    return {"from": min(days), "to": max(days)} if days else {}


def _epid_period(epid: dict) -> dict:
    days = [i.get("date") for i in epid.get("items") or [] if i.get("date")]
    return {"from": epid.get("window_start") or min(days), "to": max(days)} if days else {}


# alerts.json "source": the download record of the CDC levels, copied from meta.json sources.alerts (#41 r4)
ALERTS_SOURCE_KEYS = ("fetched_at", "attempted_at", "ok", "degraded")


def build_meta(conn, generated_at: str, alerts: dict, epid: dict, flights_info: dict) -> dict:
    """generated_at is the publish (export) time only; each source's own clocks are in sources.<id> (#56)."""
    sa, se = db.get_source_state(conn, "alerts"), db.get_source_state(conn, "epidemics")
    cs = alerts["countries"].values()
    sources = {
        "alerts": cdc_source_info(sa, C.ALERTS_URL, _alerts_period(alerts)),
        "epidemics": cdc_source_info(se, C.EPID_URL, _epid_period(epid)),
        "flights": flights_info,
    }
    return {
        "generated_at": generated_at, "model": C.model_name(),
        "sources": sources,
        # the sources whose published snapshot is reused (latest update failed, or never fetched)
        "degraded": [k for k, v in sources.items() if v.get("degraded")],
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
    # #41 r4: alerts.json carries its own download record (the same values as meta.json sources.alerts), so a page
    # that could not read meta.json still tells a snapshot reused after a failed or never-successful download (an
    # empty one is then no evidence of "no notices") from a fresh one
    alerts["source"] = {k: meta["sources"]["alerts"].get(k) for k in ALERTS_SOURCE_KEYS}

    C.write_json(out_dir / "alerts.json", alerts)
    add_country_excerpts(epid_full["items"], epid_details)  # #58
    widen_epidemics(epid, epid_details)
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
