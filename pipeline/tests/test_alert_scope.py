"""#62: worldwide scope is declared, not inferred; version resolution of CDC advisory rows (corrections, lifts,
rows not yet in effect); the reason for each judgement stays inspectable."""
import csv
import json
import sys

import pytest

from pipeline import common as C
from pipeline import export, load, validate

SEV = {1: "第一級:注意(Watch)", 2: "第二級:警示(Alert)", 3: "第三級:警告(Warning)", 0: "解除"}
COVID = "新冠併發重症"


def _alert(conn, iso, disease, level, effective, area_detail="", first_seen="2026-10-01T12:00:00+08:00"):
    cur = conn.execute(
        "INSERT INTO alerts_raw(content_hash,source,effective,severity_level,alert_disease,areaDesc,areaDesc_EN,"
        "ISO3166,areaDetail,ISO3166_2,first_seen) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        (C.sha1(iso, disease, SEV[level], effective, area_detail, first_seen), "CDC", effective, SEV[level], disease,
         iso, iso, iso, area_detail, "", first_seen))
    return cur.lastrowid


def _isos(n):
    geo = json.loads((C.web_data() / "countries.json").read_text(encoding="utf-8"))
    return [k for k in sorted(geo) if k not in C.GLOBAL_EXEMPT][:n]


def _many(conn, n=160, disease=COVID, level=1):
    isos = _isos(n)
    for iso in isos:
        _alert(conn, iso, disease, level, "2023-11-01T00:00:00+08:00")
    return isos


def _declare(root, *decls):
    p = root / "data" / "manual" / "global_scope.json"
    d = json.loads(p.read_text(encoding="utf-8"))
    d["declarations"] = list(decls)
    p.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")


DECL = {"disease": COVID, "level": 1, "scope": "global", "source_url": "https://www.cdc.gov.tw/CountryEpidLevel/Index/x",
        "source_text": "全球：第一級注意", "verified_by": "CDC staff (test)", "verified_at": "2026-10-01",
        "effective": "2023-11-01"}


def _exported(conn, tmp_path):
    out = tmp_path / "out"
    out.mkdir(exist_ok=True)
    export.export_all(conn, out)
    return json.loads((out / "alerts.json").read_text(encoding="utf-8"))


def _violations(alerts):
    v = validate.V()
    validate.check_alerts(v, alerts)
    return v.errors


# ------------------------------------------------------------------ declared, not inferred
def test_count_alone_is_only_an_unconfirmed_candidate(conn, root, tmp_path):
    _declare(root)  # no declaration (the real file registers 新冠併發重症 L1, #62)
    isos = _many(conn, 160)
    a = _exported(conn, tmp_path)
    g = a["global"]
    assert len(g) == 1 and g[0]["status"] == "unconfirmed" and g[0]["countries"] == 160
    assert "160" in g[0]["basis"] and "global_scope.json" in g[0]["basis"]
    # the rows stay ordinary national rows: no "global": true anywhere (the trip CSV then says 全國, not 全球)
    assert not any(x.get("global") for c in a["countries"].values() for x in c["alerts"])
    assert all(any(x["disease"] == COVID for x in a["countries"][i]["alerts"]) for i in isos)
    assert a["country_count"] == len(a["countries"]) == 160
    assert _violations(a) == []


def test_verified_declaration_makes_it_global_only_where_cdc_lists_it(conn, root, tmp_path):
    isos = _many(conn, 160)
    _declare(root, DECL)
    a = _exported(conn, tmp_path)
    g = a["global"][0]
    assert g["status"] == "confirmed" and g["source_url"] == DECL["source_url"] and g["verified_by"] == DECL["verified_by"]
    assert g["verified_at"] == "2026-10-01" and g["source_text"] == C.nfkc("全球：第一級注意") and g["excluded"] == []
    assert all(x.get("global") for i in isos for x in a["countries"][i]["alerts"] if x["disease"] == COVID)
    unlisted = next(k for k in _isos(400) if k not in isos)
    assert unlisted not in a["countries"]  # a declaration never adds the advisory to a place CDC does not list
    assert _violations(a) == []


def test_declaration_with_explicit_exclusions(conn, root, tmp_path):
    """Many countries but explicitly excluded ones: an excluded country's own CDC row stays a national row."""
    isos = _many(conn, 160)
    _declare(root, dict(DECL, exclude=[isos[0], isos[1]]))
    a = _exported(conn, tmp_path)
    assert a["global"][0]["status"] == "confirmed" and a["global"][0]["excluded"] == sorted(isos[:2])
    for i in isos[:2]:
        assert not any(x.get("global") for x in a["countries"][i]["alerts"])
    assert all(x.get("global") for x in a["countries"][isos[2]]["alerts"] if x["disease"] == COVID)
    assert _violations(a) == []


