"""#62 round 4: a worldwide declaration (data/manual/global_scope.json) covers only the notice version the maintainer
checked (its `effective`). When Taiwan CDC lifts, withdraws or re-issues that notice, the declaration is stale: it no
longer marks rows "global" nor adds the advisory to places CDC does not list, and `pipeline validate` warns.

Each simulation starts from the real CSV (loaded as the download of 2026-12-20) and loads a changed copy as the
next day's download, the way a scheduled run would."""
import csv
import json

import pytest

from pipeline import common as C
from pipeline import export, load, validate
from pipeline.tests.test_alert_scope import COVID
from pipeline.tests.test_global_unlisted import REAL, TODAY_UNLISTED, _declare, _errors, _export, _strip

L1, L2, LIFT = "第一級:注意(Watch)", "第二級:警示(Alert)", "解除"
OLD = "2023-11-01T00:00:00+08:00"
NEW = "2026-12-21T00:00:00+08:00"
THREE = ["JP", "TH", "US"]


def _rows():
    with open(C.raw_dir() / "TCDCTravelAlertAll.csv", encoding="utf-8-sig", newline="") as f:
        r = csv.DictReader(f)
        return r.fieldnames, list(r)


def _is_l1(r):
    return C.nfkc(r["alert_disease"]) == COVID and r["severity_level"] == L1


def _iso(r):
    terr = export._manual("territories.json")
    terr["_name_fix"] = export._name_fix()
    return export.resolve_iso(r, terr)


def _new(template, iso, level=L1, effective=NEW, area="", sub=""):
    return dict(template, severity_level=level, effective=effective, ISO3166=iso, areaDetail=area, ISO3166_2=sub)


@pytest.fixture
def cdc(conn, root, monkeypatch, tmp_path):
    """cdc(fn): load the real CSV as 2026-12-20's download, then fn(rows) -> rows as 2026-12-21's download."""
    monkeypatch.setenv("SAFETRAVEL_NOW", "2026-12-20T09:15:00+08:00")
    load.load_alerts(conn, C.raw_dir() / "TCDCTravelAlertAll.csv")

    def step(fn):
        head, rows = _rows()
        rows = fn(rows)
        p = tmp_path / "next.csv"
        with open(p, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=head, quoting=csv.QUOTE_ALL)
            w.writeheader()
            w.writerows(rows)
        monkeypatch.setenv("SAFETRAVEL_NOW", "2026-12-21T09:15:00+08:00")
        load.load_alerts(conn, p)
        conn.commit()
        return conn
    return step


def _covid(a, iso):
    return [x for x in (a["countries"].get(iso) or {}).get("alerts", []) if x["disease"] == COVID]


def _flags(a):
    return sum(bool(x.get("global")) for c in a["countries"].values() for x in c["alerts"]), \
        sum(bool(x.get("unlisted")) for c in a["countries"].values() for x in c["alerts"])


def _stale_checks(conn, a, why):
    """A stale declaration: ignored entirely, warned about, valid output."""
    assert _flags(a) == (0, 0)
    assert not [g for g in a["global"] if g["status"] == "confirmed"]
    assert not set(TODAY_UNLISTED) & set(a["countries"]) - {"AQ"}  # no item put into a place CDC does not list
    (w,) = validate.global_scope_warnings(conn)
    assert w.startswith("global_scope.json: 新冠併發重症 level 1 worldwide declaration for the notice effective 2023-11-01")
    assert "(checked by OASIS on 2026-12-20) no longer matches CDC's data" in w and why in w
    assert w.endswith("check the CDC level page and update or remove it")
    assert _errors(a) == []
    return w


# ------------------------------------------------------------------ a. lifted + a new local notice
def test_a_worldwide_lifted_and_three_new_level1_rows(cdc, tmp_path):
    def fn(rows):
        lifts = [dict(r, severity_level=LIFT, effective="2026-12-20T00:00:00+08:00") for r in rows if _is_l1(r)]
        t = next(r for r in rows if _is_l1(r))
        return lifts + rows + [_new(t, i) for i in THREE]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "a")["alerts"]
    for i in THREE:  # an ordinary Level 1 row of the new notice, not worldwide
        assert _covid(a, i) == [{"disease": COVID, "level": 1, "effective": "2026-12-21", "area_zh": "", "area_en": "",
                                 "iso_sub": ""}]
    assert "PS" not in a["countries"] and "JE" not in a["countries"]
    assert a["global"] == []  # 3 places: not even a candidate
    _stale_checks(conn, a, "no national 新冠併發重症 level 1 row in effect carries effective 2023-11-01 any more; "
                           "CDC's rows of that level by effective day: 2026-12-21 (3)")


