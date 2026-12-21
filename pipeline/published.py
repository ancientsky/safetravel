"""Files about the published data, written last by every export (and by `python -m pipeline static`):

- web/data/static.html (#60): a small page that works with JavaScript off — data date, Taiwan CDC level 3 and 2
  destinations with their diseases, MOFA red / orange (MAC for mainland China, Hong Kong, Macau) and links to the
  official sources. Plain HTML under the site's CSP (no script, no inline style), both languages.
- web/data/static-brief.html (#60): the short version of static.html (data date, reused-data warnings, CDC level 3,
  MOFA red, official links) that every page's <noscript> shows in place, in a frame, so a reader without JavaScript
  sees the basic warnings and the data date without following a link.
- web/data/sources.html (#57 r4): the same list as a readable page in both languages (no script); every download
  on the site (trip CSV, poster PNGs, malaria calendar), help.html, README and the no-JavaScript pages link here.
- web/data/sources.json (#57): every published data file with its size, sha256, data time, sources, licences and
  how far it may be passed on, where one file mixes sources the rule that tells each entry's origin, and per source
  its upstream version, the attribution it requires and its download clocks (#56: reused snapshots are marked); the
  mirror copies it with the rest of web/data and `pipeline validate` checks it.

Both are built from the JSON files already in web/data, never from the database, and take their time stamp from
meta.json: the same data files always give the same two files (idempotent), so they can be rebuilt on their own after
data files changed without an export (`python -m pipeline static`).
"""
from __future__ import annotations

import hashlib
import json
import re
from html import escape
from pathlib import Path

from . import common as C

SOURCES_FILE = "sources.json"
SOURCES_PAGE = "sources.html"  # the readable form of sources.json (#57 r4): the one link next to every download
STATIC_FILE = "static.html"
BRIEF_FILE = "static-brief.html"
# files under web/data that are not data, or not committed (arrivals.json: published straight to Pages every ~10 min)
NOT_LISTED = {SOURCES_FILE, SOURCES_PAGE, "arrivals.json"}

CDC_LEVELS_URL = "https://www.cdc.gov.tw/InternationalEpidemicLevel/Index/NlUwZUNvckRWQ09CbDJkRVFjaExjUT09"  # web/js/state.js
CDC_HOME = "https://www.cdc.gov.tw/"
CDC_PAGE = re.compile(r"^https://(?:www\.)?cdc\.gov\.tw/[^\s\"<>]+$")  # a declaration's source page (#62)
BOCA_URL = "https://www.boca.gov.tw/sp-trwa-list-1.html"
MAC_URL = "https://www.mac.gov.tw/News.aspx?n=E0243AD02975213D&sms=EF1DC35EB9749B36"

# ------------------------------------------------------------------ licences and sources (README "授權", NOTICE)
SEE_SOURCE = {"zh": "見來源網站", "en": "see source"}
TO_CONFIRM = {"zh": "待查核（見來源網站）", "en": "To be confirmed (see source)"}
LICENCES = {
    "ogdl": {"name_zh": "政府資料開放授權條款", "name_en": "Open Government Data License", "url": "https://data.gov.tw/license"},
    "odbl-1.0": {"name_zh": "開放資料庫授權 ODbL 1.0", "name_en": "Open Database License (ODbL) 1.0",
                 "url": "https://opendatacommons.org/licenses/odbl/1-0/"},
    "public-domain": {"name_zh": "公眾領域", "name_en": "Public domain", "url": "https://www.naturalearthdata.com/"},
    "apache-2.0": {"name_zh": "Apache License 2.0（本站程式與本站自行整理的內容，見 NOTICE）",
                   "name_en": "Apache License 2.0 (this site's code and content it compiles itself; see NOTICE)",
                   "url": "https://www.apache.org/licenses/LICENSE-2.0"},
    # not stated by the source in a form this project has confirmed: explicitly "to be confirmed", never assumed (#57)
    "unknown": {"name_zh": TO_CONFIRM["zh"], "name_en": TO_CONFIRM["en"], "url": None},
}
_GOV = {"zh": "可轉載，請標示來源機關與資料時間；著作權屬原機關",
        "en": "May be passed on; credit the agency and the data date; copyright remains with the agency"}
SOURCES = {
    "cdc": {"name_zh": "衛生福利部疾病管制署", "name_en": "Taiwan Centers for Disease Control", "url": CDC_HOME,
            "licence": "ogdl", "redistribution": _GOV},
    "mofa": {"name_zh": "外交部領事事務局", "name_en": "MOFA Bureau of Consular Affairs", "url": BOCA_URL,
             "licence": "ogdl", "redistribution": _GOV},
    "mac": {"name_zh": "大陸委員會", "name_en": "Mainland Affairs Council", "url": MAC_URL, "licence": "unknown",
            "redistribution": {"zh": "燈號摘錄自陸委會公告，著作權屬原機關；轉載範圍見來源網站",
                               "en": "Ratings quoted from MAC announcements, copyright with MAC; for reuse see source"}},
    "cwa": {"name_zh": "交通部中央氣象署", "name_en": "Central Weather Administration",
            "url": "https://opendata.cwa.gov.tw/dataset/forecast/F-C0032-007", "licence": "ogdl", "redistribution": _GOV},
    "tdx": {"name_zh": "交通部 TDX 運輸資料流通服務", "name_en": "MOTC Transport Data eXchange (TDX)",
            "url": "https://tdx.transportdata.tw/", "licence": "ogdl", "redistribution": _GOV},
    "openflights": {"name_zh": "OpenFlights 機場資料", "name_en": "OpenFlights airports", "url": "https://openflights.org/data.html",
                    "licence": "odbl-1.0", "redistribution": {"zh": "依 ODbL 1.0 提供，請標示來源",
                                                               "en": "Provided under the ODbL 1.0; credit the source"}},
    "world-countries": {"name_zh": "world-countries（國家代碼與名稱）", "name_en": "world-countries (country codes and names)",
                        "url": "https://github.com/mledoze/countries", "licence": "odbl-1.0",
                        "redistribution": {"zh": "依 ODbL 1.0 提供，請標示來源", "en": "Provided under the ODbL 1.0; credit the source"}},
    "world-atlas": {"name_zh": "world-atlas（Natural Earth 世界地圖輪廓）", "name_en": "world-atlas (Natural Earth outlines)",
                    "url": "https://github.com/topojson/world-atlas", "licence": "public-domain",
                    "redistribution": {"zh": "Natural Earth 地圖為公眾領域", "en": "Natural Earth maps are in the public domain"}},
    "flightconnections": {"name_zh": "FlightConnections", "name_en": "FlightConnections", "url": "https://www.flightconnections.com/",
                          "licence": "unknown",
                          "redistribution": {"zh": "少量航點與每月航班數為人工摘錄，轉載範圍尚待確認",
                                             "en": "A few routes and monthly flight counts excerpted by hand; the extent of reuse permitted is still to be confirmed"}},
    "who": {"name_zh": "世界衛生組織", "name_en": "World Health Organization", "url": "https://www.who.int/", "licence": "unknown",
            "redistribution": SEE_SOURCE},
    "safetravel": {"name_zh": "SafeTravel TW（本站整理：中文機場名、AI 英文翻譯與摘要、彙整）",
                   "name_en": "SafeTravel TW (compiled here: Chinese airport names, AI English translations and summaries, aggregation)",
                   "url": "https://github.com/ancientsky/safetravel", "licence": "apache-2.0",
                   "redistribution": {"zh": "只指本站加上的部分（翻譯、摘要、名稱、彙整）；原始資料依各來源的授權。AI 翻譯與摘要非官方，以原機關公告為準",
                                      "en": "Covers only what this site adds (translations, summaries, names, aggregation); the underlying data keeps its source's licence. AI translations and summaries are unofficial; the agencies' announcements prevail"}},
}
# Upstream version of each source (#57). Live sources are versioned by their download time (sources.<id>.fetched_at,
# filled in from the data files). Vendored ones by package version or content hash: test_published checks these
# against package-lock.json and data/raw, so updating the files without updating this list fails the tests.
OPENFLIGHTS_SHA = {"airports.dat": "9387cdb38df5bd664da823f8ccb69fdd9b33a1888f5b7cca09c34a3cd9ff59f9",
                   "routes.dat": "bd373706238134f619c624c606dccc74c05c2582a977c489c81de501735f2390"}
