"""Files about the published data, written last by every export (and by `python -m pipeline static`):

- web/data/static.html (#60): a small page that works with JavaScript off — data date, Taiwan CDC level 3 and 2
  destinations with their diseases, MOFA red / orange (MAC for mainland China, Hong Kong, Macau) and links to the
  official sources. Plain HTML under the site's CSP (no script, no inline style), both languages.
- web/data/sources.json (#57): every published data file with its size, sha256, data time, sources, licences and
  how far it may be passed on; the mirror copies it with the rest of web/data and `pipeline validate` checks it.

Both are built from the JSON files already in web/data, never from the database, and take their time stamp from
meta.json: the same data files always give the same two files (idempotent), so they can be rebuilt on their own after
data files changed without an export (`python -m pipeline static`).
"""
from __future__ import annotations

import hashlib
import json
from html import escape
from pathlib import Path

from . import common as C

SOURCES_FILE = "sources.json"
STATIC_FILE = "static.html"
# files under web/data that are not data, or not committed (arrivals.json: published straight to Pages every ~10 min)
NOT_LISTED = {SOURCES_FILE, "arrivals.json"}

CDC_LEVELS_URL = "https://www.cdc.gov.tw/InternationalEpidemicLevel/Index/NlUwZUNvckRWQ09CbDJkRVFjaExjUT09"  # web/js/state.js
CDC_HOME = "https://www.cdc.gov.tw/"
BOCA_URL = "https://www.boca.gov.tw/sp-trwa-list-1.html"
MAC_URL = "https://www.mac.gov.tw/News.aspx?n=E0243AD02975213D&sms=EF1DC35EB9749B36"

# ------------------------------------------------------------------ licences and sources (README "授權", NOTICE)
SEE_SOURCE = {"zh": "見來源網站", "en": "see source"}
LICENCES = {
    "ogdl": {"name_zh": "政府資料開放授權條款", "name_en": "Open Government Data License", "url": "https://data.gov.tw/license"},
    "odbl-1.0": {"name_zh": "開放資料庫授權 ODbL 1.0", "name_en": "Open Database License (ODbL) 1.0",
                 "url": "https://opendatacommons.org/licenses/odbl/1-0/"},
    "public-domain": {"name_zh": "公眾領域", "name_en": "Public domain", "url": "https://www.naturalearthdata.com/"},
    "apache-2.0": {"name_zh": "Apache License 2.0（本站程式與本站自行整理的內容，見 NOTICE）",
                   "name_en": "Apache License 2.0 (this site's code and content it compiles itself; see NOTICE)",
                   "url": "https://www.apache.org/licenses/LICENSE-2.0"},
    "unknown": {"name_zh": SEE_SOURCE["zh"], "name_en": SEE_SOURCE["en"], "url": None},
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
    "airports.json": ["openflights"],          # derived database: provided under the ODbL as a whole (README, NOTICE)
    "countries.json": ["world-countries"],
    "world.json": ["world-atlas"],
    "world-110m.json": ["world-atlas"],
    STATIC_FILE: ["cdc", "mofa", "mac", "safetravel"],
    "arrivals.json": ["tdx", "openflights", "safetravel"],
}


def _sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def _load(p: Path):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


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


def source_times(d: Path) -> dict[str, str | None]:
    """When each source was last fetched, as the data files record it."""
    meta, warn, wx = _load(d / "meta.json") or {}, _load(d / "warnings.json") or {}, _load(d / "weather.json") or {}
    ms, ws = meta.get("sources") or {}, warn.get("sources") or {}
    return {
        "cdc": ((ms.get("alerts") or {}).get("fetched_at")),
        "mofa": ((ws.get("mofa") or {}).get("fetched_at")),
        "mac": ((ws.get("mac") or {}).get("confirmed")),
        "cwa": wx["source"].get("fetched_at") if isinstance(wx.get("source"), dict) else None,
        "tdx": ((ms.get("flights") or {}).get("fetched_at")),
    }


def _entry(key: str) -> list[str]:
    return FILES.get(key) or ["unknown"]


