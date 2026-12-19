"""#62 maintainer resolutions: where CDC's CSV lists two levels for one place at one time, a maintainer's check of the
CDC site (data/manual/alert_resolutions.json) settles it, only while the record still describes that tie."""
import json
from datetime import date

import pytest

from pipeline import common as C
from pipeline import export, mofa, validate
from pipeline.tests.test_alert_versions import Feed

URL = "https://www.cdc.gov.tw/InternationalEpidemicLevel/Index/NlUwZUNvckRWQ09CbDJkRVFjaExjUT09"
T = "2025-03-05T00:00:00+08:00"
REC = {"disease": "M痘", "iso": "DE", "effective": "2025-03-05", "level": 1, "source_url": URL,
       "source_text": "第一級:注意(Watch)｜M痘｜德國", "verified_by": "OASIS", "verified_at": "2026-10-01"}


def _write(root, *recs):
    p = root / "data" / "manual" / export.RESOLUTIONS_FILE
    d = json.loads(p.read_text(encoding="utf-8"))
    d["resolutions"] = list(recs)
    p.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")


@pytest.fixture
def feed(conn, tmp_path, monkeypatch):
    return Feed(conn, tmp_path, monkeypatch)


def _tie(feed):
    """DE and ES as in CDC's file: an L2 row listed above an L1 row, same effective time, same download."""
    feed.load(("DE", 2, T), ("ES", 2, T), ("DE", 1, T), ("ES", 1, T))


def test_the_real_file_is_valid_and_holds_the_two_checked_ties():
    d, problems = export.alert_resolutions()
    assert problems == [] and set(d) == {("M痘", "DE", ""), ("M痘", "ES", "")}
    assert all(x["level"] == 1 and x["verified_by"] == "OASIS" and x["verified_at"] == "2026-12-20" for x in d.values())


def test_resolution_flips_the_csv_order_choice_for_de_and_es(feed, root):
    _write(root)
    _tie(feed)
    assert (feed.level("DE"), feed.level("ES")) == (2, 2)                 # file order alone: L2
    assert feed.report("DE")["ambiguous"] is True
    _write(root, REC, dict(REC, iso="ES", source_text="第一級:注意(Watch)｜M痘｜西班牙"))
    assert (feed.level("DE"), feed.level("ES")) == (1, 1)
    rep = feed.report("DE")
    assert rep["basis"] == "maintainer_resolution" and rep["ambiguous"] is False
    assert rep["resolution"]["verified_by"] == "OASIS" and rep["resolution"]["source_url"] == URL
    assert validate.alert_order_warnings(feed.conn) == [] and validate.resolution_warnings(feed.conn) == []


def test_a_later_row_makes_it_stale(feed, root):
    _write(root, REC)
    _tie(feed)
    assert feed.level("DE") == 1
    feed.load(("DE", 3, "2026-09-01T00:00:00+08:00"), ("DE", 2, T), ("DE", 1, T))
    assert feed.level("DE") == 3 and feed.report("DE")["basis"] == "later_effective"
    w = validate.resolution_warnings(feed.conn)
    assert len(w) == 1 and "M痘 DE 2025-03-05 level 1" in w[0] and "2026-09-01" in w[0]


def test_the_tie_disappearing_makes_it_stale(feed, root):
    _write(root, REC)
    _tie(feed)
    feed.load(("DE", 2, T))                         # CDC withdrew the L1 row: CDC's data decides, L2
    assert feed.level("DE") == 2 and feed.report("DE")["basis"] == "only_row"
    assert "no longer lists two levels" in validate.resolution_warnings(feed.conn)[0]


def test_no_tied_row_with_that_level_makes_it_stale(feed, root):
    _write(root, dict(REC, level=3))
    _tie(feed)
    assert feed.level("DE") == 2 and feed.report("DE")["basis"] == "same_effective_csv_order_conflict"
    w = validate.resolution_warnings(feed.conn)
    assert len(w) == 1 and "no row at that time has level 3" in w[0]
    assert len(validate.alert_order_warnings(feed.conn)) == 2        # DE (stale record) and ES: still unresolved ties