def test_declaration_for_a_handful_of_places_is_stale_and_an_incomplete_one_is_ignored(conn, root, tmp_path):
    # #62 round 4: a declaration applies only while its notice version still covers >= GLOBAL_MIN_COUNTRIES places
    for iso in ("JP", "KR", "TH"):
        _alert(conn, iso, "麻疹", 1, "2026-01-01T00:00:00+08:00")
    _many(conn, 160)
    _declare(root, dict(DECL, disease="麻疹", effective="2026-01-01"),
             {k: v for k, v in DECL.items() if k != "verified_by"})
    decl, problems = export.global_declarations()
    assert list(decl) == [("麻疹", 1)] and len(problems) == 1 and "verified_by" in problems[0]
    a = _exported(conn, tmp_path)
    st = {g["disease"]: g["status"] for g in a["global"]}
    assert st == {COVID: "unconfirmed"}
    assert not any(x.get("global") for c in a["countries"].values() for x in c["alerts"])
    (w,) = export.global_scope_warnings(conn)
    assert "麻疹 level 1" in w and "only 3 place(s) still carry the 2026-01-01 notice" in w


@pytest.mark.parametrize("bad", [
    {"scope": "many"}, {"level": 4}, {"source_url": "http://www.cdc.gov.tw/x"}, {"source_url": "https://example.com/x"},
    {"verified_at": "2027-01-01"}, {"verified_at": "soon"}, {"exclude": ["jp"]}, {"source_text": ""},
    {"apply_to_unlisted": "yes"}, {"apply_to_unlisted": 1}, {"apply_to_unlisted": None},
    {"effective": ""}, {"effective": None}, {"effective": "2023-11-1"}, {"effective": "2023-02-30"},
    {"effective": 20231101}, {"effective": "2023-11-01T00:00:00+08:00"},
])
def test_invalid_declarations_are_ignored(root, bad):
    _declare(root, dict(DECL, **bad))
    decl, problems = export.global_declarations()
    assert decl == {} and len(problems) == 1


def test_validate_rejects_inferred_or_unverified_global(conn, root, tmp_path):
    _declare(root)
    _many(conn, 160)
    a = _exported(conn, tmp_path)
    jp = next(iter(a["countries"]))
    bad = json.loads(json.dumps(a))
    next(x for x in bad["countries"][jp]["alerts"] if x["disease"] == COVID)["global"] = True
    assert any("without a confirmed declaration" in e for e in _violations(bad))
    bad = json.loads(json.dumps(a))
    bad["global"][0]["status"] = "confirmed"
    errs = _violations(bad)
    assert any("needs verified_by" in e for e in errs) and any("needs source_url" in e for e in errs)
    bad = json.loads(json.dumps(a))
    del bad["global"][0]["status"]
    assert any("missing key 'status'" in e for e in _violations(bad))
    bad = json.loads(json.dumps(a))
    bad["global"][0].pop("basis")
    assert any("needs a basis" in e for e in _violations(bad))
    bad = json.loads(json.dumps(a))
    bad["country_count"] += 1
    assert any("country_count" in e for e in _violations(bad))
    bad.pop("country_count")
    assert any("missing key 'country_count'" in e for e in _violations(bad))


# ------------------------------------------------------------------ version resolution
def _levels(conn, iso, now=None):
    return {(a["disease"], a["row"]["areaDetail"]): a["level"] for a in export.latest_alerts(conn, now) if a["iso"] == iso}


def _csv(path, rows):
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=C.ALERT_COLUMNS)
        w.writeheader()
        for iso, level, eff in rows:
            w.writerow({"source": "CDC", "effective": eff, "senderName": "疾病管制署", "instruction": "", "web": "",
                        "alert_title": "國際間旅遊疫情建議", "severity_level": SEV[level], "alert_disease": "M痘",
                        "areaDesc": iso, "areaDesc_EN": iso, "circle": "", "ISO3166": iso, "areaDetail": "",
                        "ISO3166_2": ""})


