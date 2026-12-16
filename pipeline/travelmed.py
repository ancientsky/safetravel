"""Taiwan CDC travel medicine open data (od.cdc.gov.tw, monthly): travel clinics, their opening hours and the
per-country "travel prescription" (vaccines, preventive advice, prevalent diseases).

    fetch()   download the three CSVs into data/raw/travelmed/ (keeps the previous file when a download looks wrong)
    build()   parse them into web/data/travelmed.json (docs/DATA_CONTRACT.md); English from data/manual/travelmed_en.json

Run in GitHub Actions only (no network to cdc.gov.tw from the dev sandbox). Never blocks the data update.
od.cdc.gov.tw (like data.gov.tw) does not answer GitHub-hosted runners (connect timeout, 2026-11): files placed in
data/raw/travelmed/ by hand are kept and used; a connect failure skips the remaining files so a run loses ~8 s, not 90.
The full per-country text comes from the www.cdc.gov.tw web pages instead (travelmed_pages.py), which runners can reach.
"""
from __future__ import annotations

import csv
import hashlib
import io
import re
from pathlib import Path
from urllib.parse import urlparse

from . import common as C
from . import http

SOURCES = {
    # name: (url, file, columns that must be in the header, minimum data rows)
    "clinics": ("https://od.cdc.gov.tw/quarantine/TMClinicsList.csv", "TMClinicsList.csv",
                ["醫事機構代碼", "合約醫院名稱", "所在縣市"], 10),
    "hours": ("https://od.cdc.gov.tw/quarantine/ClinicsTime.csv", "ClinicsTime.csv",
              ["醫事機構代碼", "星期", "時段"], 50),
    "prescription": ("https://od.cdc.gov.tw/quarantine/TMPrescription.csv", "TMPrescription.csv",
                     ["疾病", "疫苗"], 200),
}
def raw_dir() -> Path:
    return C.ROOT / "data" / "raw" / "travelmed"


def _norm(s: str) -> str:
    return C.nfkc(s or "").replace(" ", "").strip()


def check(body: bytes, columns: list[str], min_rows: int) -> tuple[int, str | None]:
    """(data rows, problem or None): UTF-8 (BOM allowed), a header holding every expected column, enough rows."""
    try:
        text = body.decode("utf-8-sig")
    except UnicodeDecodeError:
        try:
            text = body.decode("cp950")
        except UnicodeDecodeError:
            return 0, "not UTF-8 / Big5 text"
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        return 0, "empty file"
    head = [_norm(h) for h in rows[0]]
    missing = [c for c in columns if not any(_norm(c) in h for h in head)]
    if missing:
        return 0, f"header lacks {', '.join(missing)}"
    n = sum(1 for r in rows[1:] if any(x.strip() for x in r))
    if n < min_rows:
        return n, f"only {n} rows (expected at least {min_rows})"
    return n, None


def fetch(session=None) -> dict:
    """Download the three files; each is replaced only when the new copy passes check()."""
    st = {"url": SOURCES["prescription"][0], "ok": False, "fetched_at": C.iso_ts(), "reason": None, "files": {}}
    d = raw_dir()
    d.mkdir(parents=True, exist_ok=True)
    problems = []
    unreachable = False
    for name, (url, fname, cols, min_rows) in SOURCES.items():
        if unreachable:  # one host for all three: do not spend another connect timeout per file
            problems.append(f"{name}: skipped (host unreachable)")
            continue
        try:
            body = http.get(url, session=session, tries=1, timeout=(8, 60)).content
            n, problem = check(body, cols, min_rows)
            if problem:
                raise ValueError(problem)
            (d / fname).write_bytes(body)
            st["files"][name] = n
        except Exception as e:  # network / format trouble: keep the previous file, report, carry on
            unreachable = unreachable or "Connect" in type(e).__name__ or "Connect" in str(e)
            problems.append(f"{name}: {type(e).__name__}: {e}")
            C.log.warning("travel medicine %s not refreshed: %s", name, e)
    st["ok"] = not problems
    st["reason"] = "; ".join(problems) or None
    C.log.info("travel medicine: %s", st["files"])
    return st