def test_record_for_a_place_without_rows_is_stale(feed, root):
    _write(root, dict(REC, iso="FR"))
    _tie(feed)
    assert "no advisory row in effect" in validate.resolution_warnings(feed.conn)[0]


@pytest.mark.parametrize("bad", [
    {"level": 4}, {"level": True}, {"iso": "de"}, {"source_url": "http://www.cdc.gov.tw/x"},
    {"source_url": "https://example.com/x"}, {"effective": "2025-3-5"}, {"verified_at": "2099-01-01"},
    {"verified_by": ""}, {"extra": 1}, {"area_detail": 5},
])
def test_malformed_entries_are_ignored_and_fail_validate(feed, root, tmp_path, bad):
    _write(root, dict(REC, **bad))
    _tie(feed)
    assert export.alert_resolutions()[0] == {} and len(export.alert_resolutions()[1]) == 1
    assert feed.level("DE") == 2
    out = tmp_path / "out"
    out.mkdir()
    export.export_all(feed.conn, out)
    assert any(e.startswith(export.RESOLUTIONS_FILE) for e in validate.validate_dir(out))


def test_duplicate_entry_is_malformed(root):
    _write(root, REC, REC)
    d, problems = export.alert_resolutions()
    assert len(d) == 1 and len(problems) == 1 and "second entry" in problems[0]


def test_idempotent_export_and_change_list_agrees(feed, root, tmp_path, monkeypatch):
    rec = dict(REC, effective="2026-09-20")
    _write(root, rec)
    eff = "2026-09-20T00:00:00+08:00"
    feed.load(("DE", 1, "2026-06-01T00:00:00+08:00"))
    feed.load(("DE", 2, eff), ("DE", 1, eff), ("DE", 1, "2026-06-01T00:00:00+08:00"))
    outs = []
    for n in range(2):
        out = tmp_path / f"out{n}"
        out.mkdir()
        export.export_all(feed.conn, out)
        a = json.loads((out / "alerts.json").read_text(encoding="utf-8"))
        a.pop("generated_at")
        outs.append(a)
    assert outs[0] == outs[1]
    assert [x["level"] for x in outs[0]["countries"]["DE"]["alerts"]] == [1] and outs[0]["countries"]["DE"]["max_level"] == 1
    ch = [c for c in mofa.cdc_changes(feed.conn, date(2026, 1, 1)) if c["iso"] == "DE"]
    assert ch and ch[0]["to"] == 1, ch            # the change list ends at the resolved level
    _write(root)                                  # without the record the file order (L2) decides, in both
    assert feed.level("DE") == 2
    assert [c for c in mofa.cdc_changes(feed.conn, date(2026, 1, 1)) if c["iso"] == "DE"][0]["to"] == 2


def test_real_data_de_es_resolved_and_a_new_tie_still_warns(loaded, root):
    """With the real CSV and the real record file: DE / ES M痘 are level 1 and no longer warn; any other tie does."""
    lv = {(a["iso"], a["disease"]): a["level"] for a in export.latest_alerts(loaded)}
    assert lv[("DE", "M痘")] == 1 and lv[("ES", "M痘")] == 1
    assert validate.alert_order_warnings(loaded) == [] and validate.resolution_warnings(loaded) == []
    for lvl in (2, 1):
        loaded.execute("INSERT INTO alerts_raw(content_hash,source,effective,severity_level,alert_disease,areaDesc,"
                       "areaDesc_EN,ISO3166,areaDetail,ISO3166_2,first_seen) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                       (C.sha1("x", str(lvl)), "CDC", T, {2: "第二級:警示(Alert)", 1: "第一級:注意(Watch)"}[lvl],
                        "測試病", "FR", "FR", "FR", "", "", "2026-01-01T00:00:00+08:00"))
    w = validate.alert_order_warnings(loaded)
    assert len(w) == 1 and "測試病 FR" in w[0]
