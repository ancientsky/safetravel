"""#62 follow-up: a confirmed worldwide declaration with apply_to_unlisted (the maintainer read 國家/區域 「全球」 on the
Taiwan CDC level page) gives every place CDC's country-by-country list never names for that disease one national item,
"global": true, "unlisted": true. Without the flag (or without the declaration) the export is exactly as before."""
import csv
import json

import pytest

from pipeline import common as C
from pipeline import export, validate
from pipeline.tests.test_alert_scope import COVID, DECL, _alert, _declare, _isos

REAL = {"disease": COVID, "level": 1, "scope": "global",
        "source_url": "https://www.cdc.gov.tw/InternationalEpidemicLevel/Index/NlUwZUNvckRWQ09CbDJkRVFjaExjUT09",
        "source_text": "第一級:注意(Watch)｜新冠併發重症｜全球", "verified_by": "OASIS", "verified_at": "2026-12-20",
        "apply_to_unlisted": True, "exclude": [], "effective": "2023-11-01"}
# the places of web/data/countries.json that Taiwan CDC's CSV leaves out for 新冠併發重症 (data of 2026-12-20)
TODAY_UNLISTED = ["AQ", "AX", "BV", "GG", "HM", "IM", "JE", "PS", "SH", "SJ", "TF"]


def _geo():
    return json.loads((C.web_data() / "countries.json").read_text(encoding="utf-8"))


def _export(conn, out):
    out.mkdir(parents=True, exist_ok=True)
    export.export_all(conn, out)
    return {n: json.loads((out / f"{n}.json").read_text(encoding="utf-8")) for n in ("alerts", "meta")}


def _strip(a):
    """alerts.json without its clocks (generated_at, the download record)."""
    a = json.loads(json.dumps(a))
    a.pop("generated_at", None)
    a.pop("source", None)
    return a


def _errors(alerts):
    v = validate.V()
    validate.check_alerts(v, alerts)
    return v.errors


def _setup(conn):
    """160 places listed at L1 (three of them on a later day), plus the edge cases:
    LIFTED (L1 then 解除), OTHER (only L2 of the disease), AREA (one sub-national L1 row only)."""
    isos = [k for k in _isos(400) if k not in ("PS", "JE")][:160]  # PS / JE stay unlisted, as in CDC's real file
    for iso in isos:
        _alert(conn, iso, COVID, 1, "2023-11-01T00:00:00+08:00")
    for iso in isos[:3]:
        _alert(conn, iso, COVID, 1, "2024-01-01T00:00:00+08:00")
    rest = [k for k in _isos(400) if k not in isos and k not in ("PS", "JE")]
    lifted, other, area, excl = rest[:4]
    _alert(conn, lifted, COVID, 1, "2023-11-01T00:00:00+08:00")
    _alert(conn, lifted, COVID, 0, "2024-06-01T00:00:00+08:00")
    _alert(conn, other, COVID, 2, "2024-02-01T00:00:00+08:00")
    _alert(conn, area, COVID, 1, "2023-11-01T00:00:00+08:00", area_detail="某省")
    return isos, lifted, other, area, excl


# ------------------------------------------------------------------ flag off = before
def test_flag_off_is_exactly_the_old_export(conn, root, tmp_path):
    _setup(conn)
    _declare(root, DECL)
    absent = _export(conn, tmp_path / "absent")
    _declare(root, dict(DECL, apply_to_unlisted=False))
    off = _export(conn, tmp_path / "off")
    assert _strip(absent["alerts"]) == _strip(off["alerts"])
    assert absent["meta"]["counts"] == off["meta"]["counts"]
    g = off["alerts"]["global"][0]
    assert g["applied_to_all"] is False and "unlisted" not in g
    assert not any(x.get("unlisted") for c in off["alerts"]["countries"].values() for x in c["alerts"])
    # a declaration without the flag never adds the advisory to a place CDC does not list
    assert "PS" not in off["alerts"]["countries"] and "JE" not in off["alerts"]["countries"]
    assert (tmp_path / "absent" / "static.html").read_text(encoding="utf-8").count("逐國清單") == 0
    assert _errors(off["alerts"]) == []


def test_removing_the_declaration_restores_the_candidate(conn, root, tmp_path):
    _setup(conn)
    _declare(root, REAL)
    _export(conn, tmp_path / "on")
    _declare(root)
    a = _export(conn, tmp_path / "none")["alerts"]
    assert a["global"][0]["status"] == "unconfirmed" and a["global"][0]["applied_to_all"] is False
    assert not any(x.get("global") or x.get("unlisted") for c in a["countries"].values() for x in c["alerts"])