# ------------------------------------------------------------------- https for the clinics' own websites
# CDC's list gives most hospital websites as http://. During the data update each such address is tried over https;
# where the same address answers there, travelmed.json carries the https link. The answers are kept in
# data/raw/travelmed/https_probe.json, so an offline build gives the same result and a site is asked about once a
# month, not twice a day. The pages show a "not encrypted" note next to links that stay http.
PROBE_FILE = "https_probe.json"
PROBE_TIMEOUT = (5, 8)
PROBE_WORKERS = 8
PROBE_OK_DAYS = 30      # a working https address is checked again after a month
PROBE_FAIL_DAYS = 7     # one that did not work is tried again after a week
PROBE_DROP_AFTER = 3    # a working one goes back to http only after this many failed checks in a row (one per run)


def _to_https(u: str) -> str:
    return "https://" + u[len("http://"):]


def _probe_one(url: str) -> tuple[bool, str]:
    """True when the same address answers 200 over https with a valid certificate and is still https after redirects."""
    try:
        r = http.new_session().get(_to_https(url), timeout=PROBE_TIMEOUT, stream=True, allow_redirects=True)
        try:
            status, final = r.status_code, r.url
        finally:
            r.close()
    except Exception as e:  # no TLS, bad certificate, timeout, refused, redirect loop …
        return False, type(e).__name__
    if status != 200:
        return False, f"HTTP {status}"
    if not str(final).lower().startswith("https://"):
        return False, "redirects to http"
    return True, ""


def load_probe(raw: Path | None = None) -> dict:
    return (C.load_json((raw or raw_dir()) / PROBE_FILE, {}) or {}).get("urls", {})


def confirmed_https() -> set[str]:
    """http:// addresses a person has opened over https from a network in Taiwan (data/manual/clinic_https.json).
    Several government and military hospital sites refuse connections from GitHub's servers abroad (HTTP 403,
    timeouts), so the automatic check cannot see that their https works; this list settles those by hand."""
    d = C.load_json(C.manual_dir() / "clinic_https.json", {}) or {}
    return {u for u in (d.get("confirmed") or {}) if isinstance(u, str) and u.lower().startswith("http://")}


def probe_https(raw: Path | None = None, today: str | None = None, probe=_probe_one) -> dict:
    """Try the clinics' http:// websites over https and record the answers. Never raises; returns counts."""
    from concurrent.futures import ThreadPoolExecutor
    from datetime import date

    raw = raw or raw_dir()
    st = {"checked": 0, "https": 0, "http": 0}
    src = raw / FILES["clinics"]
    if not src.exists():
        return st
    by_hand = confirmed_https()   # settled by a person: not asked again
    urls = sorted({u for u in (_href(_col(r, "合約醫院網站")) for r in _rows(src)) if u.lower().startswith("http://")} - by_hand)
    old = load_probe(raw)
    day = today or C.iso_ts()[:10]

    def age(entry: dict) -> int:
        try:
            return (date.fromisoformat(day) - date.fromisoformat(entry.get("checked", ""))).days
        except ValueError:
            return 10 ** 6

    def due(u: str) -> bool:
        e = old.get(u)
        if not e:
            return True
        if e.get("https"):
            return bool(e.get("fails")) or age(e) >= PROBE_OK_DAYS
        return age(e) >= PROBE_FAIL_DAYS

    todo = [u for u in urls if due(u)]
    results = {}
    if todo:
        with ThreadPoolExecutor(max_workers=PROBE_WORKERS) as pool:
            results = dict(zip(todo, pool.map(probe, todo)))
    new = {}
    for u in urls:
        e = dict(old.get(u) or {})
        if u in results:
            ok, why = results[u]
            st["checked"] += 1
            if ok:
                e = {"https": True, "checked": day}
            elif e.get("https") and int(e.get("fails", 0)) + 1 < PROBE_DROP_AFTER:
                e = {"https": True, "checked": e.get("checked", day), "fails": int(e.get("fails", 0)) + 1, "reason": why}
            else:
                e = {"https": False, "checked": day, "reason": why}
        new[u] = e
        st["https" if e.get("https") else "http"] += 1
    if new != old:
        C.write_json(raw / PROBE_FILE, {"note": "https check of the clinics' http:// websites (pipeline/travelmed.py probe_https)", "urls": new}, indent=1)
    C.log.info("clinic websites: %d http links, %d answer over https, %d checked this run", len(urls), st["https"], st["checked"])
    return st


