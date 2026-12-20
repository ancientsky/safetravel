"""web/data/static.html (#60, page without JavaScript) and web/data/sources.json (#57, per-file provenance)."""
import hashlib
import json
import re

import pytest

from pipeline import common as C
from pipeline import export, published, validate
from pipeline.__main__ import apply_static_fallback


@pytest.fixture
def out(loaded):
    apply_static_fallback(loaded)
    export.export_all(loaded)
    return C.web_data()


@pytest.fixture
def out_mofa(out):
    d = out
    # MOFA raw files are not among the test fixtures: a small warnings.json as mofa.export writes it
    (d / "warnings.json").write_text(json.dumps({
        "generated_at": "2026-10-08T12:00:00+08:00", "sources": {"mofa": {"fetched_at": "2026-10-08T11:17:00+08:00"}},
        "levels": {"3": {"zh": "第三級：橙色避免前往", "en": "Level 3: Orange – avoid non-essential travel"},
                   "4": {"zh": "第四級：紅色儘速離境", "en": "Level 4: Red – leave as soon as possible"}},
        "countries": {
            "AF": {"source": "mofa", "name_zh": "阿富汗", "name_en": "Afghanistan", "level": 4, "max_level": 4,
                   "url": "https://www.boca.gov.tw/sp-trwa-content-2684-c486e-1.html"},
            "TH": {"source": "mofa", "name_zh": "泰國", "name_en": "Thailand", "level": 2, "max_level": 3, "url": ""},
            "JP": {"source": "mofa", "name_zh": "日本", "name_en": "Japan", "level": 1, "max_level": 1, "url": ""}}},
        ensure_ascii=False), encoding="utf-8")
    published.write(d)
    return d


def test_export_writes_both_and_they_validate(out):
    assert (out / "static.html").is_file() and (out / "sources.json").is_file()
    assert validate.validate_dir(out) == []


def test_static_page_lists_levels_and_works_without_script(out_mofa):
    out = out_mofa
    html = (out / "static.html").read_text(encoding="utf-8")
    meta = json.loads((out / "meta.json").read_text(encoding="utf-8"))
    assert f'<meta name="safetravel-data-time" content="{meta["generated_at"]}">' in html
    assert not re.search(r"<script|\sstyle=|\son[a-z]+=", html, re.I)
    assert "Content-Security-Policy" in html and "script-src" not in html
    # both languages; Taiwan CDC level 3 (DR Congo, Ebola in the fixture) with its disease, level 2 countries
    assert 'lang="zh-Hant" data-testid="static-zh"' in html and 'lang="en" data-testid="static-en"' in html
    zh = html.split('data-testid="static-en"')[0]
    en = html.split('data-testid="static-en"')[1]
    assert re.search(r"<b>剛果民主共和國</b> <code>CD</code>：[^<]*伊波拉病毒感染", zh)
    assert re.search(r"<b>Democratic Republic of the Congo</b> <code>CD</code>: [^<]*Ebola", en)
    n2 = sum(1 for c in json.loads((out / "alerts.json").read_text(encoding="utf-8"))["countries"].values() if c["max_level"] == 2)
    assert f"疾管署旅遊疫情建議（{n2}）" in zh and f"Taiwan CDC travel health notice ({n2})" in en
    # MOFA red / orange; a country orange only in some areas says so; level 1 is not listed
    assert "<b>阿富汗</b> <code>AF</code>" in zh and "第四級：紅色儘速離境" in zh
    assert "<b>Thailand</b> <code>TH</code> <span>(some areas)</span>" in en
    assert "JP</code>" not in html
    # official sources and the full site, relative links only (served from /safetravel/data/)
    for href in ("https://www.cdc.gov.tw/InternationalEpidemicLevel/", "https://www.boca.gov.tw/sp-trwa-list-1.html",
                 'href="../trip.html"', 'href="../m.html"', 'href="sources.html"', 'href="../m.css"'):
        assert href in html
    assert not re.search(r'(href|src)="/', html)