def _licences(srcs: list[str]) -> list[str]:
    """The licences of the data a file carries. The site's own additions (source "safetravel": translations, summaries,
    names) are listed as a source, but the code's licence is never put on third-party data."""
    return sorted({SOURCES[s]["licence"] for s in srcs if s in SOURCES and s != "safetravel"}) or \
        [SOURCES[s]["licence"] for s in srcs if s in SOURCES][:1] or ["unknown"]


def build_sources(d: Path) -> dict:
    d = Path(d)
    meta = _load(d / "meta.json") or {}
    times = source_times(d)
    files = []
    groups: dict[str, list[Path]] = {}
    for p in sorted(d.rglob("*")):
        if not p.is_file() or p.name.startswith(".") or p.name.endswith(".tmp"):
            continue
        rel = p.relative_to(d).as_posix()
        if rel in NOT_LISTED:
            continue
        if "/" in rel:
            groups.setdefault(rel.split("/")[0] + "/", []).append(p)
            continue
        srcs = _entry(rel)
        files.append({"path": f"data/{rel}", "bytes": p.stat().st_size, "sha256": _sha(p), "data_time": _data_time(p),
                      "sources": srcs, "licences": _licences(srcs)})
    for g, ps in sorted(groups.items()):
        srcs = _entry(g)
        files.append({"path": f"data/{g}", "sources": srcs, "licences": _licences(srcs),
                      "files": {p.relative_to(d / g).as_posix(): {"bytes": p.stat().st_size, "sha256": _sha(p)} for p in ps}})
    files.append({"path": "data/arrivals.json", "sources": _entry("arrivals.json"),
                  "licences": _licences(_entry("arrivals.json")),
                  "note_zh": "不在 git 中：由 arrivals.yml 約每 10 分鐘直接發布到 GitHub Pages（鏡像另行下載），因此不列大小與雜湊；時間見檔內 generated_at。",
                  "note_en": "Not in git: published straight to GitHub Pages by arrivals.yml about every 10 minutes (the mirror downloads it separately), so no size or hash; its time is the file's generated_at."})
    return {
        "generated_at": meta.get("generated_at"),
        "about_zh": "SafeTravel TW 發布的每個資料檔：大小、SHA-256、資料時間、來源、授權與可轉載範圍。網站程式依 Apache License 2.0，"
                    "第三方資料保有各自的授權（NOTICE）；授權不明者標示「見來源網站」。",
        "about_en": "Every data file SafeTravel TW publishes: size, SHA-256, data time, sources, licence and how far it may be "
                    "passed on. The site's code is Apache License 2.0; third-party data keeps its own licence (NOTICE); "
                    "where it is not known the entry says \"see source\".",
        "licences": LICENCES,
        "sources": {k: dict(v, fetched_at=times.get(k)) for k, v in SOURCES.items()},
        "files": files,
    }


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


def _list(rows: list[dict], lang: str, kind: str) -> str:
    if not rows:
        return f"<p>{'目前沒有' if lang == 'zh' else 'None at present.'}</p>"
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