# ------------------------------------------------------------------- build web/data/travelmed.json
FILES = {name: fname for name, (_u, fname, _c, _m) in SOURCES.items()}
DIS_GROUPS = {"蟲媒傳染": "vector", "食物或飲水傳染": "food", "接觸傳染": "contact", "其他類": "other"}
ADV_GROUPS = {"預防蚊蟲叮咬-建議": "bites", "注意飲食安全-建議": "food", "避免接觸動物-建議": "animals",
              "感染血吸蟲風險-建議": "water", "其他類-建議": "other"}
VAX_GROUP = "預防接種規定及建議"
DIS_MAIN = "當地其他相關疾病"
LEVEL_MAIN = "國際旅遊疫情建議等級"  # duplicates alerts.json (the live CDC advisory feed): not exported
QUAL = re.compile(r"^(.+?)\((.+)\)$")
SLOTS = {"早": 0, "午": 1, "夜": 2}


def _rows(path: Path) -> list[dict]:
    text = path.read_bytes().decode("utf-8-sig")
    rd = csv.reader(io.StringIO(text))
    head = [_norm(h) for h in next(rd, [])]
    return [dict(zip(head, (C.nfkc(x) for x in r))) for r in rd if any(x.strip() for x in r)]


def _col(row: dict, *names: str) -> str:
    for n in names:
        n = _norm(n)
        if n in row:
            return row[n]
        for k in row:  # header with extra decoration, e.g. "ISO3166-1(numeric)"
            if n in k:
                return row[k]
    return ""


def _day(s: str) -> str:
    m = re.fullmatch(r"(\d{4})[/-](\d{1,2})[/-](\d{1,2})", s or "")
    return f"{int(m[1]):04d}-{int(m[2]):02d}-{int(m[3]):02d}" if m else ""


def _href(u: str) -> str:
    """http(s) URL without credentials, else ''. Hospital sites are not all https."""
    try:
        x = urlparse(u or "")
    except ValueError:
        return ""
    return u if x.scheme in ("http", "https") and x.hostname and not x.username and not x.password else ""


def _float(s: str):
    try:
        return round(float(s), 6)
    except ValueError:
        return None


class _Terms:
    """Disease and advice strings, stored once and referenced by index (advice repeats in ~200 countries)."""

    def __init__(self, en: dict, disease_en):
        self.items: list[dict] = []
        self.idx: dict[str, int] = {}
        self.en = en
        self.disease_en = disease_en
        self.missing: set[str] = set()

    def _add(self, zh: str, en: str, base: str | None = None) -> int:
        if zh not in self.idx:
            self.idx[zh] = len(self.items)
            self.items.append({"zh": C.zh_punct(zh), "en": en, **({"base": base} if base else {})})
        return self.idx[zh]

    def advice(self, zh: str) -> int:
        en = self.en["advice"].get(zh)
        if not en:
            self.missing.add(zh)
        return self._add(zh, en or zh)

    def disease(self, zh: str) -> int:
        m = QUAL.match(zh)
        base, qual = (m[1].strip(), m[2].strip()) if m else (zh, "")
        b_en = self.disease_en(base)
        q_en = self.en["qualifiers"].get(qual, "") if qual else ""
        if b_en == base or (qual and not q_en):
            self.missing.add(zh)
        en = f"{b_en} ({q_en or qual})" if qual else b_en
        return self._add(zh, en, base if qual else None)


def _place_index() -> tuple[dict, dict, dict]:
    countries = C.load_json(C.web_data() / "countries.json", {}) or {}
    by_zh = {C.nfkc(v.get("zh")): k for k, v in countries.items()}
    by_en = {C.nfkc(v.get("en")).lower(): k for k, v in countries.items()}
    ter = C.load_json(C.manual_dir() / "territories.json", {}) or {}
    by_en.update({C.nfkc(k).lower(): v for k, v in ter.items() if not k.startswith("_") and v})
    return countries, by_zh, by_en


def _sha(d: Path) -> str:
    h = hashlib.sha1()
    for f in FILES.values():
        p = d / f
        h.update(p.read_bytes() if p.exists() else b"")
    return h.hexdigest()