def test_sources_json_lists_every_file_with_hash_and_licence(out):
    src = json.loads((out / "sources.json").read_text(encoding="utf-8"))
    by = {f["path"]: f for f in src["files"]}
    on_disk = {p.name + ("/" if p.is_dir() else "") for p in out.iterdir()} - {"sources.json", "sources.html"}
    assert {p[len("data/"):] for p in by} >= on_disk
    a = by["data/alerts.json"]
    assert a["sha256"] == hashlib.sha256((out / "alerts.json").read_bytes()).hexdigest()
    assert a["bytes"] == (out / "alerts.json").stat().st_size and a["data_time"] == src["generated_at"]
    assert by["data/epidemics/"]["files"] and all(len(x["sha256"]) == 64 for x in by["data/epidemics/"]["files"].values())
    # licences as README / NOTICE state them; the code's Apache licence is never put on third-party data
    assert by["data/airports.json"]["licences"] == ["odbl-1.0"] and by["data/countries.json"]["licences"] == ["odbl-1.0"]
    assert published.build_sources(out)["files"] and published._licences(published.FILES["world.json"]) == ["public-domain"]
    assert by["data/alerts.json"]["licences"] == ["ogdl"]
    assert all("apache-2.0" not in f["licences"] for f in src["files"])
    assert by["data/watch.json"]["licences"] == ["unknown"]
    assert src["licences"]["unknown"]["name_zh"] == "待查核（見來源網站）" and src["licences"]["unknown"]["name_en"] == "To be confirmed (see source)"
    fc = src["sources"]["flightconnections"]["redistribution"]
    assert "待確認" in fc["zh"] and "to be confirmed" in fc["en"]
    assert src["sources"]["cdc"]["fetched_at"] == json.loads((out / "meta.json").read_text())["sources"]["alerts"]["fetched_at"]
    assert "sha256" not in by["data/arrivals.json"]


def test_rebuild_is_idempotent(out):
    before = {n: (out / n).read_bytes() for n in ("static.html", "sources.json", "sources.html")}
    published.write(out)
    assert {n: (out / n).read_bytes() for n in before} == before


def test_validate_catches_stale_or_broken_files(out):
    p = out / "weather.json" if (out / "weather.json").exists() else out / "places.json"
    p.write_text(p.read_text(encoding="utf-8") + " ", encoding="utf-8")
    assert any(f"data/{p.name}: size or sha256 differs" in e for e in validate.validate_dir(out))
    (out / "extra.json").write_text("{}", encoding="utf-8")
    assert any("data/extra.json is published but not listed" in e for e in validate.validate_dir(out))
    published.write(out)
    # a new kind of data file needs its provenance declared, a rebuild alone is not enough
    assert any("extra.json" in e and "published.py FILES" in e for e in validate.validate_dir(out))
    (out / "extra.json").unlink()
    published.write(out)
    assert validate.validate_dir(out) == []          # python -m pipeline static fixes a stale list
    # static.html made from older data than meta.json
    m = json.loads((out / "meta.json").read_text(encoding="utf-8"))
    m["generated_at"] = "2026-10-09T12:00:00+08:00"
    (out / "meta.json").write_text(json.dumps(m, ensure_ascii=False), encoding="utf-8")
    errs = validate.validate_dir(out)
    assert any(e.startswith("static.html: data time") for e in errs)
    assert any("sources.json: generated_at" in e for e in errs)
    published.write(out)
    html = (out / "static.html").read_text(encoding="utf-8").replace("</body>", "<script>x()</script></body>")
    (out / "static.html").write_text(html, encoding="utf-8")
    assert any("must work without JavaScript" in e for e in validate.validate_dir(out))
    (out / "static.html").unlink()
    assert any(e.startswith("static.html: missing") for e in validate.validate_dir(out))