OPENFLIGHTS_CHECKED = "2026-12-19"   # the day both files were found identical to jpatokal/openflights master
NPM_VERSIONS = {"world-countries": "5.1.0", "world-atlas": "2.0.2"}
_LIVE = {"zh": "每次更新時下載；版本即下載時間（fetched_at）", "en": "Downloaded with every update; the version is the download time (fetched_at)"}
VERSIONS = {
    "cdc": _LIVE, "mofa": _LIVE, "cwa": _LIVE, "tdx": _LIVE,
    "mac": {"zh": "人工核對陸委會公告；版本即核對日（confirmed）", "en": "Checked by hand against MAC announcements; the version is the check date (confirmed)"},
    "openflights": {"zh": f"data/raw/airports.dat（SHA-256 {OPENFLIGHTS_SHA['airports.dat'][:12]}…）與 routes.dat（{OPENFLIGHTS_SHA['routes.dat'][:12]}…），"
                          f"{OPENFLIGHTS_CHECKED} 核對與 github.com/jpatokal/openflights master 相同；上游未編版本號",
                    "en": f"data/raw/airports.dat (SHA-256 {OPENFLIGHTS_SHA['airports.dat'][:12]}…) and routes.dat ({OPENFLIGHTS_SHA['routes.dat'][:12]}…), "
                          f"identical to github.com/jpatokal/openflights master as checked on {OPENFLIGHTS_CHECKED}; upstream has no version numbers"},
    "world-countries": {"zh": f"npm world-countries {NPM_VERSIONS['world-countries']}", "en": f"npm world-countries {NPM_VERSIONS['world-countries']}"},
    "world-atlas": {"zh": f"npm world-atlas {NPM_VERSIONS['world-atlas']}（countries-50m、countries-110m）",
                    "en": f"npm world-atlas {NPM_VERSIONS['world-atlas']} (countries-50m, countries-110m)"},
    "flightconnections": {"zh": "人工摘錄；每組航線的版本為 watch.json sets[].as_of（月份）",
                          "en": "Excerpted by hand; each route set's version is watch.json sets[].as_of (month)"},
    "who": {"zh": "watch.json sets[].outbreak_as_of（疾病爆發新聞日期）；malaria.json who（World Malaria Report 年份）",
            "en": "watch.json sets[].outbreak_as_of (Disease Outbreak News date); malaria.json who (World Malaria Report year)"},
    "safetravel": {"zh": "本站 git commit（version.json commit）", "en": "This site's git commit (version.json commit)"},
}
# The credit each source asks for when its data is shown or passed on (#57)
ATTRIBUTION = {
    "cdc": {"zh": "資料來源：衛生福利部疾病管制署（請註明資料時間）", "en": "Source: Taiwan Centers for Disease Control (state the data date)"},
    "mofa": {"zh": "資料來源：外交部領事事務局（請註明資料時間）", "en": "Source: MOFA Bureau of Consular Affairs (state the data date)"},
    "mac": {"zh": "資料來源：大陸委員會公告", "en": "Source: Mainland Affairs Council announcements"},
    "cwa": {"zh": "資料來源：交通部中央氣象署", "en": "Source: Central Weather Administration"},
    "tdx": {"zh": "資料來源：交通部 TDX 運輸資料流通服務", "en": "Source: MOTC Transport Data eXchange (TDX)"},
    "openflights": {"zh": "機場資料：OpenFlights（openflights.org），依 ODbL 1.0 提供",
                    "en": "Airport data: OpenFlights (openflights.org), made available under the ODbL 1.0"},
    "world-countries": {"zh": "國家資料：world-countries（github.com/mledoze/countries），依 ODbL 1.0 提供",
                        "en": "Country data: world-countries (github.com/mledoze/countries), made available under the ODbL 1.0"},
    "world-atlas": {"zh": "地圖輪廓：Made with Natural Earth（經 world-atlas）",
                    "en": "Map outlines: Made with Natural Earth (via world-atlas)"},
    "flightconnections": {"zh": "航線與每月航班數：FlightConnections（flightconnections.com）",
                          "en": "Routes and monthly flights: FlightConnections (flightconnections.com)"},
    "who": {"zh": "資料來源：世界衛生組織（who.int）", "en": "Source: World Health Organization (who.int)"},
    "safetravel": {"zh": "SafeTravel TW（衛生福利部疾病管制署）；AI 翻譯與摘要非官方", "en": "SafeTravel TW (Taiwan CDC); AI translations and summaries are unofficial"},
}
# Files that mix sources: how to tell each entry's origin (#57). `by_source` lists entry keys where a rule alone is not
# enough (filled in by build_sources).
ENTRIES = {
    "airports.json": {"zh": "每個 IATA 代碼一筆，來自 OpenFlights airports.dat；by_source.safetravel 所列代碼是本站補充的新機場（data/manual/airports_extra.json）",
                      "en": "One entry per IATA code, from OpenFlights airports.dat; the codes in by_source.safetravel are newer airports added here (data/manual/airports_extra.json)"},
    "countries.json": {"zh": "代碼、經緯度與英文名來自 world-countries，中文名由簡體轉為臺灣用語；by_source.safetravel 所列代碼的名稱由本站訂正（data/manual/country_names.json）",
                       "en": "Codes, coordinates and English names from world-countries, Chinese names converted to Taiwan usage; names of the codes in by_source.safetravel are corrected here (data/manual/country_names.json)"},
    "warnings.json": {"zh": "每個國家的 source 欄位：mofa＝外交部領事事務局，mac＝大陸委員會（中國大陸、香港、澳門）；英文翻譯為本站整理",
                      "en": "Each country's source field: mofa = MOFA Bureau of Consular Affairs, mac = Mainland Affairs Council (mainland China, Hong Kong, Macau); English translations compiled here"},
    "watch.json": {"zh": "每組 sets[]：有 source_url 者，routes 與 monthly 來自 source_url（FlightConnections，as_of 月份）；無 source_url 者為本站依 source_zh 所列報告整理（as_of 為資料日），monthly 由報告的每週班次換算，null 表示報告未列班次；疫情說明來自 outbreak_url（WHO，outbreak_as_of）；標題、原因與中文城市名為本站整理",
                   "en": "Each sets[] entry: with a source_url, routes and monthly come from source_url (FlightConnections, month as_of); without one, they were compiled here from the report named in source_en (as_of is its data date), monthly is converted from the report's weekly frequency and null means the report states none; the outbreak note from outbreak_url (WHO, outbreak_as_of); titles, reasons and Chinese city names compiled here"},
    "flights.json": {"zh": "routes 的航班數、航空公司與英文城市名來自 TDX；lat、lon、country 來自 OpenFlights（airports.json）；city_zh 為本站整理",
                     "en": "Route counts, airlines and English city names from TDX; lat, lon, country from OpenFlights (airports.json); city_zh compiled here"},
    "arrivals.json": {"zh": "flights 各班次來自 TDX；country 依 OpenFlights（airports.json）；風險等級依疾管署（alerts.json）",
                      "en": "Each flight from TDX; country from OpenFlights (airports.json); risk levels from Taiwan CDC (alerts.json)"},
    "places.json": {"zh": "代碼與英文名來自 TDX 或 OpenFlights（airports.json）；中文名來自 TDX，否則為本站整理",
                    "en": "Codes and English names from TDX or OpenFlights (airports.json); Chinese names from TDX, otherwise compiled here"},
    "malaria.json": {"zh": "countries 來自疾管署瘧疾預防用藥建議（source 網址）；who 來自 WHO World Malaria Report（data/manual/who_malaria_2024.json）",
                     "en": "countries from Taiwan CDC's malaria prophylaxis advice (the source URL); who from the WHO World Malaria Report (data/manual/who_malaria_2024.json)"},
    "meta.json": {"zh": "sources.alerts、sources.epidemics＝疾管署下載狀態；sources.flights＝TDX；其餘為本站統計",
                  "en": "sources.alerts, sources.epidemics = Taiwan CDC download state; sources.flights = TDX; the rest is counted here"},
    STATIC_FILE: {"zh": "疾管署等級來自 alerts.json；外交部與陸委會燈號來自 warnings.json（每列標示陸委會）", "en": "CDC levels from alerts.json; MOFA and MAC ratings from warnings.json (MAC rows marked)"},
    BRIEF_FILE: {"zh": "同 static.html", "en": "As static.html"},
}
_OURS = {"zh": "條目全部來自第一個來源；*_en、summary_*、ai:true 的文字與名稱翻譯為本站整理（AI 非官方）",
         "en": "Every entry comes from the first source; *_en, summary_* and text marked ai:true are this site's translations (AI, unofficial)"}