def build(out_dir: Path | None = None, raw: Path | None = None) -> dict | None:
    """Write travelmed.json from the raw CSVs; None (and nothing written) when they are missing or unusable."""
    raw = raw or raw_dir()
    out_dir = out_dir or C.web_data()
    if not all((raw / f).exists() for f in FILES.values()):
        C.log.info("travel medicine: raw files missing in %s, travelmed.json not rebuilt", raw)
        return None
    en = C.load_json(C.manual_dir() / "travelmed_en.json", {}) or {}
    for k in ("advice", "vaccines", "diseases", "qualifiers", "cities", "departments", "clinics", "places"):
        en.setdefault(k, {})
    manual_dis = {C.nfkc(k): v for k, v in (C.load_json(C.manual_dir() / "diseases.json", {}) or {}).items()
                  if not k.startswith("_")}
    alerts_dis = {k: v.get("en") for k, v in ((C.load_json(out_dir / "alerts.json", {}) or {}).get("diseases") or {}).items()}

    def disease_en(zh: str) -> str:
        return en["diseases"].get(zh) or manual_dis.get(zh) or alerts_dis.get(zh) or zh

    terms = _Terms(en, disease_en)
    countries_geo, by_zh, by_en = _place_index()
    places = {C.nfkc(k): v for k, v in en["places"].items() if not k.startswith("_")}

    # ---- prescription: one block per CDC place, in file order
    blocks: dict[str, dict] = {}
    unknown_main: set[str] = set()
    for r in _rows(raw / FILES["prescription"]):
        zh, en_name = _col(r, "國名(中)"), _col(r, "國名(英)")
        if not zh:
            continue
        b = blocks.setdefault(zh, {"zh": zh, "en": en_name, "vax": [], "dis": {}, "adv": {}})
        main, sub = _col(r, "主類別"), _col(r, "次類別")
        if main == LEVEL_MAIN:
            continue
        if main == VAX_GROUP:
            v = _col(r, "疫苗")
            if v and v not in b["vax"]:
                b["vax"].append(v)
        elif main == DIS_MAIN:
            d = _col(r, "疾病")
            if d:
                lst = b["dis"].setdefault(DIS_GROUPS.get(sub, "other"), [])
                i = terms.disease(d)
                if i not in lst:
                    lst.append(i)
        elif main in ADV_GROUPS:
            if sub:
                lst = b["adv"].setdefault(ADV_GROUPS[main], [])
                i = terms.advice(sub)
                if i not in lst:
                    lst.append(i)
        else:
            unknown_main.add(main)
    if unknown_main:
        C.log.warning("travel medicine: unknown 主類別 skipped: %s", ", ".join(sorted(unknown_main)))

    # ---- places → ISO alpha-2; parts of a country (Canary Islands …) become "subs" of their parent
    def resolve(zh: str, en_name: str):
        """("main", ISO) | ("sub", parent ISO) | None"""
        if zh in places:
            p = places[zh]
            if p is None:
                return None
            if isinstance(p, dict):
                return ("sub", p.get("sub", ""))
            return ("main", p)
        iso = by_zh.get(zh) or by_en.get(C.nfkc(en_name).lower())
        return ("main", iso) if iso else None

    countries: dict[str, dict] = {}
    subs: list[tuple[str, dict]] = []
    unmapped: list[str] = []
    where: dict[str, tuple] = {}
    for zh, b in blocks.items():
        r = resolve(zh, b["en"])
        if r is None:
            if zh not in places:
                unmapped.append(zh)
            continue
        kind, iso = r
        if kind == "sub":
            subs.append((iso, b))
            continue
        if iso not in countries_geo:
            unmapped.append(zh)
            continue
        if iso in countries:  # a second CDC place on the same ISO code: the one named like the country is the main
            geo = countries_geo[iso]
            if C.nfkc(geo.get("zh")) == zh or C.nfkc(geo.get("en")).lower() == C.nfkc(b["en"]).lower():
                subs.append((iso, countries[iso]))
                countries[iso] = b
            else:
                subs.append((iso, b))
            continue
        countries[iso] = b
    for iso, b in subs:
        if iso in countries:
            countries[iso].setdefault("subs", []).append(b)
        else:
            unmapped.append(b["zh"])
    for iso, b in countries.items():
        where[b["zh"]] = ("main", iso)
        for sb in b.get("subs", []):
            where[sb["zh"]] = ("sub", iso)
    if unmapped:
        C.log.warning("travel medicine: %d places without an ISO code: %s", len(unmapped), ", ".join(unmapped))

    # ---- full web-page text per country (travelmed_pages.crawl) → web/data/travelmed/<ISO>.json
    details = _page_details(resolve, where, countries, set(places))
    page_vax: set[str] = set()
    for iso, det in details.items():
        countries[iso]["page"] = det["checked"]
        for pg in [det["page"]] + [sb["page"] for sb in det["subs"]]:
            page_vax.update(v["name"] for v in pg["vaccines"])
    all_vax = {v for b in blocks.values() for v in b["vax"]} | page_vax
    unknown_vax = sorted(all_vax - set(en["vaccines"]))
    vaccines = {v: {"zh": v, "en": (en["vaccines"].get(v) or {}).get("en") or v,
                    "for": list((en["vaccines"].get(v) or {}).get("for") or [])}
                for v in sorted(all_vax)}

    # ---- clinics and their weekly sessions (Mon..Sun x morning/afternoon/evening)
    hours: dict[str, list[list[int]]] = {}
    for r in _rows(raw / FILES["hours"]):
        code, name = _col(r, "醫事機構代碼"), _col(r, "合約醫院名稱")
        try:
            day = int(_col(r, "星期")) - 1
        except ValueError:
            continue
        slot = SLOTS.get(_col(r, "時段"))
        if slot is None or not 0 <= day < 7:
            continue
        for key in (code, "name:" + name):
            g = hours.setdefault(key, [[0, 0, 0] for _ in range(7)])
            g[day][slot] = 1 if _col(r, "是否看診") == "1" else 0
    clinics = []
    no_hours = []
    for r in _rows(raw / FILES["clinics"]):
        code, name = _col(r, "醫事機構代碼"), _col(r, "合約醫院名稱")
        if not code or not name:
            continue
        g = hours.get(code) or hours.get("name:" + name)  # the two files disagree on one code (Penghu, 2026-11)
        if g is None:
            no_hours.append(name)
        city, dept = _col(r, "所在縣市"), _col(r, "看診科別")
        clinics.append({
            "id": code, "name": name, "name_en": en["clinics"].get(code, ""),
            "city": city, "zip": _col(r, "郵遞區號"), "addr": _col(r, "合約醫院地址"),
            "lat": _float(_col(r, "緯度")), "lon": _float(_col(r, "經度")),
            "dept": dept, "dept_en": en["departments"].get(dept, ""),
            "tel": _col(r, "合約醫院電話"), "url": _href(_col(r, "合約醫院網站")),
            "since": _day(_col(r, "開辦日期")), "mpox": _col(r, "M痘疫苗接種") == "1",
            "hours": ["".join(str(x) for x in day) for day in g] if g else None,
        })
    secure = load_probe(raw)   # http:// websites that were found to answer over https (probe_https)
    by_hand = confirmed_https()  # ...or that a person confirmed from Taiwan (data/manual/clinic_https.json)
    for c in clinics:
        if (secure.get(c["url"]) or {}).get("https") or c["url"] in by_hand:
            c["url"] = _to_https(c["url"])
    if no_hours:
        C.log.warning("travel medicine: no opening hours for %s", ", ".join(no_hours))
    order = list(en["cities"])
    clinics.sort(key=lambda c: (order.index(c["city"]) if c["city"] in order else len(order), c["city"], c["name"]))
    cities = [{"zh": c, "en": en["cities"].get(c, c)} for c in dict.fromkeys(x["city"] for x in clinics)]

    if terms.missing or unknown_vax:
        C.log.warning("travel medicine: no English for %s", "; ".join(sorted(terms.missing | set(unknown_vax))))

    sha = _sha(raw)
    prev = C.load_json(out_dir / "travelmed.json", {}) or {}
    updated = prev.get("updated") if prev.get("sha") == sha and prev.get("updated") else C.today().isoformat()
    doc = {
        "generated_at": C.iso_ts(), "updated": updated, "sha": sha,
        "sources": {k: SOURCES[k][0] for k in SOURCES},
        "terms": terms.items, "vaccines": vaccines,
        "countries": dict(sorted(countries.items())), "unmapped": sorted(unmapped),
        "cities": cities, "clinics": clinics,
    }
    if len(countries) < 150 or len(clinics) < 10:
        C.log.warning("travel medicine: only %d countries / %d clinics, travelmed.json not rebuilt", len(countries), len(clinics))
        return None
    C.write_json(out_dir / "travelmed.json", doc)
    add_english(details)
    _write_details(out_dir / "travelmed", details)
    mal = build_malaria(details, countries)
    C.write_json(out_dir / "malaria.json", mal)
    C.log.info("travel medicine: %d countries (%d unmapped), %d clinics, %d terms",
               len(countries), len(unmapped), len(clinics), len(terms.items))
    return doc