# ------------------------------------------------------------------ #57 entries, versions, attribution, licences
def test_sources_json_says_per_entry_origin_version_and_attribution(out_mofa):
    from .conftest import REPO
    src = json.loads((out_mofa / "sources.json").read_text(encoding="utf-8"))
    files = {f["path"]: f for f in src["files"]}
    # every file that mixes sources says how to tell each entry's origin
    for path, f in files.items():
        if len(f["sources"]) > 1:
            assert f["entries"]["rule_zh"] and f["entries"]["rule_en"], path
    assert files["data/airports.json"]["entries"]["by_source"]["safetravel"] == ["TFU"]   # data/manual/airports_extra.json
    assert "CD" in files["data/countries.json"]["entries"]["by_source"]["safetravel"]
    assert "source" in files["data/warnings.json"]["entries"]["rule_en"]
    assert "source_url" in files["data/watch.json"]["entries"]["rule_en"] and "outbreak_url" in files["data/watch.json"]["entries"]["rule_en"]
    for k, s in src["sources"].items():
        for fld in ("version", "attribution", "redistribution"):
            assert s[fld]["zh"] and s[fld]["en"], (k, fld)
    # upstream versions are the vendored ones (update published.py when these files change)
    lock = json.loads((REPO / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    for pkg, ver in published.NPM_VERSIONS.items():
        assert lock[f"node_modules/{pkg}"]["version"] == ver, pkg
        assert ver in src["sources"][pkg]["version"]["en"]
    for f, h in published.OPENFLIGHTS_SHA.items():
        assert hashlib.sha256((REPO / "data" / "raw" / f).read_bytes()).hexdigest() == h, f
    assert published.OPENFLIGHTS_SHA["airports.dat"][:12] in src["sources"]["openflights"]["version"]["en"]
    assert "Natural Earth" in src["sources"]["world-atlas"]["attribution"]["en"]
    assert "ODbL" in src["sources"]["openflights"]["attribution"]["en"]


def test_licences_unknown_is_explicitly_to_be_confirmed_and_apache_never_on_data(out_mofa):
    src = json.loads((out_mofa / "sources.json").read_text(encoding="utf-8"))
    assert src["licences"]["unknown"]["name_zh"].startswith("待查核")
    for k, s in src["sources"].items():
        assert (s["licence"] == "apache-2.0") == (k == "safetravel"), k
    for f in src["files"]:
        assert "apache-2.0" not in f["licences"], f["path"]
    for name in ("static.html", "static-brief.html"):
        assert "Apache" not in (out_mofa / name).read_text(encoding="utf-8")
    # validate refuses a list that puts the site's licence on data or a mixed file without an entry rule
    bad = json.loads(json.dumps(src))
    bad["files"][0]["licences"].append("apache-2.0")
    next(f for f in bad["files"] if f["path"] == "data/watch.json").pop("entries")
    bad["sources"]["openflights"]["licence"] = "apache-2.0"
    (out_mofa / "sources.json").write_text(json.dumps(bad), encoding="utf-8")
    (out_mofa / "warnings.json").unlink()  # the small stand-in above is not a full warnings.json
    errs = validate.validate_dir(out_mofa)
    assert any("must not be listed as a data licence" in e for e in errs)
    assert any("data/watch.json: mixes sources" in e for e in errs)
    assert any("must not be put on third-party data" in e for e in errs)


def test_noscript_brief_page(out_mofa):
    html = (out_mofa / "static-brief.html").read_text(encoding="utf-8")
    assert not re.search(r"<script\b|\sstyle\s*=|\son[a-z]+\s*=", html, re.I)
    assert '<base target="_top">' in html and 'data-testid="brief-date"' in html and 'lang="en"' in html
    assert "阿富汗" in html and "Afghanistan" in html          # MOFA red
    assert "https://www.cdc.gov.tw/" in html and "https://www.boca.gov.tw/" in html
    assert re.search(r"<h1>.*</h1>.*<h2>", html, re.S)


# ------------------------------------------------------------------ #60 r4 / #41 r4: missing or reused data is never "none"
NONE_PLAIN = ("目前沒有", "None at present")


def _set(d, name, doc):
    (d / name).write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")


def _meta_alerts(d, **rec):
    m = json.loads((d / "meta.json").read_text(encoding="utf-8"))
    m["sources"]["alerts"] = {"url": "x", "rows": 0, **rec}
    _set(d, "meta.json", m)


def _pages(d):
    published.write(d)
    return (d / "static.html").read_text(encoding="utf-8"), (d / "static-brief.html").read_text(encoding="utf-8")


REUSED = {"fetched_at": "2026-10-08T09:00:00+08:00", "attempted_at": "2026-10-08T11:50:00+08:00", "ok": False,
          "error": "download_failed", "reason": "HTTP 503", "degraded": True}
NEVER = {"fetched_at": None, "attempted_at": "2026-10-08T11:50:00+08:00", "ok": False, "error": "download_failed",
         "reason": "HTTP 503", "degraded": True}
FRESH = {"fetched_at": "2026-10-08T11:17:00+08:00", "attempted_at": "2026-10-08T11:17:00+08:00", "ok": True, "degraded": False}


def _empty_alerts(d):
    a = json.loads((d / "alerts.json").read_text(encoding="utf-8"))
    a["countries"], a["country_count"] = {}, 0
    _set(d, "alerts.json", a)


@pytest.mark.parametrize("case", ["alerts missing", "alerts not an object", "reused empty", "never downloaded empty",
                                  "no download record, empty"])
def test_static_pages_say_unknown_not_none_without_cdc_data(out_mofa, case):
    d = out_mofa
    if case == "alerts missing":
        (d / "alerts.json").unlink()
    elif case == "alerts not an object":
        (d / "alerts.json").write_text("[]", encoding="utf-8")
    else:
        _empty_alerts(d)
        if case == "reused empty":
            _meta_alerts(d, **REUSED)
        elif case == "never downloaded empty":
            _meta_alerts(d, **NEVER)
        else:
            m = json.loads((d / "meta.json").read_text(encoding="utf-8"))
            del m["sources"]["alerts"]
            _set(d, "meta.json", m)
    for html in _pages(d):
        assert not any(x in html for x in NONE_PLAIN), case          # MOFA lists are full in this fixture
        assert 'data-unknown="cdc"' in html and "無法判定" in html and "cannot be determined" in html.lower()
        assert published.CDC_LEVELS_URL in html
        assert "（0）" not in html.split("外交部")[0]                  # no CDC count of 0 either


def test_static_pages_date_a_missing_level_in_reused_cdc_data(out_mofa):
    d = out_mofa
    a = json.loads((d / "alerts.json").read_text(encoding="utf-8"))
    a["countries"] = {k: v for k, v in a["countries"].items() if v["max_level"] != 3}   # no level 3 in the kept data
    a["country_count"] = len(a["countries"])
    _set(d, "alerts.json", a)
    _meta_alerts(d, **REUSED)
    static, brief = _pages(d)
    for html in (static, brief):
        assert not any(x in html for x in NONE_PLAIN)
        assert "10/8 09:00 的資料中沒有" in html and "None in the data of 10/8 09:00" in html
        assert 'data-none="cdc"' not in html
    assert "<b>Thailand</b>" in static                                   # the rest is still listed


def test_static_pages_never_downloaded_but_populated_list_rows_and_no_dated_none(out_mofa):
    d = out_mofa
    a = json.loads((d / "alerts.json").read_text(encoding="utf-8"))
    a["countries"] = {k: v for k, v in a["countries"].items() if v["max_level"] != 3}
    a["country_count"] = len(a["countries"])
    _set(d, "alerts.json", a)
    _meta_alerts(d, **NEVER)
    static, _ = _pages(d)
    assert not any(x in static for x in NONE_PLAIN) and 'data-unknown="cdc"' in static
    n2 = sum(1 for c in a["countries"].values() if c["max_level"] == 2)
    assert n2 and f"疾管署旅遊疫情建議（{n2}）" in static


def test_static_pages_say_unknown_not_none_without_mofa_data(out_mofa):
    d = out_mofa
    (d / "warnings.json").unlink()
    for html in _pages(d):
        assert 'data-unknown="mofa"' in html and 'data-none="mofa"' not in html
        assert published.BOCA_URL in html
    w = {"generated_at": "2026-10-08T12:00:00+08:00", "sources": {"mofa": {"fetched_at": "", "ok": False}},
         "levels": {}, "countries": {}}
    _set(d, "warnings.json", w)
    for html in _pages(d):
        assert 'data-unknown="mofa"' in html and 'data-none="mofa"' not in html


def test_static_pages_trusted_empty_is_a_real_none(out_mofa):
    d = out_mofa
    _empty_alerts(d)
    _meta_alerts(d, **FRESH)
    static, brief = _pages(d)
    assert 'data-none="cdc"' in static and "目前沒有" in static and "None at present" in static
    assert 'data-unknown="cdc"' not in static and 'data-unknown="cdc"' not in brief


def test_validate_rejects_a_plain_none_from_untrusted_data(out):
    d = out
    _empty_alerts(d)
    _meta_alerts(d, **REUSED)
    published.write(d)
    assert not [e for e in validate.validate_dir(d) if "cannot support" in e]
    for name in (published.STATIC_FILE, published.BRIEF_FILE):    # a page built by older code
        p = d / name
        p.write_text(p.read_text(encoding="utf-8").replace('data-unknown="cdc"', 'data-none="cdc"'), encoding="utf-8")
    errs = validate.validate_dir(d)
    assert any(e.startswith("static.html:") and "cannot support" in e for e in errs), errs
    assert any(e.startswith("static-brief.html:") and "cannot support" in e for e in errs), errs


def test_export_marks_alerts_json_with_its_download_record(out):
    a = json.loads((out / "alerts.json").read_text(encoding="utf-8"))
    m = json.loads((out / "meta.json").read_text(encoding="utf-8"))
    assert a["source"] == {k: m["sources"]["alerts"][k] for k in ("fetched_at", "attempted_at", "ok", "degraded")}
    a["source"]["ok"] = not a["source"]["ok"]
    _set(out, "alerts.json", a)
    assert any("alerts.json: source" in e for e in validate.validate_dir(out))


def test_static_pages_survive_a_data_file_that_is_a_list(out_mofa):
    (out_mofa / "alerts.json").write_text('[{"x": 1}]', encoding="utf-8")
    static, brief = _pages(out_mofa)
    assert 'data-unknown="cdc"' in static and 'data-unknown="cdc"' in brief
# ------------------------------------------------------------------ #57 r4: one readable list, linked at every download
def test_sources_page_is_the_readable_list_of_sources_json(out):
    """#57 r4: data/sources.html is built from sources.json (same sources, licences, files and downloads), works without
    JavaScript, links the machine-readable list, and validate refuses a page that drifted from the JSON."""
    src = json.loads((out / "sources.json").read_text(encoding="utf-8"))
    html = (out / "sources.html").read_text(encoding="utf-8")
    assert html == published.build_sources_page(src)
    assert "<script" not in html and "Content-Security-Policy" in html and 'href="sources.json"' in html
    assert "資料來源與授權清單" in html and "Sources and licences" in html
    for k in src["sources"]:
        assert f'data-source="{k}"' in html
    assert {d["id"] for d in src["downloads"]} == {"trip-csv", "poster-png", "malaria-ics"}
    for d in src["downloads"]:
        assert f'data-download="{d["id"]}"' in html and "apache-2.0" not in d["licences"]
    assert all(f["path"] in html for f in src["files"])
    assert "待查核（見來源網站）" in html and "To be confirmed (see source)" in html
    assert not re.search(r'(href|src)="/', html)
    assert validate.validate_dir(out) == []
    (out / "sources.html").write_text(html.replace("ODbL", "CC0"), encoding="utf-8")
    assert any(e.startswith("sources.html: does not match sources.json") for e in validate.validate_dir(out))
    (out / "sources.html").unlink()
    assert any(e.startswith("sources.html: missing") for e in validate.validate_dir(out))


# every control on the site that downloads a file, and the page it is on (#57 r4). A new one must be added here, and
# its page must link the sources list next to it (data-sources-link -> data/sources.html).
DOWNLOAD_CONTROLS = {
    "web/trip.html": ['data-testid="export-csv"'],          # research CSV (js/trip-table.js exportCsv)
    "web/slide.html": ['data-testid="downloads"'],          # poster PNGs, filled by js/slide.js renderDownloads
    "web/malaria.html": [],                                 # calendar file, built by js/malaria.js (ics button)
}
DOWNLOAD_JS = {"web/js/trip-table.js": "web/trip.html", "web/js/slide.js": "web/slide.html", "web/js/malaria.js": "web/malaria.html"}


def test_every_download_control_links_the_sources_list():
    """#57 r4 (reviewer: the download points do not link the sources list): every page with a download control has a
    "資料來源與授權清單 / Sources and licences" link to data/sources.html next to it (the JS-built panels add theirs at
    run time: tests/slide-smoke.mjs, tests/trip-smoke.mjs and tests/malaria-smoke.mjs check those), and no script on
    the site makes a download that is not listed here."""
    root = C.ROOT
    for js in sorted((root / "web" / "js").glob("*.js")):
        text = js.read_text(encoding="utf-8")
        if re.search(r"[{,]\s*['\x22]?download['\x22]?\s*:|setAttribute\(\s*['\x22]download['\x22]|\.download\s*=", text):
            rel = js.relative_to(root).as_posix()
            assert rel in DOWNLOAD_JS, f"{rel} makes a download: list it in DOWNLOAD_JS with its page and link the sources list"
    for page, markers in DOWNLOAD_CONTROLS.items():
        html = (root / page).read_text(encoding="utf-8")
        for m in markers:
            assert m in html, f"{page}: {m} not found"
        if page == "web/trip.html":
            tools = html[html.index('class="t-tools"'):]
            tools = tools[:tools.index("</div>")]
            assert 'data-sources-link' in tools and 'href="data/sources.html"' in tools, "trip.html: no sources link next to Export CSV"
    for js, page in DOWNLOAD_JS.items():  # the link is built next to the download (JS) or sits beside its button (page)
        both = (root / js).read_text(encoding="utf-8") + (root / page).read_text(encoding="utf-8")
        assert "data/sources.html" in both and re.search(r"data-sources-link|sourcesLink", both), f"{js}: no sources link next to its download"
    for doc in ("web/help.html", "README.md"):
        assert "data/sources.html" in (root / doc).read_text(encoding="utf-8"), f"{doc} does not point to data/sources.html"


# ------------------------------------------------------------------ #41 r5: only a confirmed, non-future record vouches
def _at(gen: str, **delta) -> str:
    from datetime import datetime, timedelta
    return (datetime.fromisoformat(gen) + timedelta(**delta)).isoformat(timespec="seconds")


GEN = "2026-10-08T12:00:00+08:00"
GOOD = {"fetched_at": _at(GEN, hours=-1), "attempted_at": _at(GEN, hours=-1, seconds=-4), "ok": True, "degraded": False}
UNCONFIRMED = {
    "ok missing": {k: v for k, v in GOOD.items() if k != "ok"},
    "ok null": {**GOOD, "ok": None},
    "ok 'true'": {**GOOD, "ok": "true"},
    "ok 1": {**GOOD, "ok": 1},
    "fetched_at missing": {k: v for k, v in GOOD.items() if k != "fetched_at"},
    "fetched_at +10 min": {**GOOD, "fetched_at": _at(GEN, minutes=10), "attempted_at": _at(GEN, minutes=10)},
    "fetched_at +2 h": {**GOOD, "fetched_at": _at(GEN, hours=2), "attempted_at": _at(GEN, hours=2)},
    "fetched_at +3 days": {**GOOD, "fetched_at": _at(GEN, days=3), "attempted_at": _at(GEN, days=3)},
    "attempted_at +2 h": {**GOOD, "attempted_at": _at(GEN, hours=2)},
    "fetched_at 2 h after attempted_at": {**GOOD, "attempted_at": _at(GEN, hours=-3)},
    "fetched_at unparsable": {**GOOD, "fetched_at": "yesterday"},
    "fetched_at a number": {**GOOD, "fetched_at": 1791000000},
    "fetched_at a date only": {**GOOD, "fetched_at": "2026-10-08"},
    "fetched_at epoch 0": {**GOOD, "fetched_at": "1970-01-01T00:00:00Z"},
    "attempted_at unparsable": {**GOOD, "attempted_at": "soon"},
    "degraded 'false'": {**GOOD, "degraded": "false"},
    "degraded true, ok true": {**GOOD, "degraded": True},
    "30 h old": {**GOOD, "fetched_at": _at(GEN, hours=-30), "attempted_at": _at(GEN, hours=-30)},
}


@pytest.mark.parametrize("case", sorted(UNCONFIRMED))
def test_zero_state_needs_a_confirmed_non_future_record(case):
    rec = UNCONFIRMED[case]
    assert published.zero_state(True, rec, True, GEN) == ("unknown", "")      # empty list: "cannot be determined"
    state, at = published.zero_state(True, rec, False, GEN)                    # populated: never a plain "none"
    assert state != "ok", case
    if state == "dated":                                                      # dated only with a time not after the build
        assert at and published._record_time(rec["fetched_at"]) <= published._record_time(_at(GEN, minutes=5)), (case, at)


# #41 r6: a POPULATED list missing a level (e.g. no level 3 place) is "none in the data of <time>" only when the record
# at least shows a successful download (ok a boolean, readable consistent times); otherwise "cannot be determined".
# The old code dated the "none" for every unconfirmed record with a readable fetched_at.
@pytest.mark.parametrize("case", ["ok missing", "ok null", "ok 'true'", "ok 1", "degraded 'false'", "attempted_at unparsable",
                                  "fetched_at 2 h after attempted_at", "attempted_at +2 h"])
def test_zero_state_populated_list_unknown_without_a_recorded_download(case):
    assert published.zero_state(True, UNCONFIRMED[case], False, GEN) == ("unknown", ""), case


@pytest.mark.parametrize("rec", [
    {**GOOD, "ok": False, "degraded": True},                                                      # reused after a failure
    {**GOOD, "degraded": True},                                                                   # listed as reused
    {**GOOD, "fetched_at": _at(GEN, hours=-30), "attempted_at": _at(GEN, hours=-30)},             # old
], ids=["reused", "degraded", "old"])
def test_zero_state_populated_list_dated_with_a_recorded_download(rec):
    state, at = published.zero_state(True, rec, False, GEN)
    assert state == "dated" and at


def test_zero_state_confirmed_record_and_clock_tolerance():
    assert published.zero_state(True, GOOD, True, GEN) == ("ok", "")
    assert published.zero_state(True, {k: v for k, v in GOOD.items() if k != "attempted_at"}, True, GEN) == ("ok", "")
    near = {**GOOD, "fetched_at": _at(GEN, minutes=3), "attempted_at": _at(GEN, minutes=3)}  # within CLOCK_SKEW_MIN
    assert published.CLOCK_SKEW_MIN == 5 and published.zero_state(True, near, True, GEN) == ("ok", "")
    assert published.zero_state(True, GOOD, True, None) == ("unknown", "")    # no build time: nothing is vouched for


@pytest.mark.parametrize("case", ["ok missing", "ok 'true'", "fetched_at +2 h", "degraded 'false'"])
def test_static_pages_unknown_for_an_unconfirmed_or_future_record(out_mofa, case):
    d = out_mofa
    _empty_alerts(d)
    gen = json.loads((d / "meta.json").read_text(encoding="utf-8"))["generated_at"]
    rec = {**UNCONFIRMED[case]}
    for k in ("fetched_at", "attempted_at"):  # the same offsets, from this export's own publish time
        if isinstance(rec.get(k), str) and rec[k].startswith("2026-10-08T"):
            from datetime import datetime
            rec[k] = (datetime.fromisoformat(gen) + (datetime.fromisoformat(rec[k]) - datetime.fromisoformat(GEN))).isoformat(timespec="seconds")
    _meta_alerts(d, **rec)
    for html in _pages(d):
        assert not any(x in html for x in NONE_PLAIN), case
        assert 'data-none="cdc"' not in html and 'data-unknown="cdc"' in html, case


def test_static_pages_future_record_with_rows_lists_them_and_never_dates_a_none(out_mofa):
    d = out_mofa
    a = json.loads((d / "alerts.json").read_text(encoding="utf-8"))
    a["countries"] = {k: v for k, v in a["countries"].items() if v["max_level"] != 3}
    a["country_count"] = len(a["countries"])
    _set(d, "alerts.json", a)
    gen = json.loads((d / "meta.json").read_text(encoding="utf-8"))["generated_at"]
    _meta_alerts(d, fetched_at=_at(gen, hours=2), attempted_at=_at(gen, hours=2), ok=True, degraded=False)
    static, brief = _pages(d)
    for html in (static, brief):
        assert not any(x in html for x in NONE_PLAIN) and 'data-none="cdc"' not in html
        assert 'data-dated="cdc"' not in html and 'data-unknown="cdc"' in html   # a time after the build dates nothing
    n2 = sum(1 for c in a["countries"].values() if c["max_level"] == 2)
    assert n2 and f"疾管署旅遊疫情建議（{n2}）" in static                     # the rows are still listed


def test_validate_rejects_unconfirmed_or_future_records(out):
    d = out
    raw_m, raw_a = (d / "meta.json").read_bytes(), (d / "alerts.json").read_bytes()
    m, a = json.loads(raw_m), json.loads(raw_a)
    assert not validate.validate_dir(d)
    gen = a["generated_at"]
    # alerts.json source: a time after its own publish time, and a download that ends long after its attempt
    a2 = {**a, "source": {**a["source"], "fetched_at": _at(gen, hours=2), "attempted_at": _at(gen, hours=2)}}
    _set(d, "alerts.json", a2)
    errs = validate.validate_dir(d)
    assert any("alerts.json.source" in e and "later than generated_at" in e for e in errs), errs
    a3 = {**a, "source": {**a["source"], "fetched_at": _at(gen, minutes=-1), "attempted_at": _at(gen, hours=-3)}}
    _set(d, "alerts.json", a3)
    assert any("alerts.json.source" in e and "after its attempted_at" in e for e in validate.validate_dir(d))
    _set(d, "alerts.json", a)
    # meta.json sources.alerts: ok not a boolean, a time after generated_at, fetched_at long after attempted_at
    for patch, want in (({"ok": "true"}, "alerts.ok"), ({"ok": 1}, "alerts.ok"),
                        ({"fetched_at": _at(m["generated_at"], hours=2)}, "later than generated_at"),
                        ({"attempted_at": _at(m["generated_at"], minutes=10)}, "later than generated_at"),
                        ({"fetched_at": _at(m["generated_at"], minutes=-1), "attempted_at": _at(m["generated_at"], hours=-3)},
                         "after its attempted_at")):
        m2 = json.loads(json.dumps(m))
        m2["sources"]["alerts"].update(patch)
        if "fetched_at" in patch and "attempted_at" in patch:  # a successful download (the fixture never fetched)
            m2["sources"]["alerts"].update(ok=True, degraded=False)
            for k in ("error", "reason"):
                m2["sources"]["alerts"].pop(k, None)
        _set(d, "meta.json", m2)
        errs = validate.validate_dir(d)
        assert any(want in e for e in errs), (patch, errs)
    (d / "meta.json").write_bytes(raw_m)
    (d / "alerts.json").write_bytes(raw_a)
    assert not validate.validate_dir(d)