# Files people download from the pages (#57 r4): what they carry and under which licences. Listed in sources.json
# "downloads" and on sources.html; each page links the list next to its download button (tests: test_published).
DOWNLOADS = [
    {"id": "trip-csv", "page": "trip.html", "file": "safetravel-destinations-<date>.csv",
     "sources": ["cdc", "mofa", "mac", "safetravel"], "licences": ["ogdl", "unknown"],
     "note_zh": "出國前查詢「匯出 CSV」：目前篩選的目的地；疾管署等級來自 alerts.json，外交部與陸委會燈號來自 warnings.json（欄位見 docs/DATA_CONTRACT.md）；陸委會授權待查核。",
     "note_en": "Pre-trip check \"Export CSV\": the destinations currently shown; Taiwan CDC levels from alerts.json, MOFA and MAC ratings from warnings.json (columns in docs/DATA_CONTRACT.md); the MAC licence is to be confirmed."},
    {"id": "poster-png", "page": "slide.html", "file": "slides/export/<poster>-portrait.png / -landscape.png",
     "sources": ["cdc", "world-atlas", "safetravel"], "licences": ["unknown", "public-domain"],
     "note_zh": "衛教海報 PNG：內容為疾管署衛教海報，由本站重新排版；轉載範圍待查核（請洽疾管署）。伊波拉海報的地圖輪廓 Made with Natural Earth。圖檔內附海報版本、有效期限與本清單網址；海報更新或到期後舊圖檔不再提供。",
     "note_en": "Health poster PNGs: Taiwan CDC health posters laid out again by this site; reuse scope to be confirmed (ask Taiwan CDC). The Ebola poster's map outlines: Made with Natural Earth. Each image carries its poster version, end date and the address of this list; once a poster is updated or expires its old images are no longer offered."},
    {"id": "malaria-ics", "page": "malaria.html", "file": "malaria-<drug>-<date>.ics",
     "sources": ["cdc", "safetravel"], "licences": ["ogdl"],
     "note_zh": "瘧疾預防用藥試算的提醒行事曆：在您的瀏覽器中依您的行程產生；用藥建議來自疾管署（malaria.json），試算與提醒為本站整理、非官方。",
     "note_en": "Malaria prophylaxis calculator reminder calendar: made in your browser from your trip; the advice comes from Taiwan CDC (malaria.json), the calculation and reminders are this site's own and unofficial."},
]

# published file (relative to web/data) -> sources it carries; a directory key ends in "/"
FILES = {
    "alerts.json": ["cdc", "safetravel"],
    "epidemics.json": ["cdc", "safetravel"],
    "epidemics-recent.json": ["cdc", "safetravel"],
    "epidemics/": ["cdc", "safetravel"],
    "meta.json": ["cdc", "tdx", "safetravel"],
    "flights.json": ["tdx", "openflights", "safetravel"],
    "warnings.json": ["mofa", "mac", "safetravel"],
    "warnings-text.json": ["mofa", "safetravel"],
    "weather.json": ["cwa", "safetravel"],
    "places.json": ["tdx", "openflights", "safetravel"],
    "travelmed.json": ["cdc", "safetravel"],
    "travelmed/": ["cdc", "safetravel"],
    "malaria.json": ["cdc", "who", "safetravel"],
    "watch.json": ["flightconnections", "who", "safetravel"],
    "airports.json": ["openflights", "safetravel"],  # derived database: provided under the ODbL as a whole (README, NOTICE)
    "countries.json": ["world-countries", "safetravel"],
    "world.json": ["world-atlas"],
    "world-110m.json": ["world-atlas"],
    STATIC_FILE: ["cdc", "mofa", "mac", "safetravel"],
    BRIEF_FILE: ["cdc", "mofa", "mac", "safetravel"],
    "arrivals.json": ["tdx", "openflights", "safetravel"],
}


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def _load(p: Path):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _obj(x) -> dict:
    """A data file that is not a JSON object counts as missing."""
    return x if isinstance(x, dict) else {}


def _data_time(p: Path) -> str | None:
    """The file's own time stamp (generated_at, else fetched_at), or None."""
    if p.suffix != ".json":
        return None
    d = _load(p)
    if isinstance(d, dict):
        for k in ("generated_at", "fetched_at"):
            if isinstance(d.get(k), str):
                return d[k]
    return None


def source_status(d: Path) -> dict[str, dict]:
    """Each source's download clocks as the data files record them (#56): fetched_at (last successful download),
    attempted_at (last attempt) where known, ok, and degraded (the published snapshot is reused: the latest attempt
    failed or there never was a successful download). A source the files say nothing about is left out."""
    meta, warn, wx = _load(d / "meta.json") or {}, _load(d / "warnings.json") or {}, _load(d / "weather.json") or {}
    ms, ws = meta.get("sources") or {}, warn.get("sources") or {}

    def one(*parts):
        parts = [x for x in parts if isinstance(x, dict)]
        if not parts:
            return {"fetched_at": None, "attempted_at": None, "ok": None, "degraded": False}
        fetched = [x.get("fetched_at") for x in parts]
        ok = [x.get("ok") for x in parts]
        failed = any(o is False for o in ok)
        # the oldest successful download stands for the source (both CDC files must be fresh)
        f = None if any(not x for x in fetched) else min(fetched)
        degraded = any(x.get("degraded") is True for x in parts) or failed or (f is None and any("degraded" in x for x in parts))
        att = [x.get("attempted_at") for x in parts if x.get("attempted_at")]
        return {"fetched_at": f, "attempted_at": max(att) if att else None,
                "ok": (not failed) if any(isinstance(o, bool) for o in ok) else None, "degraded": bool(degraded)}
    mac = ws.get("mac") or {}
    return {
        "cdc": one(ms.get("alerts"), ms.get("epidemics")),
        "mofa": one(ws.get("mofa")),
        "mac": {"fetched_at": mac.get("confirmed"), "attempted_at": None, "ok": None, "degraded": False},
        "cwa": one(wx.get("source")),
        "tdx": one(ms.get("flights")),
    }