def _page_details(resolve, where: dict, countries: dict, explicit: set) -> dict[str, dict]:
    """ISO → {"iso", "cid", "zh", "en", "checked", "url", "page", "subs"} from data/raw/travelmed/pages."""
    from . import travelmed_pages as P
    d = P.pages_dir()
    index = C.load_json(d / "index.json", {}) or {}
    state = C.load_json(d / "state.json", {}) or {}
    out: dict[str, dict] = {}
    pending_subs: list[tuple[str, dict]] = []
    missing: list[str] = []
    for cid, info in index.items():
        f = d / f"{cid}.html"
        if not f.exists():
            continue
        zh, en_name = C.nfkc(info.get("zh")), C.nfkc(info.get("en"))
        r = where.get(zh) or resolve(zh, en_name)
        if not r or not r[1] or r[1] not in countries:
            missing.append(zh)
            continue
        try:
            page = P.parse(f.read_text(encoding="utf-8"))
        except Exception as e:  # one broken page never stops the export
            C.log.warning("travel prescription page %s (%s) not parsed: %s", cid, zh, e)
            continue
        if not page["vaccines"] and not page["sections"]:
            continue
        checked = ((state.get(cid) or {}).get("checked") or "")[:10] or C.today().isoformat()
        entry = {"cid": cid, "zh": zh, "en": en_name, "checked": checked, "page": page}
        kind, iso = r
        if kind == "sub":
            pending_subs.append((iso, entry))
        elif iso in out:  # two pages for one country: the one named in the places table wins
            if zh in explicit and out[iso]["zh"] not in explicit:
                out[iso] = {"iso": iso, **entry, "url": P.PAGE_URL, "subs": out[iso]["subs"]}
        else:
            out[iso] = {"iso": iso, **entry, "url": P.PAGE_URL, "subs": []}
    for iso, entry in pending_subs:
        if iso in out:
            out[iso]["subs"].append(entry)
    if missing:
        C.log.info("travel prescription pages without a country: %s", ", ".join(missing))
    return out