def build_static(d: Path) -> str:
    d = Path(d)
    meta, alerts, warn = _load(d / "meta.json") or {}, _load(d / "alerts.json") or {}, _load(d / "warnings.json") or {}
    gen = meta.get("generated_at") or ""
    times = source_times(d)
    l3, l2 = _cdc_rows(alerts, 3), _cdc_rows(alerts, 2)
    red, orange = _mofa_rows(warn, 4), _mofa_rows(warn, 3)
    # only a worldwide scope CDC declared and a person verified (#62); a count-based candidate is not "worldwide"
    glob_rows = [g for g in alerts.get("global") or [] if (g.get("level") or 0) >= 2 and g.get("status") == "confirmed"]
    names = alerts.get("diseases") or {}
    cl, wl = alerts.get("levels") or {}, warn.get("levels") or {}

    def lab(levels, n, lang, fallback):
        return escape((levels.get(str(n)) or {}).get("zh" if lang == "zh" else "en") or fallback)

    def glob(lang):
        if not glob_rows:
            return ""
        items = "".join(
            f"<li><b>{escape(g['disease'] if lang == 'zh' else (names.get(g['disease']) or {}).get('en') or g['disease'])}</b>"
            f"{'：第' + str(g['level']) + '級' if lang == 'zh' else ': level ' + str(g['level'])}</li>" for g in glob_rows)
        return f"<h3>{'適用全球' if lang == 'zh' else 'Worldwide'}</h3><ul>{items}</ul>"

    def block(lang):
        zh = lang == "zh"
        t = (lambda a, b: a if zh else b)
        return f"""
  <main class="help" lang="{'zh-Hant' if zh else 'en'}" data-testid="static-{lang}">
    <h1>{t('SafeTravel TW 精簡版', 'SafeTravel TW basic page')}</h1>
    <p class="lede">{t('不需 JavaScript 的精簡頁面：列出疾管署第三級與第二級旅遊疫情建議、外交部紅色與橙色旅遊警示，以及官方來源連結。每次資料更新時重新產生；以各機關最新公告為準。',
                     'A page that works without JavaScript: Taiwan CDC level 3 and level 2 travel health notices, MOFA red and orange travel warnings, and links to the official sources. Rebuilt with every data update; the agencies’ latest announcements prevail.')}</p>
    <p class="note">{t('資料時間：', 'Data time: ')}<time data-testid="static-date" datetime="{escape(gen)}">{_fmt_time(gen)}</time>{t('（台北時間）', ' (Taipei)')} ·
      {t('疾管署', 'Taiwan CDC')} {_fmt_time(times['cdc'])} · {t('外交部', 'MOFA')} {_fmt_time(times['mofa'])}</p>
    <section>
      <h2><span class="badge lvl-3">{lab(cl, 3, lang, t('第三級', 'Level 3'))}</span> {t('疾管署旅遊疫情建議', 'Taiwan CDC travel health notice')}{t('（', ' (')}{len(l3)}{t('）', ')')}</h2>
      {_list(l3, lang, 'cdc')}
      <h2><span class="badge lvl-2">{lab(cl, 2, lang, t('第二級', 'Level 2'))}</span> {t('疾管署旅遊疫情建議', 'Taiwan CDC travel health notice')}{t('（', ' (')}{len(l2)}{t('）', ')')}</h2>
      {_list(l2, lang, 'cdc')}
      {glob(lang)}
      <p><a href="{CDC_LEVELS_URL}" rel="noopener">{t('疾管署國際旅遊疫情建議等級（官方）', 'Taiwan CDC travel health notices (official)')}</a></p>
    </section>
    <section>
      <h2><span class="badge wl-4">{lab(wl, 4, lang, t('紅色', 'Red'))}</span> {t('外交部旅遊警示', 'MOFA travel warning')}{t('（', ' (')}{len(red)}{t('）', ')')}</h2>
      {_list(red, lang, 'mofa')}
      <h2><span class="badge wl-3">{lab(wl, 3, lang, t('橙色', 'Orange'))}</span> {t('外交部旅遊警示', 'MOFA travel warning')}{t('（', ' (')}{len(orange)}{t('）', ')')}</h2>
      {_list(orange, lang, 'mofa')}
      <p><a href="{BOCA_URL}" rel="noopener">{t('外交部領事事務局國外旅遊警示分級（官方）', 'MOFA BOCA travel warnings (official)')}</a> ·
         <a href="{escape(MAC_URL)}" rel="noopener">{t('陸委會（中國大陸、香港、澳門）', 'MAC (mainland China, Hong Kong, Macau)')}</a></p>
    </section>
    <section>
      <h2>{t('完整網站', 'Full site')}</h2>
      <p>{t('啟用 JavaScript 後可使用：', 'With JavaScript on:')} <a href="../">{t('情報板（地圖）', 'Map dashboard')}</a> ·
         <a href="../trip.html">{t('出國前查詢', 'Pre-trip check')}</a> · <a href="../m.html">{t('快查', 'Quick check')}</a> ·
         <a href="../help.html">{t('使用說明', 'Help')}</a> · <a href="{SOURCES_FILE}">{t('資料來源與授權清單', 'Sources and licences')}</a> ·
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


def write(d: Path | None = None) -> None:
    """static.html first (sources.json lists it with its hash), then sources.json."""
    d = Path(d or C.web_data())
    (d / STATIC_FILE).write_text(build_static(d), encoding="utf-8")
    C.write_json(d / SOURCES_FILE, build_sources(d))