def source_times(d: Path) -> dict[str, str | None]:
    """When each source was last fetched successfully, as the data files record it."""
    return {k: v["fetched_at"] for k, v in source_status(d).items()}


def _entry(key: str) -> list[str]:
    return FILES.get(key) or ["unknown"]


def _licences(srcs: list[str]) -> list[str]:
    """The licences of the data a file carries. The site's own additions (source "safetravel": translations, summaries,
    names) are listed as a source, but the code's licence is never put on third-party data."""
    return sorted({SOURCES[s]["licence"] for s in srcs if s in SOURCES and s != "safetravel"}) or \
        [SOURCES[s]["licence"] for s in srcs if s in SOURCES][:1] or ["unknown"]


def _entry_rule(rel: str, srcs: list[str], d: Path) -> dict | None:
    """sources.json files[].entries (#57): how to tell each entry's origin in a file that mixes sources."""
    rule = ENTRIES.get(rel) or (_OURS if len(srcs) > 1 else None)
    if not rule:
        return None
    out = {"rule_zh": rule["zh"], "rule_en": rule["en"]}
    manual = {"airports.json": "airports_extra.json", "countries.json": "country_names.json"}.get(rel)
    if manual:
        m = _load(C.ROOT / "data" / "manual" / manual) or {}
        mine = _load(d / rel) or {}
        out["by_source"] = {"safetravel": sorted(k for k in m if not k.startswith("_") and k in mine)}
    return out


def build_sources(d: Path) -> dict:
    d = Path(d)
    meta = _load(d / "meta.json") or {}
    status = source_status(d)
    degraded = sorted(k for k, v in status.items() if v["degraded"])
    files = []
    groups: dict[str, list[Path]] = {}

    def entry(rel, srcs, **kw):
        e = {"path": f"data/{rel}", **kw, "sources": srcs, "licences": _licences(srcs)}
        rule = _entry_rule(rel, srcs, d)
        if rule:
            e["entries"] = rule
        bad = [s for s in srcs if s in degraded]
        if bad:  # #56: this file carries a reused snapshot of these sources
            e["degraded"] = bad
        return e
    for p in sorted(d.rglob("*")):
        if not p.is_file() or p.name.startswith(".") or p.name.endswith(".tmp"):
            continue
        rel = p.relative_to(d).as_posix()
        if rel in NOT_LISTED:
            continue
        if "/" in rel:
            groups.setdefault(rel.split("/")[0] + "/", []).append(p)
            continue
        files.append(entry(rel, _entry(rel), bytes=p.stat().st_size, sha256=_sha(p), data_time=_data_time(p)))
    for p in d.iterdir():  # an empty data directory (first run without any data) is listed too
        if p.is_dir() and not p.name.startswith("."):
            groups.setdefault(p.name + "/", [])
    for g, ps in sorted(groups.items()):
        files.append(entry(g, _entry(g), files={p.relative_to(d / g).as_posix(): {"bytes": p.stat().st_size, "sha256": _sha(p)} for p in ps}))
    files.append(entry("arrivals.json", _entry("arrivals.json"),
                       note_zh="不在 git 中：由 arrivals.yml 約每 10 分鐘直接發布到 GitHub Pages（鏡像另行下載），因此不列大小與雜湊；時間見檔內 generated_at。",
                       note_en="Not in git: published straight to GitHub Pages by arrivals.yml about every 10 minutes (the mirror downloads it separately), so no size or hash; its time is the file's generated_at."))
    return {
        "generated_at": meta.get("generated_at"),
        "about_zh": "SafeTravel TW 發布的每個資料檔：大小、SHA-256、資料時間、來源、授權、上游版本、必要署名與可轉載範圍；一個檔案混合多個來源時，"
                    "entries 說明如何分辨每筆條目的來源。網站程式依 Apache License 2.0，只適用本站程式與本站整理的部分，"
                    "第三方資料保有各自的授權（NOTICE）；授權未經確認者標示「待查核」。degraded 列出最近一次更新失敗、沿用舊資料的來源。"
                    "網站、下載檔與署內鏡像都指向這一份清單（data/sources.json）。",
        "about_en": "Every data file SafeTravel TW publishes: size, SHA-256, data time, sources, licence, upstream version, "
                    "required attribution and how far it may be passed on; where one file mixes sources, entries says how to "
                    "tell each entry's origin. The site's code is Apache License 2.0, which covers only the code and what "
                    "this site compiles itself; third-party data keeps its own licence (NOTICE); a licence not yet "
                    "confirmed says \"to be confirmed\". degraded lists the sources whose latest update failed, so their "
                    "previous data is reused. The site, its downloads and the intranet mirror all point to this one list "
                    "(data/sources.json).",
        "degraded": degraded,
        "licences": LICENCES,
        "sources": {k: dict(v, version=VERSIONS[k], attribution=ATTRIBUTION[k],
                            **({kk: status[k][kk] for kk in ("fetched_at", "attempted_at", "ok", "degraded")} if k in status
                               else {"fetched_at": None}))
                    for k, v in SOURCES.items()},
        "files": files,
        "downloads": DOWNLOADS,
    }