LINES_EN = "travelmed_lines_en.json"


def add_english(details: dict[str, dict], mem: dict | None = None) -> dict:
    """Attach English to the page text from data/manual/travelmed_lines_en.json, keyed by the exact Chinese text:
    a line gets "e" (for "t") and "ke" (for its label "k"), a mission phone entry "we" (for "where"). Text that CDC
    rewrites no longer matches and is shown in Chinese until it is translated. Returns counts for the log."""
    mem = mem if mem is not None else (C.load_json(C.manual_dir() / LINES_EN, {}) or {})
    tl, tk, tw = (mem.get(k) or {} for k in ("lines", "labels", "where"))
    st = {"lines": 0, "missing": set()}

    def lines(ls):
        for ln in ls or []:
            st["lines"] += 1
            e = tl.get(ln.get("t"))
            if e:
                ln["e"] = e
            else:
                st["missing"].add(ln.get("t"))
            if ln.get("k") and tk.get(ln["k"]):
                ln["ke"] = tk[ln["k"]]

    def page(p):
        for ls in (p.get("sections") or {}).values():
            lines(ls)
        for v in p.get("vaccines") or []:
            lines(v.get("lines"))
        for x in p.get("hotline") or []:
            if x.get("where") and tw.get(x["where"]):
                x["we"] = tw[x["where"]]

    for det in details.values():
        if det.get("page"):
            page(det["page"])
        for sb in det.get("subs") or []:
            if sb.get("page"):
                page(sb["page"])
    n_missing = len(st["missing"])
    if n_missing:
        C.log.info("travel prescription text without English: %d distinct lines (shown in Chinese)", n_missing)
    return {"lines": st["lines"], "untranslated": n_missing}


