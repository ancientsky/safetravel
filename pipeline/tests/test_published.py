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
                 'href="../trip.html"', 'href="../m.html"', 'href="sources.json"', 'href="../m.css"'):
        assert href in html
    assert not re.search(r'(href|src)="/', html)


def test_sources_json_lists_every_file_with_hash_and_licence(out):
    src = json.loads((out / "sources.json").read_text(encoding="utf-8"))
    by = {f["path"]: f for f in src["files"]}
    on_disk = {p.name + ("/" if p.is_dir() else "") for p in out.iterdir()} - {"sources.json"}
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
    assert src["licences"]["unknown"]["name_zh"] == "見來源網站" and src["licences"]["unknown"]["name_en"] == "see source"
    fc = src["sources"]["flightconnections"]["redistribution"]
    assert "待確認" in fc["zh"] and "to be confirmed" in fc["en"]
    assert src["sources"]["cdc"]["fetched_at"] == json.loads((out / "meta.json").read_text())["sources"]["alerts"]["fetched_at"]
    assert "sha256" not in by["data/arrivals.json"]


def test_rebuild_is_idempotent(out):
    before = {n: (out / n).read_bytes() for n in ("static.html", "sources.json")}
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