# ------------------------------------------------------------------ sources.html (#57 r4)
def build_sources_page(src: dict) -> str:
    """The readable form of sources.json, both languages, no script: per source its licence, version, required credit
    and reuse scope; per published file its sources and licences; the files people download from the pages. Built from
    the sources.json document itself, so the two never disagree."""
    gen = src.get("generated_at") or ""
    lic, srcs = src.get("licences") or {}, src.get("sources") or {}

    def lic_name(k, zh):
        x = lic.get(k) or {}
        name = escape(x.get("name_zh" if zh else "name_en") or k)
        return f'<a href="{escape(x["url"])}" rel="noopener">{name}</a>' if x.get("url") else name

    def src_name(k, zh):
        x = srcs.get(k) or {}
        return escape(x.get("name_zh" if zh else "name_en") or k)

    def block(lang):
        zh = lang == "zh"
        t = (lambda a, b: a if zh else b)
        L = "zh" if zh else "en"
        rows = []
        for k, x in srcs.items():
            when = _fmt_time(x.get("fetched_at")) if x.get("fetched_at") else t("—", "—")
            flag = f' <b class="degraded">{t("（最近一次更新失敗，沿用舊資料）", " (latest update failed; older data reused)")}</b>' if x.get("degraded") else ""
            rows.append(
                f'<tr data-source="{escape(k)}"><th scope="row"><a href="{escape(x.get("url") or "")}" rel="noopener">{src_name(k, zh)}</a></th>'
                f'<td>{lic_name(x.get("licence"), zh)}</td><td>{escape((x.get("version") or {}).get(L, ""))}</td>'
                f'<td>{escape((x.get("attribution") or {}).get(L, ""))}</td><td>{escape((x.get("redistribution") or {}).get(L, ""))}</td>'
                f'<td>{when}{flag}</td></tr>')
        files = []
        for f in src.get("files") or []:
            names = "、".join(src_name(k, zh) for k in f.get("sources") or []) if zh else ", ".join(src_name(k, zh) for k in f.get("sources") or [])
            lics = (t("、", ", ")).join(lic_name(k, zh) for k in f.get("licences") or [])
            rule = escape((f.get("entries") or {}).get("rule_zh" if zh else "rule_en", ""))
            note = escape(f.get("note_zh" if zh else "note_en", ""))
            files.append(f'<tr><th scope="row"><code>{escape(f.get("path", ""))}</code></th><td>{names}</td><td>{lics}</td>'
                         f'<td>{escape(_fmt_time(f["data_time"])) if f.get("data_time") else "—"}</td><td>{rule}{" " if rule and note else ""}{note}</td></tr>')
        dls = []
        for d in src.get("downloads") or []:
            names = (t("、", ", ")).join(src_name(k, zh) for k in d.get("sources") or [])
            lics = (t("、", ", ")).join(lic_name(k, zh) for k in d.get("licences") or [])
            dls.append(f'<tr data-download="{escape(d.get("id", ""))}"><th scope="row"><a href="../{escape(d.get("page", ""))}">{escape(d.get("page", ""))}</a><br>'
                       f'<code>{escape(d.get("file", ""))}</code></th><td>{names}</td><td>{lics}</td><td>{escape(d.get("note_zh" if zh else "note_en", ""))}</td></tr>')
        return f"""
  <main class="help" lang="{'zh-Hant' if zh else 'en'}" data-testid="sources-{lang}">
    <h1>{t('資料來源與授權清單', 'Sources and licences')}</h1>
    <p class="lede">{escape(src.get('about_zh' if zh else 'about_en') or '')}</p>
    <p class="note">{t('清單時間：', 'List time: ')}<time datetime="{escape(gen)}">{_fmt_time(gen)}</time>{t('（台北時間）', ' (Taipei)')} ·
      {t('機器可讀版', 'Machine-readable')}: <a href="{SOURCES_FILE}" data-testid="sources-json"><code>data/{SOURCES_FILE}</code></a> ·
      <a href="../help.html">{t('使用說明', 'Help')}</a></p>
    <h2>{t('來源', 'Sources')}</h2>
    <div class="tbl"><table>
      <thead><tr><th scope="col">{t('來源', 'Source')}</th><th scope="col">{t('授權', 'Licence')}</th><th scope="col">{t('版本', 'Version')}</th><th scope="col">{t('必要署名', 'Required credit')}</th><th scope="col">{t('可轉載範圍', 'Reuse')}</th><th scope="col">{t('最近成功下載', 'Last download')}</th></tr></thead>
      <tbody>{''.join(rows)}</tbody></table></div>
    <h2>{t('下載檔', 'Downloads')}</h2>
    <div class="tbl"><table>
      <thead><tr><th scope="col">{t('頁面與檔名', 'Page and file')}</th><th scope="col">{t('來源', 'Sources')}</th><th scope="col">{t('授權', 'Licences')}</th><th scope="col">{t('說明', 'Notes')}</th></tr></thead>
      <tbody>{''.join(dls)}</tbody></table></div>
    <h2>{t('發布的資料檔', 'Published data files')}</h2>
    <p class="note">{t('每個檔案的大小與 SHA-256 見機器可讀版。', 'Sizes and SHA-256 of every file are in the machine-readable list.')}</p>
    <div class="tbl"><table>
      <thead><tr><th scope="col">{t('檔案', 'File')}</th><th scope="col">{t('來源', 'Sources')}</th><th scope="col">{t('授權', 'Licences')}</th><th scope="col">{t('資料時間', 'Data time')}</th><th scope="col">{t('條目來源', 'Origin of entries')}</th></tr></thead>
      <tbody>{''.join(files)}</tbody></table></div>
  </main>"""

    return f"""<!doctype html>
<html lang="zh-Hant" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="safetravel-data-time" content="{escape(gen)}">
  <title>資料來源與授權清單 · Sources and licences · SafeTravel TW</title>
  <link rel="icon" href="../favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="../m.css">
  <link rel="stylesheet" href="../help.css">
</head>
<!-- Generated by pipeline/published.py from sources.json with every export (#57). Do not edit by hand. -->
<body class="help-page static-page sources-page">
{block('zh')}
{block('en')}
</body>
</html>
"""


# ------------------------------------------------------------------ static.html
def _fmt_time(ts: str | None) -> str:
    if not ts:
        return "—"
    try:
        from .export import _ts
        return _ts(ts).strftime("%Y-%m-%d %H:%M")
    except (ValueError, TypeError):
        return escape(str(ts))


def _cdc_rows(alerts: dict, level: int) -> list[dict]:
    names = alerts.get("diseases") or {}
    out = []
    for iso, c in sorted((alerts.get("countries") or {}).items(), key=lambda kv: kv[1].get("name_en") or kv[0]):
        if c.get("max_level") != level:
            continue
        dz, de = [], []
        for a in c.get("alerts") or []:
            if a.get("level") != level:
                continue
            area_zh, area_en = a.get("area_zh") or "", a.get("area_en") or a.get("area_zh") or ""
            if not area_zh and a.get("iso_sub"):  # #62: a local notice whose area CDC did not name (only its code)
                area_zh, area_en = f"未具名地區 {a['iso_sub']}", f"Unnamed area {a['iso_sub']}"
            en = (names.get(a["disease"]) or {}).get("en") or a["disease"]
            dz.append(a["disease"] + (f"（{area_zh}）" if area_zh else ""))
            de.append(en + (f" ({area_en})" if area_en else ""))
        out.append({"iso": iso, "zh": c.get("name_zh") or iso, "en": c.get("name_en") or iso,
                    "dz": list(dict.fromkeys(dz)), "de": list(dict.fromkeys(de))})
    return out


def _mofa_rows(warn: dict, level: int) -> list[dict]:
    out = []
    for iso, c in sorted((warn.get("countries") or {}).items(), key=lambda kv: kv[1].get("name_en") or kv[0]):
        if (c.get("max_level") or c.get("level") or 0) != level:
            continue
        out.append({"iso": iso, "zh": c.get("name_zh") or iso, "en": c.get("name_en") or iso,
                    "part": (c.get("level") or 0) < level, "mac": c.get("source") == "mac", "url": c.get("url") or ""})
    return out


# ------------------------------------------------------------------ #41 r4 / #60: may an empty list say "none"?
STALE_HOURS = 26  # util.js ALERTS_STALE_HOURS
CLOCK_SKEW_MIN = 5  # util.js CDC_CLOCK_SKEW_MIN: a source time this far after the publish time is still accepted
_TIME_FLOOR = "2016-01-01T00:00:00+00:00"  # util.js CDC_TIME_FLOOR: an earlier time (epoch 0) is no download time


def _record_time(v):
    """datetime (Taipei) of a download-record time (util.js recordTime): a REAL time in the pipeline's format with an
    offset (isotime.parse: 02-30 or 24:00 is not rolled over to another moment, #46 r7), not before 2016; else None (a
    date alone, a number, epoch 0, a day the calendar does not have, garbage)."""
    from . import isotime
    t = isotime.parse(v)
    return t.astimezone(C.TAIPEI) if t is not None and t >= isotime.parse(_TIME_FLOOR) else None