# ------------------------------------------------------------------ b. withdrawn + a new local notice
def test_b_worldwide_rows_withdrawn_and_three_new_level1_rows(cdc, tmp_path):
    def fn(rows):
        t = next(r for r in rows if _is_l1(r))
        return [r for r in rows if not _is_l1(r)] + [_new(t, i) for i in THREE]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "b")["alerts"]
    assert all(_covid(a, i)[0]["effective"] == "2026-12-21" and "global" not in _covid(a, i)[0] for i in THREE)
    assert sum(x["level"] == 1 for i in a["countries"] for x in _covid(a, i)) == 3
    _stale_checks(conn, a, "2026-12-21 (3)")


# ------------------------------------------------------------------ c. one place re-issued, the rest unchanged
def test_c_one_country_reissued_keeps_the_declaration_for_the_rest(cdc, tmp_path):
    conn = cdc(lambda rows: [_new(next(r for r in rows if _is_l1(r)), "JP")] + rows)
    a = _export(conn, tmp_path / "c")["alerts"]
    g = a["global"][0]
    assert g["status"] == "confirmed" and g["effective"] == "2023-11-01" and g["unlisted"] == TODAY_UNLISTED
    assert g["countries"] == 244
    assert _covid(a, "JP") == [{"disease": COVID, "level": 1, "effective": "2026-12-21", "area_zh": "", "area_en": "",
                                "iso_sub": ""}]  # CDC's own new notice for JP: no worldwide label
    assert all(x["global"] for i in ("DE", "FR", "KR") for x in _covid(a, i))
    assert _flags(a) == (237 + len(TODAY_UNLISTED), len(TODAY_UNLISTED))  # today 238 listed rows + 11
    assert validate.global_scope_warnings(conn) == [] and _errors(a) == []


# ------------------------------------------------------------------ d. CDC re-issued the worldwide notice
def test_d_worldwide_reissued_with_a_new_date_needs_a_new_check(cdc, tmp_path):
    conn = cdc(lambda rows: [dict(r, effective=NEW) if _is_l1(r) else r for r in rows])
    a = _export(conn, tmp_path / "d")["alerts"]
    (g,) = a["global"]  # what the data alone says: a candidate, unconfirmed
    assert g["status"] == "unconfirmed" and g["countries"] == 244 and g["effective"] == "2026-12-21"
    assert g["applied_to_all"] is False and "unlisted" not in g
    assert all(_covid(a, i)[0]["effective"] == "2026-12-21" for i in ("JP", "DE", "FR"))
    _stale_checks(conn, a, "2026-12-21 (244)")
    # the maintainer checks the new version and updates `effective`: confirmed again, dated with the new version
    _declare(C.ROOT, dict(REAL, effective="2026-12-21"))
    a = _export(conn, tmp_path / "d2")["alerts"]
    assert a["global"][0]["status"] == "confirmed" and a["global"][0]["effective"] == "2026-12-21"
    assert _covid(a, "PS")[0] == {"disease": COVID, "level": 1, "effective": "2026-12-21", "area_zh": "", "area_en": "",
                                  "iso_sub": "", "global": True, "unlisted": True}
    assert validate.global_scope_warnings(conn) == [] and _errors(a) == []


# ------------------------------------------------------------------ e. the list collapses
def test_e_list_shrinks_to_40_places(cdc, tmp_path):
    def fn(rows):
        keep = set()
        out = []
        for r in rows:
            if _is_l1(r):
                iso = _iso(r)
                if not iso or (len(keep) >= 40 and iso not in keep):  # "" (Canary Islands): no place of its own in the export
                    continue
                keep.add(iso)
            out.append(r)
        return out
    conn = cdc(fn)
    a = _export(conn, tmp_path / "e")["alerts"]
    assert sum(x["level"] == 1 for i in a["countries"] for x in _covid(a, i)) == 40 and a["global"] == []
    _stale_checks(conn, a, "only 40 place(s) still carry the 2023-11-01 notice (fewer than 150)")


def test_small_changes_keep_the_declaration(cdc, tmp_path):
    """CDC withdrawing three places and lifting one more keeps a worldwide notice worldwide (240 places still carry
    the checked version): a lifted place shows what CDC lists (nothing); a withdrawn place is no longer named by CDC's
    list, so it is handled like the other unlisted places (apply_to_unlisted)."""
    def fn(rows):
        out = [r for r in rows if not (_is_l1(r) and _iso(r) in ("FR", "KR", "DE"))]
        t = next(r for r in rows if _is_l1(r) and r["ISO3166"] == "JP")
        return [dict(t, severity_level=LIFT, effective="2026-12-20T00:00:00+08:00")] + out
    conn = cdc(fn)
    a = _export(conn, tmp_path / "s")["alerts"]
    g = a["global"][0]
    assert g["status"] == "confirmed" and g["countries"] == 240 and g["effective"] == "2023-11-01"
    assert set(g["unlisted"]) == set(TODAY_UNLISTED) | {"FR", "KR", "DE"}  # withdrawn: no longer named by CDC
    assert not _covid(a, "JP") and all(_covid(a, i)[0].get("unlisted") for i in ("FR", "KR", "DE"))
    assert "JP" not in g["unlisted"]  # lifted: CDC still names it, nothing added
    assert validate.global_scope_warnings(conn) == [] and _errors(a) == []


