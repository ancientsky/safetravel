"""#62 round 6: a CDC level row with an administrative-area CODE (ISO3166_2, e.g. CN-GD) but no place NAME (areaDetail
empty, blank, "-" or "NA") is a LOCAL notice whose area is not named. It is never the worldwide notice, never counts
toward the 150 places of a declaration, never replaces the country's national row and is never shown as the whole
country. A code that is only the country's own code (ISO3166_2 = ISO3166, e.g. NA for Namibia) adds nothing: the row
stays national.

Each simulation loads the real CSV as 2026-12-20's download and a changed copy as 2026-12-21's (test_global_version)."""
import json
from datetime import date

import pytest

from pipeline import export, mofa, validate
from pipeline.tests.test_alert_scope import COVID
from pipeline.tests.test_global_unlisted import TODAY_UNLISTED, _errors, _export
from pipeline.tests.test_global_version import L1, L2, NEW, _covid, _is_l1, _new, cdc  # noqa: F401 (fixture)

L3 = "第三級:警告(Warning)"
DENGUE = "登革熱"


def _kh_dengue(r):
    return r["alert_disease"] == DENGUE and r["ISO3166"] == "KH" and not r["areaDetail"]


def _items(a, iso, disease):
    return [x for x in (a["countries"].get(iso) or {}).get("alerts", []) if x["disease"] == disease]


# ------------------------------------------------------------------ the reviewer's sample: same day as the worldwide notice
@pytest.mark.parametrize("name", ["", " ", "\u3000", "-", "－", "NA", "N/A"])
def test_code_only_row_on_the_worldwide_day_is_a_local_notice(cdc, tmp_path, name):
    def fn(rows):
        t = next(r for r in rows if _is_l1(r))
        return rows + [_new(t, "CN", effective=t["effective"], area=name, sub="CN-GD")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "x")["alerts"]
    cn = _covid(a, "CN")
    national = [x for x in cn if not x["iso_sub"]]
    local = [x for x in cn if x["iso_sub"]]
    assert [(x["area_zh"], x.get("global")) for x in national] == [("", True)], cn  # the worldwide row stays
    assert [(x["area_zh"], x["area_en"], x["iso_sub"], x.get("global")) for x in local] == [("", "", "CN-GD", None)], cn
    g = next(x for x in a["global"] if x["status"] == "confirmed")
    assert g["countries"] == 244 and sorted(g["unlisted"]) == sorted(TODAY_UNLISTED)
    assert validate.global_scope_warnings(conn) == [] and _errors(a) == []


def test_code_only_rows_never_count_toward_the_worldwide_notice(cdc, tmp_path):
    """Every national row of the declared notice is replaced by a code-only row of the same day (150+ places): no
    national row of that version is left, so the declaration is stale and nothing is marked worldwide."""
    def fn(rows):
        out = [r for r in rows if not _is_l1(r)]
        for r in rows:
            if _is_l1(r) and r["ISO3166"]:
                out.append(_new(r, r["ISO3166"], effective=r["effective"], area="", sub=r["ISO3166"] + "-01"))
        return out
    conn = cdc(fn)
    a = _export(conn, tmp_path / "x")["alerts"]
    flagged = [(i, x) for i, c in a["countries"].items() for x in c["alerts"] if x.get("global")]
    assert flagged == []
    assert not [g for g in a["global"] if g["status"] == "confirmed"]
    jp = _covid(a, "JP")
    assert [(x["area_zh"], x["iso_sub"]) for x in jp] == [("", "JP-01")]
    (w,) = validate.global_scope_warnings(conn)
    assert "no national 新冠併發重症 level 1 row in effect carries effective 2023-11-01" in w
    assert _errors(a) == []


# ------------------------------------------------------------------ never applied to the whole country
def test_code_only_row_does_not_replace_the_national_level(cdc, tmp_path):
    def fn(rows):
        t = next(r for r in rows if _kh_dengue(r))
        return rows + [_new(t, "KH", level=L3, effective=NEW, area="", sub="KH-12")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "x")["alerts"]
    kh = _items(a, "KH", DENGUE)
    assert sorted((x["level"], x["iso_sub"]) for x in kh) == [(2, ""), (3, "KH-12")], kh
    # the national row is still CDC's level 2 row; the level 3 belongs to the unnamed area only
    assert next(x for x in kh if not x["iso_sub"])["effective"] == "2026-12-04"
    rep = [r for r in export.alerts_report(conn) if r["disease"] == DENGUE and r["iso"] == "KH"]
    assert sorted((r["area_detail"], r["area_code"], r["level"]) for r in rep) == [("", "", 2), ("", "KH-12", 3)]
    assert _errors(a) == []