def record_vouches(rec, ref: str | None, max_age_h: float | None = STALE_HOURS) -> bool:
    """THE rule of util.js cdcRecordCheck().trusted, at the publish time `ref` ("now" of a page built by the pipeline):
    the record positively says the latest download succeeded — ok is the boolean True; degraded, when present, a boolean
    and not True; fetched_at a readable time not later than `ref` + CLOCK_SKEW_MIN and (with max_age_h) under max_age_h
    older than `ref`; attempted_at, when present, readable, not later than `ref` + the tolerance, and the download not
    ending more than the tolerance after the attempt began (#41 r5)."""
    from datetime import timedelta
    if not isinstance(rec, dict) or rec.get("ok") is not True:
        return False
    if "degraded" in rec and not isinstance(rec["degraded"], bool) or rec.get("degraded") is True:
        return False
    fetched = _record_time(rec.get("fetched_at"))
    if fetched is None:
        return False
    skew = timedelta(minutes=CLOCK_SKEW_MIN)
    attempted = None
    if rec.get("attempted_at") is not None:
        attempted = _record_time(rec["attempted_at"])
        if attempted is None or fetched > attempted + skew:
            return False
    now = _record_time(ref) if ref else None
    if now is None:  # no publish time to judge against: nothing is vouched for
        return False
    if fetched > now + skew or (attempted is not None and attempted > now + skew):
        return False
    return max_age_h is None or (now - fetched).total_seconds() / 3600 < max_age_h


def zero_state(doc_ok: bool, rec, empty: bool, ref: str | None, max_age_h: float | None = STALE_HOURS) -> tuple[str, str]:
    """THE rule of util.js alertsFreshness().trusted / alertsUsable, applied when the pages are generated, for one
    source's lists. Returns (state, time of the kept data as "M/D HH:MM" or ""):

    - "ok": the download record `rec` vouches for the data at the publish time `ref` (record_vouches: ok is True, not
      reused, readable times not after the publish time beyond CLOCK_SKEW_MIN, fetched_at under `max_age_h` old) — an
      empty list is a real "none" (目前沒有 / None at present);
    - "dated": usable data that is not vouched for (reused after a failed update, or old) whose record still shows a
      successful download (record_shows_download, #41 r6) at a readable time not after the publish time — an empty list
      reads "none in the data of <time>, not confirmed as current";
    - "unknown": no readable data, an EMPTY snapshot nobody vouches for (reused, never downloaded, no record, a record
      that does not confirm the download or with a time after the publish time), or populated data whose record shows no
      successful download (ok not a boolean, unreadable / inconsistent times, #41 r6) or has no usable download time
      where a list is empty — "cannot be determined" + the official page.
    """
    from datetime import timedelta
    if not doc_ok:
        return "unknown", ""
    if record_vouches(rec, ref, max_age_h):
        return "ok", ""
    rec = rec if isinstance(rec, dict) else {}
    fetched = _record_time(rec.get("fetched_at"))
    now = _record_time(ref) if ref else None
    # a download time after the publish time cannot date anything (#41 r5)
    at = _md_hm(rec["fetched_at"]) if fetched is not None and (now is None or fetched <= now + timedelta(minutes=CLOCK_SKEW_MIN)) else ""
    if empty or not at or not record_shows_download(rec, now):
        return "unknown", ""
    return "dated", at


def record_shows_download(rec, now=None) -> bool:
    """util.js cdcRecordCheck().recorded (#41 r6), apart from the time checks zero_state already makes: the record at
    least shows a successful download at fetched_at (an old one, or one followed by a failed attempt: ok False). `ok`
    must be a boolean, `degraded` a boolean when present, `attempted_at` readable when present, not more than
    CLOCK_SKEW_MIN before fetched_at and (with `now`, the build time) not after now + CLOCK_SKEW_MIN. Without that, a list missing a place is "cannot be determined", not "none in the
    data of <time>"."""
    from datetime import timedelta
    if not isinstance(rec, dict) or not isinstance(rec.get("ok"), bool):
        return False
    if "degraded" in rec and not isinstance(rec["degraded"], bool):
        return False
    fetched = _record_time(rec.get("fetched_at"))
    if fetched is None:
        return False
    if rec.get("attempted_at") is not None:
        attempted = _record_time(rec["attempted_at"])
        if attempted is None or fetched > attempted + timedelta(minutes=CLOCK_SKEW_MIN):
            return False
        if now is not None and attempted > now + timedelta(minutes=CLOCK_SKEW_MIN):
            return False
    return True


def cdc_zero_state(meta: dict, alerts) -> tuple[str, str]:
    """zero_state for the Taiwan CDC level lists: alerts.json, with meta.json sources.alerts (else alerts.json's own
    `source`) as the download record."""
    ok = isinstance(alerts, dict) and isinstance(alerts.get("countries"), dict)
    rec = ((meta or {}).get("sources") or {}).get("alerts") if isinstance(meta, dict) else None
    if not isinstance(rec, dict) and ok:
        rec = alerts.get("source")
    return zero_state(ok, rec, not (ok and alerts["countries"]), (meta or {}).get("generated_at"))


def mofa_zero_state(meta: dict, warn) -> tuple[str, str]:
    """zero_state for the MOFA red / orange lists: warnings.json and its sources.mofa (MOFA has no 26 h rule)."""
    ok = isinstance(warn, dict) and isinstance(warn.get("countries"), dict)
    rec = (warn.get("sources") or {}).get("mofa") if ok else None
    return zero_state(ok, rec, not (ok and warn["countries"]), (meta or {}).get("generated_at"), None)


UNKNOWN_TEXT = {
    "cdc": ("無法判定：暫無可用的疾管署分級資料（不代表沒有），請以疾管署網站為準。",
            "Cannot be determined: no usable Taiwan CDC level data right now (this does not mean there are none). "
            "Check the Taiwan CDC website."),
    "mofa": ("無法判定：暫無可用的外交部旅遊警示資料（不代表沒有），請以外交部網站為準。",
             "Cannot be determined: no usable MOFA travel warning data right now (this does not mean there are none). "
             "Check the MOFA website."),
}
OFFICIAL = {"cdc": CDC_LEVELS_URL, "mofa": BOCA_URL}


def none_html(src: str, zs: tuple[str, str], lang: str) -> str:
    """The sentence for an empty list (zh, en, or "both" for the bilingual brief), per zero_state. `data-none` marks a
    real "none", `data-unknown` "cannot be determined"; pipeline validate checks that neither lies (#60 r4)."""
    state, at = zs
    texts = {
        "ok": ("目前沒有", "None at present."),
        "dated": (f"{at} 的資料中沒有（未確認為最新，可能已變動）", f"None in the data of {at} (not confirmed as current; may have changed)."),
        "unknown": UNKNOWN_TEXT[src],
    }[state]
    if lang == "both":
        body = f'{escape(texts[0])} <span lang="en">{escape(texts[1])}</span>'
    else:
        body = escape(texts[0] if lang == "zh" else texts[1])
    if state == "unknown":
        return f'<p data-unknown="{src}" role="status">{body} <a href="{escape(OFFICIAL[src])}" rel="noopener">↗</a></p>'
    return f'<p data-{"none" if state == "ok" else "dated"}="{src}">{body}</p>'


def count_text(rows: list, zs: tuple[str, str]) -> str:
    """The number in a heading: "—" when an empty list is not a real zero (#60 r4)."""
    return str(len(rows)) if rows or zs[0] == "ok" else "—"