# ------------------------------------------------------------------ flag on
def test_flag_on_adds_one_item_to_every_unlisted_place(conn, root, tmp_path):
    isos, lifted, other, area, excl = _setup(conn)
    _declare(root, dict(REAL, exclude=[excl]))
    out = _export(conn, tmp_path / "on")
    a, cs = out["alerts"], out["alerts"]["countries"]
    expected = sorted(k for k in _geo() if k not in set(isos) | {lifted, other, area, excl, "TW"})
    g = a["global"][0]
    assert g["status"] == "confirmed" and g["applied_to_all"] is True and g["unlisted"] == expected
    assert g["countries"] == 161  # the places CDC lists at L1 (160 + the sub-national one; lifted / L2 are not)
    assert g["excluded"] == [excl] and g["verified_by"] == "OASIS" and g["verified_at"] == "2026-12-20"
    assert "PS" in expected and "JE" in expected and "AQ" in expected
    for iso in expected:
        c = cs[iso]
        assert c["max_level"] == 1 and c["name_zh"] and c["name_en"]
        assert c["alerts"] == [{"disease": COVID, "level": 1, "effective": "2023-11-01", "area_zh": "", "area_en": "",
                                "iso_sub": "", "global": True, "unlisted": True}]
    # TW never; the excluded place, the lifted one, another level, a sub-national row: exactly what CDC lists
    assert "TW" not in cs and excl not in cs and lifted not in cs
    assert [(x["level"], x.get("global"), x.get("unlisted")) for x in cs[other]["alerts"]] == [(2, None, None)]
    # a sub-national row, even of the same day, is a local notice: never marked worldwide (#62)
    assert [(x["area_zh"], x.get("global"), x.get("unlisted")) for x in cs[area]["alerts"]] == [("某省", None, None)]
    # listed places keep their own rows (marked global), never a second item
    assert all(sum(x["disease"] == COVID for x in cs[i]["alerts"]) == 1 and cs[i]["alerts"][0].get("global")
               and not cs[i]["alerts"][0].get("unlisted") for i in isos[3:])
    # a later row of the same level is another notice (a re-issue for that place): CDC's own row, not worldwide (#62)
    assert all(cs[i]["alerts"] == [dict(cs[i]["alerts"][0], effective="2024-01-01")] and "global" not in
               cs[i]["alerts"][0] for i in isos[:3])
    assert g["effective"] == "2023-11-01"  # the notice version declared
    # counts follow the existing definitions
    assert a["country_count"] == len(cs) == 162 + len(expected)
    assert out["meta"]["counts"]["countries_with_alerts"] == len(cs)
    assert out["meta"]["counts"]["level1"] == sum(c["max_level"] == 1 for c in cs.values())
    assert _errors(a) == []
    # idempotent
    again = _export(conn, tmp_path / "again")
    assert _strip(again["alerts"]) == _strip(a) and again["meta"]["counts"] == out["meta"]["counts"]


def test_static_page_attributes_the_worldwide_notice(conn, root, tmp_path):
    _setup(conn)
    _declare(root, REAL)
    out = tmp_path / "on"
    _export(conn, out)
    html = (out / "static.html").read_text(encoding="utf-8")
    assert "適用全球" in html and "疾管署官網列為全球" in html and "listed as worldwide on Taiwan CDC’s website" in html
    assert "疾管署的逐國清單沒有列出以下地方" in html and "巴勒斯坦" in html and "Palestin" in html
    assert REAL["source_url"] in html and 'data-testid="static-global"' in html
    v = validate.V()
    validate.check_published(v, out, json.loads((out / "meta.json").read_text(encoding="utf-8")))
    assert v.errors == []
    # a count-based candidate is not "worldwide" on the static page
    _declare(root)
    _export(conn, tmp_path / "none")
    assert "適用全球" not in (tmp_path / "none" / "static.html").read_text(encoding="utf-8")


def test_alerts_report_lists_the_unlisted_places(conn, root, tmp_path):
    from pipeline import __main__ as M
    isos, *_ = _setup(conn)
    _declare(root, REAL)
    conn.commit()
    rep = tmp_path / "r.json"
    assert M.main(["alerts-report", "--iso", "XX", "--out", str(rep)]) == 0
    d = json.loads(rep.read_text(encoding="utf-8"))
    (u,) = d["global_unlisted"]
    assert u["disease"] == COVID and u["level"] == 1 and u["source_url"] == REAL["source_url"]
    assert u["verified_by"] == "OASIS" and u["places_listed_by_cdc"] == 161
    ps = next(p for p in u["places"] if p["iso"] == "PS")
    assert ps["zh"] and ps["en"] and ps["zh"] != "PS"
    assert [p["iso"] for p in u["places"]] == sorted(p["iso"] for p in u["places"])
    assert not set(isos) & {p["iso"] for p in u["places"]}