def test_code_only_change_is_listed_as_a_local_change(cdc):
    def fn(rows):
        t = next(r for r in rows if _kh_dengue(r))
        return rows + [_new(t, "KH", level=L3, effective=NEW, area="", sub="KH-12")]
    conn = cdc(fn)
    ch = [c for c in mofa.cdc_changes(conn, date(2026, 12, 21)) if c["iso"] == "KH"]
    assert ch == [{"date": "2026-12-21", "iso": "KH", "disease": DENGUE, "area_zh": "", "iso_sub": "KH-12",
                   "from": None, "to": 3}]


def test_country_own_code_keeps_the_row_national(cdc, tmp_path):
    """ISO3166_2 equal to the country's own code (CDC repeats the country) is no area: the row is national."""
    def fn(rows):
        t = next(r for r in rows if _kh_dengue(r))
        return rows + [_new(t, "KH", level=L3, effective=NEW, area="", sub="KH")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "x")["alerts"]
    assert [(x["level"], x["area_zh"], x["iso_sub"]) for x in _items(a, "KH", DENGUE)] == [(3, "", "")]


def test_namibia_code_na_is_not_a_missing_value(cdc, tmp_path):
    """Namibia's ISO code is NA: ISO3166_2 'NA' on a Namibian row is its own code (national); NA-KH is a region."""
    def fn(rows):
        t = next(r for r in rows if r["ISO3166"] == "NA")
        return rows + [_new(t, "NA", level=L2, effective=NEW, area="", sub="NA"),
                       dict(_new(t, "NA", level=L3, effective=NEW, area="", sub="NA-KH"), alert_disease="測試病")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "x")["alerts"]
    na = a["countries"]["NA"]["alerts"]
    assert [(x["level"], x["iso_sub"]) for x in na if x["disease"] == "測試病"] == [(3, "NA-KH")]
    t = next(x for x in na if x["disease"] != "測試病" and x["effective"] == "2026-12-21")
    assert (t["level"], t["area_zh"], t["iso_sub"]) == (2, "", "")


def test_named_area_with_the_country_code_stays_a_named_area(cdc, tmp_path):
    """CDC sometimes prints the country code in ISO3166_2 next to a real area name (武漢市 / CN): a named local row."""
    def fn(rows):
        t = next(r for r in rows if _kh_dengue(r))
        return rows + [_new(t, "KH", level=L3, effective=NEW, area="金邊", sub="KH")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "x")["alerts"]
    kh = _items(a, "KH", DENGUE)
    assert sorted((x["level"], x["area_zh"], x["iso_sub"]) for x in kh) == [(2, "", ""), (3, "金邊", "")]


def test_name_present_code_empty_is_local(cdc, tmp_path):
    def fn(rows):
        t = next(r for r in rows if _is_l1(r))
        return rows + [_new(t, "CN", effective=t["effective"], area="廣東省", sub="")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "x")["alerts"]
    local = [x for x in _covid(a, "CN") if x["area_zh"]]
    assert [(x["area_zh"], x.get("global")) for x in local] == [("廣東省", None)]


def test_older_database_with_null_area_columns(cdc, tmp_path):
    """Rows stored before the columns were filled (NULL areaDetail / ISO3166_2) read as national, as before."""
    conn = cdc(lambda rows: rows)
    conn.execute("UPDATE alerts_raw SET areaDetail=NULL, ISO3166_2=NULL WHERE areaDetail=''")
    conn.commit()
    a = _export(conn, tmp_path / "x")["alerts"]
    assert a["country_count"] == 249 and _errors(a) == []
    assert [x.get("global") for x in _covid(a, "JP")] == [True]


def test_validate_rejects_global_on_a_code_only_row(cdc, tmp_path):
    def fn(rows):
        t = next(r for r in rows if _is_l1(r))
        return rows + [_new(t, "CN", effective=t["effective"], area="", sub="CN-GD")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "x")["alerts"]
    bad = json.loads(json.dumps(a))
    next(x for x in bad["countries"]["CN"]["alerts"] if x["disease"] == COVID and x["iso_sub"] == "CN-GD")["global"] = True
    errs = _errors(bad)
    assert any("sub-national row is never the worldwide notice" in e for e in errs), errs[:5]


def test_static_page_names_the_unnamed_area(cdc, tmp_path):
    from pipeline import published
    def fn(rows):
        t = next(r for r in rows if _kh_dengue(r))
        return rows + [_new(t, "KH", level=L3, effective=NEW, area="", sub="KH-12")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "x")["alerts"]
    (kh,) = [r for r in published._cdc_rows(a, 3) if r["iso"] == "KH"]
    assert kh["dz"] == ["登革熱（未具名地區 KH-12）"] and kh["de"][0].endswith("(Unnamed area KH-12)")