def _list(rows: list[dict], lang: str, kind: str, zs: tuple[str, str] = ("ok", "")) -> str:
    if not rows:
        return none_html(kind, zs, lang)
    li = []
    for r in rows:
        name = escape(r[lang])
        if kind == "cdc":
            dis = escape("、".join(r["dz"]) if lang == "zh" else ", ".join(r["de"]))
            li.append(f"<li><b>{name}</b> <code>{r['iso']}</code>{'：' if lang == 'zh' else ': '}{dis}</li>")
        else:
            extra = []
            if r["part"]:
                extra.append("部分地區" if lang == "zh" else "some areas")
            if r["mac"]:
                extra.append("陸委會" if lang == "zh" else "MAC")
            tag = f" <span>（{'、'.join(extra)}）</span>" if extra and lang == "zh" else (f" <span>({', '.join(extra)})</span>" if extra else "")
            link = f' <a href="{escape(r["url"])}" rel="noopener">{"原文" if lang == "zh" else "notice"}</a>' if r["url"].startswith("https://") else ""
            li.append(f"<li><b>{name}</b> <code>{r['iso']}</code>{tag}{link}</li>")
    return "<ul>" + "".join(li) + "</ul>"


def _md_hm(ts: str | None) -> str:
    try:
        from .export import _ts
        t = _ts(ts)
        return f"{t.month}/{t.day} {t:%H:%M}"
    except (ValueError, TypeError):
        return ""


SRC_NAME = {"cdc": ("疾管署", "Taiwan CDC"), "mofa": ("外交部", "MOFA"), "tdx": ("航班", "Flights"), "cwa": ("氣象署", "CWA")}


def degraded_notes(status: dict, lang: str) -> list[str]:
    """One plain sentence per source whose published snapshot is reused (#56), e.g. 「疾管署：沿用 12/18 21:17 的資料（最近一次更新失敗）」.
    Escaped HTML text."""
    out = []
    for k in ("cdc", "mofa"):
        st = status.get(k) or {}
        if not st.get("degraded"):
            continue
        zh, en = SRC_NAME[k]
        at = _md_hm(st.get("fetched_at"))
        if lang == "zh":
            out.append(f"{zh}：沿用 {at} 的資料（最近一次更新失敗）" if at else f"{zh}：尚無成功下載的資料，時間未知（最近一次更新失敗）")
        else:
            out.append(f"{en}: showing data from {at} (the latest update failed)" if at
                       else f"{en}: no successful download yet, time unknown (the latest update failed)")
    return [escape(x) for x in out]


def build_static(d: Path) -> str:
    d = Path(d)
    meta, alerts, warn = (_obj(_load(d / n)) for n in ("meta.json", "alerts.json", "warnings.json"))
    gen = meta.get("generated_at") or ""
    status = source_status(d)
    times = {k: v["fetched_at"] for k, v in status.items()}
    l3, l2 = _cdc_rows(alerts, 3), _cdc_rows(alerts, 2)
    red, orange = _mofa_rows(warn, 4), _mofa_rows(warn, 3)
    zc, zm = cdc_zero_state(meta, _load(d / "alerts.json")), mofa_zero_state(meta, _load(d / "warnings.json"))  # #60 r4
    # only a worldwide scope a person read on the CDC level page and recorded (#62, any level); a count-based candidate
    # is not "worldwide"
    glob_rows = [g for g in alerts.get("global") or [] if isinstance(g, dict) and g.get("status") == "confirmed"]
    names = alerts.get("diseases") or {}
    cl, wl = alerts.get("levels") or {}, warn.get("levels") or {}

    def lab(levels, n, lang, fallback):
        return escape((levels.get(str(n)) or {}).get("zh" if lang == "zh" else "en") or fallback)

    def glob(lang):
        if not glob_rows:
            return ""
        zh, cs = lang == "zh", alerts.get("countries") or {}

        def one(g):
            src = str(g.get("source_url") or "")
            src = src if CDC_PAGE.match(src) else CDC_LEVELS_URL
            name = g["disease"] if zh else (names.get(g["disease"]) or {}).get("en") or g["disease"]
            lv = f"：第{g['level']}級" if zh else f": level {g['level']}"
            at = (f'（<a href="{escape(src)}" rel="noopener">疾管署官網列為全球</a>）' if zh else
                  f' (<a href="{escape(src)}" rel="noopener">listed as worldwide on Taiwan CDC’s website</a>)')
            ul = [i for i in g.get("unlisted") or [] if isinstance(i, str)]
            more = ""
            if g.get("applied_to_all") is True and ul:
                pl = ("、" if zh else ", ").join(escape(str((cs.get(i) or {}).get("name_zh" if zh else "name_en") or i))
                                                 for i in ul)
                more = (f"<br>疾管署的逐國清單沒有列出以下地方，本站依官網的「全球」列示一併標示（{len(ul)} 地）：{pl}" if zh else
                        f"<br>Taiwan CDC’s country-by-country list does not include these places; they show this notice "
                        f"because the website lists it as worldwide ({len(ul)}): {pl}")
            return f'<li data-testid="static-global"><b>{escape(name)}</b>{lv}{at}{more}</li>'
        return f"<h3>{'適用全球' if zh else 'Worldwide'}</h3><ul>{''.join(one(g) for g in glob_rows)}</ul>"

    def block(lang):
        zh = lang == "zh"
        t = (lambda a, b: a if zh else b)
        return f"""
  <main class="help" lang="{'zh-Hant' if zh else 'en'}" data-testid="static-{lang}">
    <h1>{t('SafeTravel TW 精簡版', 'SafeTravel TW basic page')}</h1>
    <p class="lede">{t('不需 JavaScript 的精簡頁面：列出疾管署第三級與第二級旅遊疫情建議、外交部紅色與橙色旅遊警示，以及官方來源連結。每次資料更新時重新產生；以各機關最新公告為準。',
                     'A page that works without JavaScript: Taiwan CDC level 3 and level 2 travel health notices, MOFA red and orange travel warnings, and links to the official sources. Rebuilt with every data update; the agencies’ latest announcements prevail.')}</p>
    <p class="note">{t('發布時間：', 'Published: ')}<time data-testid="static-date" datetime="{escape(gen)}">{_fmt_time(gen)}</time>{t('（台北時間）', ' (Taipei)')} ·
      {t('疾管署資料下載', 'Taiwan CDC data downloaded')} <time data-testid="static-cdc-time">{_fmt_time(times['cdc']) if times['cdc'] else t('未知', 'unknown')}</time> ·
      {t('外交部', 'MOFA')} {_fmt_time(times['mofa']) if times['mofa'] else t('未知', 'unknown')}</p>
    {''.join(f'<p class="note degraded" role="status" data-testid="static-degraded">{x}</p>' for x in degraded_notes(status, lang))}
    <section>
      <h2><span class="badge lvl-3">{lab(cl, 3, lang, t('第三級', 'Level 3'))}</span> {t('疾管署旅遊疫情建議', 'Taiwan CDC travel health notice')}{t('（', ' (')}{count_text(l3, zc)}{t('）', ')')}</h2>
      {_list(l3, lang, 'cdc', zc)}
      <h2><span class="badge lvl-2">{lab(cl, 2, lang, t('第二級', 'Level 2'))}</span> {t('疾管署旅遊疫情建議', 'Taiwan CDC travel health notice')}{t('（', ' (')}{count_text(l2, zc)}{t('）', ')')}</h2>
      {_list(l2, lang, 'cdc', zc)}
      {glob(lang)}
      <p><a href="{CDC_LEVELS_URL}" rel="noopener">{t('疾管署國際旅遊疫情建議等級（官方）', 'Taiwan CDC travel health notices (official)')}</a></p>
    </section>
    <section>
      <h2><span class="badge wl-4">{lab(wl, 4, lang, t('紅色', 'Red'))}</span> {t('外交部旅遊警示', 'MOFA travel warning')}{t('（', ' (')}{count_text(red, zm)}{t('）', ')')}</h2>
      {_list(red, lang, 'mofa', zm)}
      <h2><span class="badge wl-3">{lab(wl, 3, lang, t('橙色', 'Orange'))}</span> {t('外交部旅遊警示', 'MOFA travel warning')}{t('（', ' (')}{count_text(orange, zm)}{t('）', ')')}</h2>
      {_list(orange, lang, 'mofa', zm)}
      <p><a href="{BOCA_URL}" rel="noopener">{t('外交部領事事務局國外旅遊警示分級（官方）', 'MOFA BOCA travel warnings (official)')}</a> ·
         <a href="{escape(MAC_URL)}" rel="noopener">{t('陸委會（中國大陸、香港、澳門）', 'MAC (mainland China, Hong Kong, Macau)')}</a></p>
    </section>
    <section>
      <h2>{t('完整網站', 'Full site')}</h2>
      <p>{t('啟用 JavaScript 後可使用：', 'With JavaScript on:')} <a href="../">{t('情報板（地圖）', 'Map dashboard')}</a> ·
         <a href="../trip.html">{t('出國前查詢', 'Pre-trip check')}</a> · <a href="../m.html">{t('快查', 'Quick check')}</a> ·
         <a href="../help.html">{t('使用說明', 'Help')}</a> · <a href="{SOURCES_PAGE}">{t('資料來源與授權清單', 'Sources and licences')}</a> ·
         <a href="{CDC_HOME}" rel="noopener">{t('疾管署網站', 'Taiwan CDC website')}</a></p>
    </section>
  </main>"""

    return f"""<!doctype html>
<html lang="zh-Hant" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="safetravel-data-time" content="{escape(gen)}">
  <title>SafeTravel TW 精簡版 · Basic page</title>
  <link rel="icon" href="../favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="../m.css">
  <link rel="stylesheet" href="../help.css">
</head>
<!-- Generated by pipeline/published.py with every export (#60): no script, nothing from the address bar.
     Do not edit by hand. -->
<body class="help-page static-page">
{block('zh')}
{block('en')}
</body>
</html>
"""