def test_same_timestamp_lift_in_a_later_download_beats_the_old_higher_row(conn, root, monkeypatch, tmp_path):
    """Download 1 lists DE L2; download 2 adds a 解除 with the SAME effective timestamp (CDC lifts or corrects without
    a new time) and still lists the old L2 row: the lift wins, whatever the CSV order and the level."""
    f = tmp_path / "a.csv"
    eff = "2025-03-05T00:00:00+08:00"
    monkeypatch.setenv("SAFETRAVEL_NOW", "2026-10-01T12:00:00+08:00")
    _csv(f, [("DE", 2, eff)])
    load.load_alerts(conn, f)
    assert _levels(conn, "DE") == {("M痘", ""): 2}
    monkeypatch.setenv("SAFETRAVEL_NOW", "2026-10-02T12:00:00+08:00")
    _csv(f, [("DE", 2, eff), ("DE", 0, eff)])          # old row listed first this time
    load.load_alerts(conn, f)
    assert _levels(conn, "DE") == {("M痘", ""): 0}
    k = next(r for r in export.alerts_report(conn) if r["iso"] == "DE")
    assert k["basis"] == "same_effective_later_download" and len(k["rows"]) == 2
    # a lower level published the same way (a correction 2 -> 1) wins the same way
    _alert(conn, "ES", "M痘", 2, eff, first_seen="2026-10-01T12:00:00+08:00")
    _alert(conn, "ES", "M痘", 1, eff, first_seen="2026-10-02T12:00:00+08:00")
    assert _levels(conn, "ES") == {("M痘", ""): 1}


def test_same_timestamp_in_one_download_follows_csv_order_and_is_reported(conn, root, monkeypatch, tmp_path):
    f = tmp_path / "a.csv"
    eff = "2025-03-05T00:00:00+08:00"
    _csv(f, [("FR", 0, eff), ("FR", 2, eff), ("IT", 1, eff), ("IT", 2, eff)])  # CDC lists newer rows first
    load.load_alerts(conn, f)
    assert _levels(conn, "FR") == {("M痘", ""): 0} and _levels(conn, "IT") == {("M痘", ""): 1}
    rep = {r["iso"]: r for r in export.alerts_report(conn)}
    assert rep["FR"]["basis"] == rep["IT"]["basis"] == "same_effective_csv_order_conflict"


def test_row_not_yet_in_effect_takes_over_on_its_day_taipei_time(conn):
    _alert(conn, "TH", "登革熱", 1, "2026-06-01T00:00:00+08:00")
    _alert(conn, "TH", "登革熱", 3, "2026-10-10T00:00:00+08:00")      # announced ahead, in effect from 10 Oct
    _alert(conn, "VN", "登革熱", 2, "2026-10-10T00:00:00+08:00")      # a key with only a future row
    t = C.TAIPEI
    from datetime import datetime
    before = datetime(2026, 10, 9, 23, 59, 59, tzinfo=t)
    assert _levels(conn, "TH", before) == {("登革熱", ""): 1} and _levels(conn, "VN", before) == {}
    # 16:00 UTC on 9 Oct is already 00:00 on 10 Oct in Taipei
    from datetime import timezone
    on_day = datetime(2026, 10, 9, 16, 0, 0, tzinfo=timezone.utc)
    assert _levels(conn, "TH", on_day) == {("登革熱", ""): 3} and _levels(conn, "VN", on_day) == {("登革熱", ""): 2}
    rep = {r["iso"]: r for r in export.alerts_report(conn, before)}
    assert rep["TH"]["level"] == 1 and len(rep["TH"]["not_yet_effective"]) == 1 and "VN" not in rep


def test_export_uses_the_clock_for_not_yet_effective_rows(conn, monkeypatch):
    _alert(conn, "TH", "登革熱", 1, "2026-06-01T00:00:00+08:00")
    _alert(conn, "TH", "登革熱", 3, "2026-10-10T00:00:00+08:00")
    names = export.Names(conn)
    monkeypatch.setenv("SAFETRAVEL_NOW", "2026-10-08T12:00:00+08:00")
    assert export.build_alerts(conn, "x", names)["countries"]["TH"]["max_level"] == 1
    monkeypatch.setenv("SAFETRAVEL_NOW", "2026-10-10T00:00:00+08:00")
    assert export.build_alerts(conn, "x", names)["countries"]["TH"]["max_level"] == 3


def test_alerts_report_cli(conn, root, monkeypatch, capsys, tmp_path):
    from pipeline import __main__ as M
    _alert(conn, "TH", "登革熱", 1, "2026-06-01T00:00:00+08:00")
    _alert(conn, "TH", "登革熱", 3, "2026-12-10T00:00:00+08:00")
    conn.commit()
    out = tmp_path / "r.json"
    assert M.main(["alerts-report", "--iso", "TH", "--out", str(out)]) == 0
    d = json.loads(out.read_text(encoding="utf-8"))
    k = d["keys"][0]
    # the real declaration (新冠併發重症 L1) counts, but CDC's file here lists no row of it: nothing is applied (#62)
    assert d["global_declarations"] == 1 and d["global_unlisted"] == []
    assert k["level"] == 1 and k["basis"] == "only_row"
    assert [r["level"] for r in k["rows"]] == [3, 1] and len(k["not_yet_effective"]) == 1