KINDS_EN = {"line": "lines", "label": "labels", "where": "where"}   # pending kind -> section of travelmed_lines_en.json
_CJK = re.compile(r"[\u2e80-\u9fff\uf900-\ufaff\uff01-\uff60\u3000-\u303f]")
_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
           "November", "December"]


def pending_english(details_dir: Path | None = None) -> list[dict]:
    """Page text with no English yet, from the exported web/data/travelmed/*.json: one item per distinct Chinese
    string, {"kind": line|label|where, "zh", "count", "context": {...}} — what the daily routine translates."""
    import glob
    d = Path(details_dir or (C.web_data() / "travelmed"))
    items: dict[tuple, dict] = {}

    def add(kind, zh, ctx):
        it = items.get((kind, zh))
        if it:
            it["count"] += 1
        else:
            items[(kind, zh)] = {"kind": kind, "zh": zh, "count": 1, "context": ctx}

    def lines(ls, sec, place, vax=None):
        for ln in ls or []:
            ctx = {"section": sec, "place": place, **({"vaccine": vax} if vax else {}),
                   **({"label": ln["k"]} if ln.get("k") else {}), **({"group": ln["g"]} if ln.get("g") else {}),
                   **({"heading": True} if ln.get("h") else {})}
            if ln.get("t") and not ln.get("e"):
                add("line", ln["t"], ctx)
            if ln.get("k") and not ln.get("ke"):
                add("label", ln["k"], {"place": place})

    def page(p, place):
        for sec, ls in (p.get("sections") or {}).items():
            lines(ls, sec, place)
        for v in p.get("vaccines") or []:
            lines(v.get("lines"), "vaccine", place, v.get("name"))
        for x in p.get("hotline") or []:
            if x.get("where") and not x.get("we"):
                add("where", x["where"], {"place": place, "tel": x.get("tel", "")})

    for f in sorted(glob.glob(str(d / "*.json"))):
        det = C.load_json(Path(f), {}) or {}
        if det.get("page"):
            page(det["page"], det.get("en") or det.get("iso"))
        for sb in det.get("subs") or []:
            if sb.get("page"):
                page(sb["page"], sb.get("en") or sb.get("zh"))
    return list(items.values())


def english_problems(zh: str, en: str) -> tuple[str | None, list[str]]:
    """(reason to refuse, notes to check by hand) for one translation of page text."""
    if not isinstance(en, str) or not en.strip():
        return "empty", []
    if _CJK.search(en):
        return "Chinese characters in the English", []
    if re.search(r"<\s*/?\s*[a-zA-Z]", en) or "\n" in en:
        return "HTML or a line break in the English", []
    return None, fact_notes(zh, en)


def fact_notes(zh: str, en: str) -> list[str]:
    """Months (3月 → March) and digit runs of the Chinese that do not reappear in the English: notes for a person or
    the translation routine to check (a number written as a word in the English is fine). Also used for the
    epidemic digest and travel-warning translations (import_translations.py --check)."""
    zh, en = str(zh or ""), str(en or "")
    notes = []
    months = {int(m) for m in re.findall(r"(?<![個\d])(\d{1,2})(?=(?:、\d{1,2})*月)", zh)} | \
             {int(m) for m in re.findall(r"(\d{1,2})、(?=\d{1,2}月)", zh)}
    for m in sorted(x for x in months if 1 <= x <= 12):
        if _MONTHS[m - 1] not in en:
            notes.append(f"month {m} ({_MONTHS[m - 1]}) not in the English")
    rest = re.sub(r"\d{1,2}(?:、\d{1,2})*月", "", zh)
    nums = set(re.findall(r"\d+", en))
    for n in dict.fromkeys(re.findall(r"\d+", rest)):
        if n not in nums:
            notes.append(f"number {n} not in the English")
    return notes