def build_brief(d: Path) -> str:
    """static-brief.html (#60): what every page's <noscript> shows in place (in a frame) — the dates, reused-data
    warnings, CDC level 3, MOFA red and official links, both languages, no script. Links open in the whole window."""
    d = Path(d)
    meta, alerts, warn = (_obj(_load(d / n)) for n in ("meta.json", "alerts.json", "warnings.json"))
    gen = meta.get("generated_at") or ""
    status = source_status(d)
    cdc_at, mofa_at = status["cdc"]["fetched_at"], status["mofa"]["fetched_at"]
    l3, l2, red = _cdc_rows(alerts, 3), _cdc_rows(alerts, 2), _mofa_rows(warn, 4)
    zc, zm = cdc_zero_state(meta, _load(d / "alerts.json")), mofa_zero_state(meta, _load(d / "warnings.json"))  # #60 r4
    period = ((meta.get("sources") or {}).get("alerts") or {}).get("period") or {}
    unk = '未知 <span lang="en">unknown</span>'

    def names(rows, cdc):
        if not rows:
            return none_html("cdc" if cdc else "mofa", zc if cdc else zm, "both")
        li = []
        for r in rows:
            dis = f'：{escape("、".join(r["dz"]))}' if cdc and r["dz"] else ""
            li.append(f'<li><b>{escape(r["zh"])}</b> <span lang="en">{escape(r["en"])}</span>{dis}</li>')
        return "<ul>" + "".join(li) + "</ul>"
    full = '<a href="static.html">完整清單 <span lang="en">full list</span></a>'
    l2_line = (f'<p>第二級 <span lang="en">Level 2</span>：{len(l2)} 個國家或地區 <span lang="en">places</span> · {full}</p>'
               if l2 or zc[0] == "ok" else
               f'<div class="brief-l2">第二級 <span lang="en">Level 2</span>：{none_html("cdc", zc, "both")}<p>{full}</p></div>')
    notes = "".join(f'<p class="note degraded" role="status" data-testid="brief-degraded">{z}<br><span lang="en">{e}</span></p>'
                    for z, e in zip(degraded_notes(status, "zh"), degraded_notes(status, "en")))
    return f"""<!doctype html>
<html lang="zh-Hant" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="safetravel-data-time" content="{escape(gen)}">
  <title>旅遊疫情基本警示 · Basic travel health warnings</title>
  <base target="_top">
  <link rel="stylesheet" href="../m.css">
  <link rel="stylesheet" href="../help.css">
</head>
<!-- Generated by pipeline/published.py with every export (#60); shown inside every page's <noscript>. Do not edit. -->
<body class="help-page static-page brief-page">
  <main class="help" data-testid="brief">
    <h1>旅遊疫情基本警示 <span lang="en">Basic travel health warnings</span></h1>
    <p class="note">發布 <span lang="en">Published</span> <time data-testid="brief-date" datetime="{escape(gen)}">{_fmt_time(gen) if gen else unk}</time>（台北時間 <span lang="en">Taipei</span>）<br>
      疾管署資料下載 <span lang="en">Taiwan CDC downloaded</span> <time data-testid="brief-cdc-time">{_fmt_time(cdc_at) if cdc_at else unk}</time>{f' · 最新生效日 <span lang="en">latest effective</span> {escape(period["to"])}' if period.get("to") else ''}<br>
      外交部 <span lang="en">MOFA</span> {_fmt_time(mofa_at) if mofa_at else unk}</p>
    {notes}
    <h2>疾管署第三級旅遊疫情建議 <span lang="en">Taiwan CDC level 3</span>（{count_text(l3, zc)}）</h2>
    {names(l3, True)}
    {l2_line}
    <h2>外交部紅色旅遊警示 <span lang="en">MOFA red travel warning</span>（{count_text(red, zm)}）</h2>
    {names(red, False)}
    <p><a href="{CDC_LEVELS_URL}" rel="noopener">疾管署國際旅遊疫情建議（官方） <span lang="en">Taiwan CDC travel health notices (official)</span></a><br>
       <a href="{BOCA_URL}" rel="noopener">外交部國外旅遊警示（官方） <span lang="en">MOFA travel warnings (official)</span></a><br>
       <a href="static.html">精簡版（不需 JavaScript） <span lang="en">Basic page, no JavaScript needed</span></a> ·
       <a href="{SOURCES_PAGE}">資料來源與授權清單 <span lang="en">Sources and licences</span></a></p>
  </main>
</body>
</html>
"""


def write(d: Path | None = None) -> None:
    """static.html and static-brief.html first (sources.json lists them with their hashes), then sources.json."""
    d = Path(d or C.web_data())
    (d / STATIC_FILE).write_text(build_static(d), encoding="utf-8")
    (d / BRIEF_FILE).write_text(build_brief(d), encoding="utf-8")
    src = build_sources(d)
    C.write_json(d / SOURCES_FILE, src)
    (d / SOURCES_PAGE).write_text(build_sources_page(src), encoding="utf-8")