# ------------------------------------------------------------------ f. level changed
def test_f_level_changed_to_2_for_all(cdc, tmp_path):
    conn = cdc(lambda rows: [dict(r, severity_level=L2, effective=NEW) if _is_l1(r) else r for r in rows])
    a = _export(conn, tmp_path / "f")["alerts"]
    (g,) = a["global"]
    assert (g["level"], g["status"]) == (2, "unconfirmed")
    assert all(x["level"] == 2 and "global" not in x for x in _covid(a, "JP"))
    _stale_checks(conn, a, "Taiwan CDC lists no 新冠併發重症 level 1 notice in effect (lifted or withdrawn)")


# ------------------------------------------------------------------ g. only sub-national rows
def test_g_only_new_subnational_rows(cdc, tmp_path):
    def fn(rows):
        t = next(r for r in rows if _is_l1(r))
        return [r for r in rows if not _is_l1(r)] + [
            _new(t, "CN", area="廣東省", sub="CN-GD"), _new(t, "CN", area="福建省", sub="CN-FJ"),
            _new(t, "VN", area="河內", sub="VN-HN")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "g")["alerts"]
    cn = _covid(a, "CN")
    assert sorted(x["area_zh"] for x in cn) == ["廣東省", "福建省"] and not any(x.get("global") for x in cn)
    assert [x["area_zh"] for x in _covid(a, "VN")] == ["河內"]
    _stale_checks(conn, a, "2026-12-21 (3)")


# ------------------------------------------------------------------ h. a local notice that starts on the same day
def test_h_same_day_subnational_row_is_never_worldwide(cdc, tmp_path):
    """The worldwide notice stays, and CDC adds Level 1 rows of the same disease for single areas with the SAME
    effective day (2023-11-01). They are local notices: not marked worldwide, and they do not count toward the 150
    places a worldwide notice needs."""
    def fn(rows):
        t = next(r for r in rows if _is_l1(r))
        same_day = t["effective"]
        return rows + [_new(t, "CN", effective=same_day, area="廣東省", sub="CN-GD"),
                       _new(t, "VN", effective=same_day, area="河內", sub="VN-HN")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "h")["alerts"]
    cn = _covid(a, "CN")
    local = [x for x in cn if x["area_zh"] == "廣東省"]
    assert len(local) == 1 and local[0]["effective"] == "2023-11-01" and "global" not in local[0]
    assert [x.get("global") for x in cn if not x["area_zh"]] == [True]  # the national row is still the worldwide one
    assert [(x["area_zh"], x.get("global")) for x in _covid(a, "VN") if x["area_zh"]] == [("河內", None)]
    g = next(x for x in a["global"] if x["status"] == "confirmed")
    assert g["countries"] == 244  # the places CDC lists, unchanged by the local rows
    assert sorted(g["unlisted"]) == sorted(TODAY_UNLISTED) and validate.global_scope_warnings(conn) == []
    assert _errors(a) == []
    # a hand-made file that marks the local row is rejected
    bad = json.loads(json.dumps(a))
    next(x for x in bad["countries"]["CN"]["alerts"] if x["disease"] == COVID and x["area_zh"] == "廣東省")["global"] = True
    errs = _errors(bad)
    assert any("sub-national row is never the worldwide notice" in e for e in errs), errs[:5]


def test_h2_only_same_day_subnational_rows_left_is_stale(cdc, tmp_path):
    """The national rows are lifted away and only same-day sub-national rows remain: nothing worldwide is left."""
    def fn(rows):
        t = next(r for r in rows if _is_l1(r))
        same_day = t["effective"]
        return [r for r in rows if not _is_l1(r)] + [_new(t, "CN", effective=same_day, area="廣東省", sub="CN-GD")]
    conn = cdc(fn)
    a = _export(conn, tmp_path / "h2")["alerts"]
    assert not any(x.get("global") for x in _covid(a, "CN"))
    _stale_checks(conn, a, "no national 新冠併發重症 level 1 row in effect carries effective 2023-11-01 any more")