# ------------------------------------------------------------------ validation
def test_validate_checks_unlisted_both_ways(conn, root, tmp_path):
    _setup(conn)
    _declare(root, REAL)
    a = _export(conn, tmp_path / "on")["alerts"]
    assert _errors(a) == []
    ul = a["global"][0]["unlisted"]

    def bad(fn):
        b = json.loads(json.dumps(a))
        fn(b)
        return " | ".join(_errors(b))
    assert "has no unlisted item" in bad(lambda b: b["countries"].pop(ul[0]) and b.update(country_count=b["country_count"] - 1))
    assert "lists this place in unlisted" in bad(lambda b: b["global"][0]["unlisted"].remove(ul[0]))
    assert "unlisted, when present, must be true" in bad(lambda b: b["countries"][ul[0]]["alerts"][0].update(unlisted=False))
    assert "must carry global: true" in bad(lambda b: b["countries"][ul[0]]["alerts"][0].pop("global"))
    assert "must be national" in bad(lambda b: b["countries"][ul[0]]["alerts"][0].update(area_zh="某地"))
    listed = next(k for k, c in a["countries"].items() if c["alerts"][0].get("global") and not c["alerts"][0].get("unlisted"))
    assert "lists this place in unlisted" in bad(lambda b: b["countries"][listed]["alerts"][0].update(unlisted=True))
    assert "sorted" in bad(lambda b: b["global"][0]["unlisted"].reverse())
    assert "must not contain TW" in bad(lambda b: b["global"][0].update(unlisted=sorted(ul + ["TW"])))
    assert "only on a confirmed entry" in bad(lambda b: b["global"][0].update(applied_to_all=False))
    assert "applied_to_all must be true or false" in bad(lambda b: b["global"][0].update(applied_to_all="yes"))
    row = dict(a["countries"][ul[0]]["alerts"][0])
    assert "only for a place of the country list" in bad(lambda b: b["unmapped"].append(
        {"name_zh": "某地", "name_en": "Somewhere", "max_level": 1, "alerts": [row]}))


def test_malformed_flag_is_ignored_and_a_validate_violation(conn, root, tmp_path):
    _setup(conn)
    _declare(root, dict(REAL, apply_to_unlisted="yes"))
    out = tmp_path / "bad"
    a = _export(conn, out)["alerts"]
    assert a["global"][0]["status"] == "unconfirmed" and "PS" not in a["countries"]
    errs = validate.validate_dir(out)
    assert any("global_scope.json" in e and "apply_to_unlisted must be true or false" in e for e in errs)


# ------------------------------------------------------------------ the real data and the real declaration
def test_real_declaration_on_real_data(loaded, tmp_path):
    decl, problems = export.global_declarations()
    assert problems == [] and decl[(COVID, 1)]["apply_to_unlisted"] is True
    assert decl[(COVID, 1)]["verified_by"] == "OASIS" and decl[(COVID, 1)]["verified_at"] == "2026-12-20"
    out = _export(loaded, tmp_path / "real")
    a, cs = out["alerts"], out["alerts"]["countries"]
    g = a["global"][0]
    # independent check: the places of countries.json without any CSV row of the disease (except TW)
    named = set()
    with open(C.raw_dir() / "TCDCTravelAlertAll.csv", encoding="utf-8-sig", newline="") as f:
        terr = export._manual("territories.json")
        terr["_name_fix"] = export._name_fix()
        for r in csv.DictReader(f):
            if C.nfkc(r["alert_disease"]) == COVID:
                named.add(export.resolve_iso(r, terr))
    assert g["unlisted"] == sorted(k for k in _geo() if k not in named and k != "TW")
    assert g["unlisted"] == TODAY_UNLISTED
    assert g["applied_to_all"] is True and g["countries"] == 244
    assert "TW" not in cs and cs["PS"]["max_level"] == 1 and cs["PS"]["alerts"][0]["unlisted"] is True
    assert cs["JE"]["alerts"] == [dict(cs["PS"]["alerts"][0])]
    assert a["country_count"] == len(cs) == 249  # 238 + the 11 (test_real_data_without_the_flag_extends_nothing)
    assert out["meta"]["counts"]["level1"] == sum(c["max_level"] == 1 for c in cs.values())
    # DE keeps its own rows: M痘 L1 (maintainer resolution) and its CDC-listed COVID row, now marked global
    assert [(x["disease"], x.get("global"), x.get("unlisted")) for x in cs["DE"]["alerts"]] == [
        ("M痘", None, None), (COVID, True, None)]
    assert _errors(a) == []


@pytest.mark.parametrize("flag", [False, None])
def test_real_data_without_the_flag_extends_nothing(loaded, root, tmp_path, flag):
    _declare(root, {k: v for k, v in REAL.items() if k != "apply_to_unlisted"} if flag is None
             else dict(REAL, apply_to_unlisted=flag))
    a = _export(loaded, tmp_path / "off")["alerts"]
    assert a["global"][0]["applied_to_all"] is False and "unlisted" not in a["global"][0]
    assert not set(TODAY_UNLISTED) & set(a["countries"]) and a["country_count"] == 238