def import_english(items: list[dict], path: Path | None = None, details_dir: Path | None = None,
                   check_only: bool = False) -> dict:
    """Merge [{kind, zh, en}] into data/manual/travelmed_lines_en.json. Only strings that are pending right now are
    accepted (zh copied byte for byte from `python -m pipeline pending`); refused items are listed, numbers and
    months that do not reappear in the English are listed for a person or the routine to check."""
    path = path or (C.manual_dir() / LINES_EN)
    pending = {(it["kind"], it["zh"]) for it in pending_english(details_dir)}
    mem = C.load_json(path, {}) or {}
    for sec in KINDS_EN.values():
        mem.setdefault(sec, {})
    st = {"imported": 0, "refused": [], "check": []}
    for it in items:
        kind, zh, en = it.get("kind"), it.get("zh"), it.get("en")
        if kind not in KINDS_EN or (kind, zh) not in pending:
            st["refused"].append({"kind": kind, "zh": zh, "why": "not pending (zh must be copied unchanged)"})
            continue
        en = C.nfkc(en).strip() if isinstance(en, str) else en
        why, notes = english_problems(zh, en)
        if why:
            st["refused"].append({"kind": kind, "zh": zh, "why": why})
            continue
        if notes:
            st["check"].append({"kind": kind, "zh": zh, "en": en, "notes": notes})
        mem[KINDS_EN[kind]][zh] = en
        st["imported"] += 1
    if not check_only and st["imported"]:
        C.write_json(path, mem, indent=1)
    return st


def _write_details(d: Path, details: dict[str, dict]) -> None:
    d.mkdir(parents=True, exist_ok=True)
    for iso, det in details.items():
        C.write_json(d / f"{iso}.json", det)
    for p in d.glob("*.json"):
        if p.stem not in details:
            p.unlink()


# ------------------------------------------------------------------- malaria.json (malaria.html calculator)
MALARIA_ROW = "瘧疾預防用藥"
MALARIA_PAGE = "https://www.cdc.gov.tw/Category/ListContent/YipvR33b32K-dsMI2eIrIg?uaid=ZSgu_4NoQ7NTp0zZ-HC8rg"
_MEF = re.compile(r"mefloquine|美爾奎寧", re.I)


def malaria_risk(lines: list[dict]) -> str:
    """CDC's own wording decides: "drug" when the row asks a doctor to assess preventive medicine
    (「請醫師評估是否需口服預防藥物」), "none" when it states there is no risk / malaria was eradicated,
    else "bites" (mosquito protection only)."""
    text = " ".join(f"{ln.get('k', '')} {ln['t']}" for ln in lines if not ln.get("g"))
    if "預防藥物" in text:
        return "drug"
    if re.search(r"根除|境內無(瘧疾)?感染風險|無特別預防用藥之建議", text):
        return "none"
    return "bites"


def _malaria_entry(page: dict) -> dict | None:
    row = next((v for v in page.get("vaccines", []) if v.get("name") == MALARIA_ROW), None)
    if not row:
        return None
    general = [ln for ln in row["lines"] if not ln.get("g")]
    groups: dict[str, list] = {}
    for ln in row["lines"]:
        if ln.get("g"):
            groups.setdefault(ln["g"], []).append({k: v for k, v in ln.items() if k != "g"})
    text = " ".join(ln["t"] for ln in general)
    return {"risk": malaria_risk(row["lines"]), "lines": general, "groups": groups,
            "mef_resistant": bool(_MEF.search(text))}


def build_malaria(details: dict[str, dict], countries: dict[str, dict]) -> dict:
    """Per destination: CDC's malaria row (risk areas, resistance, traveller-group notes) and a risk class."""
    out: dict[str, dict] = {}
    for iso, b in sorted(countries.items()):
        det = details.get(iso)
        entry = _malaria_entry(det["page"]) if det else None
        if entry is None:
            entry = {"risk": "unknown" if MALARIA_ROW in b.get("vax", []) else "none",
                     "lines": [], "groups": {}, "mef_resistant": False}
        subs = []
        for sb in (det or {}).get("subs", []):
            se = _malaria_entry(sb["page"])
            if se:
                subs.append({"zh": sb["zh"], "en": sb["en"], **se})
        out[iso] = {"zh": b["zh"], "en": b["en"], **entry, **({"subs": subs} if subs else {})}
    doc = {"generated_at": C.iso_ts(), "source": MALARIA_PAGE, "countries": out}
    who = C.load_json(C.manual_dir() / "who_malaria_2024.json", None)
    if isinstance(who, dict) and isinstance(who.get("categories"), dict):
        doc["who"] = {k: who[k] for k in ("source", "categories", "exclude", "verify", "notes", "refs") if k in who}
    return doc