# ------------------------------------------------------------------ report, static page, idempotence, malformed
def test_stale_declaration_in_alerts_report_and_static_page(cdc, tmp_path):
    from pipeline import __main__ as M
    cdc(lambda rows: [dict(r, effective=NEW) if _is_l1(r) else r for r in rows])
    rep = tmp_path / "r.json"
    assert M.main(["alerts-report", "--iso", "XX", "--out", str(rep)]) == 0
    d = json.loads(rep.read_text(encoding="utf-8"))
    (s,) = d["stale_declarations"]
    assert (s["disease"], s["level"], s["effective"], s["verified_by"]) == (COVID, 1, "2023-11-01", "OASIS")
    assert "2026-12-21 (244)" in s["why"] and d["global_unlisted"] == [] and d["global_declarations"] == 1
    out = tmp_path / "st"
    _export(export.db.connect(), out)
    html = (out / "static.html").read_text(encoding="utf-8")
    assert "適用全球" not in html and "疾管署的逐國清單沒有列出以下地方" not in html


def test_current_declaration_report_has_no_stale_entry(cdc, tmp_path):
    from pipeline import __main__ as M
    cdc(lambda rows: rows)
    rep = tmp_path / "r.json"
    assert M.main(["alerts-report", "--iso", "XX", "--out", str(rep)]) == 0
    d = json.loads(rep.read_text(encoding="utf-8"))
    assert d["stale_declarations"] == [] and len(d["global_unlisted"]) == 1


def test_stale_reexport_is_idempotent(cdc, tmp_path):
    conn = cdc(lambda rows: [dict(r, effective=NEW) if _is_l1(r) else r for r in rows])
    one, two = _export(conn, tmp_path / "1"), _export(conn, tmp_path / "2")
    assert _strip(one["alerts"]) == _strip(two["alerts"]) and one["meta"]["counts"] == two["meta"]["counts"]


@pytest.mark.parametrize("eff", [None, "", "2023/11/01", "2023-13-01"])
def test_missing_or_malformed_effective_is_a_violation_and_ignored(cdc, root, tmp_path, eff):
    conn = cdc(lambda rows: rows)
    _declare(root, {k: v for k, v in REAL.items() if k != "effective"} if eff is None else dict(REAL, effective=eff))
    out = tmp_path / "bad"
    a = _export(conn, out)["alerts"]
    assert a["global"][0]["status"] == "unconfirmed" and _flags(a) == (0, 0)
    errs = validate.validate_dir(out)
    assert any(e.startswith("global_scope.json") and "effective" in e for e in errs)
    assert validate.global_scope_warnings(conn) == []  # ignored as malformed, not reported as stale


def test_today_unchanged_with_the_version_binding(cdc, tmp_path):
    """The real file today: the 244 rows of 2023-11-01 are the declared version; nothing changes."""
    conn = cdc(lambda rows: rows)
    a = _export(conn, tmp_path / "t")["alerts"]
    g = a["global"][0]
    assert (g["status"], g["effective"], g["countries"], g["unlisted"]) == ("confirmed", "2023-11-01", 244, TODAY_UNLISTED)
    assert a["country_count"] == 249 and _flags(a) == (238 + 11, 11)
    assert validate.global_scope_warnings(conn) == []


def test_validate_rejects_global_on_another_version(cdc, tmp_path):
    conn = cdc(lambda rows: [_new(next(r for r in rows if _is_l1(r)), "JP")] + rows)
    a = _export(conn, tmp_path / "v")["alerts"]
    b = json.loads(json.dumps(a))
    _covid(b, "JP")[0]["global"] = True
    assert any("effective 2026-12-21 carries global: true but the declared worldwide notice is effective 2023-11-01" in e
               for e in _errors(b))
    b = json.loads(json.dumps(a))
    _covid(b, "DE")[0].pop("global")
    assert any("must carry global: true" in e for e in _errors(b))


def test_validate_cli_prints_the_stale_warning_and_passes(cdc, capsys):
    from pipeline import __main__ as M
    conn = cdc(lambda rows: [dict(r, effective=NEW) if _is_l1(r) else r for r in rows])
    export.export_all(conn)
    capsys.readouterr()
    M.main(["validate"])
    out = capsys.readouterr().out
    assert "WARNING: global_scope.json: 新冠併發重症 level 1 worldwide declaration for the notice effective 2023-11-01" in out
    # a CDC update never breaks the pipeline: no violation about the declaration or alerts.json (this throw-away tree
    # has no flights.json, which is the only other complaint)
    bad = [ln for ln in out.splitlines() if ln.startswith("VIOLATION") and "flights.json" not in ln]
    assert bad == []
