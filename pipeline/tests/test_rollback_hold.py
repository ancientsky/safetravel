"""#56 rollback hold: an older copy of a CDC CSV is held back while it may be a stale cache copy, and accepted as CDC's
withdrawal once exactly the same older content has been served on ROLLBACK_ACCEPT_ATTEMPTS consecutive downloads over
at least ROLLBACK_ACCEPT_HOURS. Real fetch -> load -> export path with HTTP mocked and a frozen clock."""
import csv
import io
import json

import pytest
import responses

from pipeline import common as C
from pipeline import db, export, fetch, load, validate
from pipeline.__main__ import apply_static_fallback, do_fetch


def _run(conn, monkeypatch, now, cdc):
    monkeypatch.setenv("SAFETRAVEL_NOW", now)
    with responses.RequestsMock(assert_all_requests_are_fired=False) as rs:
        for url, body in ((C.ALERTS_URL, cdc["alerts"]), (C.EPID_URL, cdc["epidemics"])):
            if body == "fail":
                rs.add(responses.GET, url, status=503)
            else:
                rs.add(responses.GET, url, body=body)
        do_fetch(conn, "cdc")
    load.load_all(conn)
    apply_static_fallback(conn)
    export.export_all(conn)
    d = C.web_data()
    return json.loads((d / "meta.json").read_text(encoding="utf-8")), d


def _rows(body: bytes) -> list[dict]:
    return list(csv.DictReader(io.StringIO(body.decode("utf-8-sig"), newline="")))


def _csv(rows: list[dict]) -> bytes:
    out = io.StringIO(newline="")
    w = csv.DictWriter(out, fieldnames=list(rows[0]), quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    w.writeheader()
    w.writerows(rows)
    return ("\ufeff" + out.getvalue()).encode("utf-8")


def _with_new_row(body: bytes, change, pick=lambda r: True) -> bytes:
    """The CSV with one extra row on top: a copy of the first row `pick` accepts, passed through `change` (CDC lists
    newer first)."""
    rows = _rows(body)
    return _csv([change(dict(next(r for r in rows if pick(r)))), *rows])


NEW_EFF = "2026-12-20T08:00:00+08:00"
NEW_ID = "WITHDRAWNtestID0000000"


def _alert_l3(r):
    return dict(r, effective=NEW_EFF, severity_level="第三級:警告(Warning)")


def _epid_new(r):
    return dict(r, effective=NEW_EFF, sent=NEW_EFF, headline="測試-撤回的公告",
                web=f"https://www.cdc.gov.tw/TravelEpidemic/Detail/x?epidemicId={NEW_ID}")


@pytest.fixture
def bodies(root):
    """`old`: CDC's files as they were before NEW_EFF. data/raw is updated twice a day, so later rows are dropped here
    (on disk too): otherwise the added row would not be the newest one."""
    raw = C.raw_dir()
    old = {}
    for k, f in (("alerts", "TCDCTravelAlertAll.csv"), ("epidemics", "TCDCIntlEpid.csv")):
        old[k] = _csv([r for r in _rows((raw / f).read_bytes()) if r["effective"] < NEW_EFF[:10]])
        (raw / f).write_bytes(old[k])
    new = {"alerts": _with_new_row(old["alerts"], _alert_l3, lambda r: (r["ISO3166"], r["areaDetail"], r["alert_disease"])
                                   == ("CN", "新疆維吾爾自治區", "中東呼吸症候群冠狀病毒感染症")), "epidemics": _with_new_row(old["epidemics"], _epid_new)}
    return {"old": old, "new": new}


def _cn_xj(conn):
    return {k["chosen"]["severity_level"] for k in export.resolve_alerts(conn)
            if k["iso"] == "CN" and k["key"][2] == "新疆維吾爾自治區" and k["key"][0] == "中東呼吸症候群冠狀病毒感染症"}


def _epid_ids(d):
    return {i["id"] for i in json.loads((d / "epidemics.json").read_text(encoding="utf-8"))["items"]}


def _state(conn, n):
    return db.get_source_state(conn, n)


def test_constants():
    assert (fetch.ROLLBACK_ACCEPT_HOURS, fetch.ROLLBACK_ACCEPT_ATTEMPTS) == (24, 3)


def test_stale_copy_once_then_good_file_is_never_published(conn, bodies, monkeypatch):
    raw = C.raw_dir()
    meta, d = _run(conn, monkeypatch, "2026-12-20T09:15:00+08:00", bodies["new"])
    assert _cn_xj(conn) == {"第三級:警告(Warning)"} and NEW_ID in _epid_ids(d)
    meta, d = _run(conn, monkeypatch, "2026-12-20T21:15:00+08:00", bodies["old"])   # a stale cache answers once
    for k in ("alerts", "epidemics"):
        a = meta["sources"][k]
        assert (a["ok"], a["error"], a["degraded"]) == (False, "rolled_back", True)
        assert a["rollback_hold"]["attempts"] == 1 and a["rollback_hold"]["since"] == "2026-12-20T21:15:00+08:00"
        assert len(a["rollback_hold"]["sha256"]) == 64 and "accepted_rollback_at" not in a
    assert (raw / "TCDCTravelAlertAll.csv").read_bytes() == bodies["new"]["alerts"]
    assert _cn_xj(conn) == {"第三級:警告(Warning)"} and NEW_ID in _epid_ids(d)
    assert validate.validate_dir(d) == []
    meta, d = _run(conn, monkeypatch, "2026-12-21T09:15:00+08:00", bodies["new"])   # the good file returns
    for k in ("alerts", "epidemics"):
        a = meta["sources"][k]
        assert a["ok"] is True and "rollback_hold" not in a and "accepted_rollback_at" not in a
        assert _state(conn, k)["hold_sha256"] is None
    assert _cn_xj(conn) == {"第三級:警告(Warning)"} and NEW_ID in _epid_ids(d)
    assert validate.validate_dir(d) == []


def test_same_older_copy_for_24h_and_3_attempts_is_accepted_as_a_withdrawal(conn, bodies, monkeypatch):
    raw = C.raw_dir()
    _run(conn, monkeypatch, "2026-12-20T09:15:00+08:00", bodies["new"])
    seq = ["2026-12-20T21:15:00+08:00", "2026-12-20T21:45:00+08:00", "2026-12-21T09:15:00+08:00"]
    meta, d = _run(conn, monkeypatch, seq[0], bodies["old"])
    meta, d = _run(conn, monkeypatch, "2026-12-21T03:00:00+08:00", {"alerts": "fail", "epidemics": "fail"})  # no content
    assert meta["sources"]["alerts"]["rollback_hold"]["attempts"] == 1          # a failed download neither counts nor resets
    meta, d = _run(conn, monkeypatch, seq[1], bodies["old"])
    assert meta["sources"]["alerts"]["rollback_hold"]["attempts"] == 2 and meta["sources"]["alerts"]["ok"] is False
    meta, d = _run(conn, monkeypatch, seq[2], bodies["old"])                    # 3rd attempt, but only 12 h: held
    assert meta["sources"]["alerts"]["rollback_hold"]["attempts"] == 3 and meta["sources"]["alerts"]["ok"] is False
    meta, d = _run(conn, monkeypatch, "2026-12-21T21:15:00+08:00", bodies["old"])  # 4th attempt, 24 h: accepted
    for k in ("alerts", "epidemics"):
        a = meta["sources"][k]
        assert (a["ok"], a["degraded"], a["fetched_at"], a["accepted_rollback_at"]) == (True, False, "2026-12-21T21:15:00+08:00", "2026-12-21T21:15:00+08:00")
        assert "rollback_hold" not in a and "error" not in a and a["changed_at"] == a["fetched_at"]
    assert (raw / "TCDCTravelAlertAll.csv").read_bytes() == bodies["old"]["alerts"]
    # #62 interaction: the withdrawn L3 row stops deciding; the key is back at CDC's current level, the row stays visible
    assert _cn_xj(conn) == {"第一級:注意(Watch)"}
    rep = next(r for r in export.alerts_report(conn) if r["iso"] == "CN" and r["area_detail"] == "新疆維吾爾自治區"
               and r["disease"] == "中東呼吸症候群冠狀病毒感染症")
    assert rep["level"] == 1 and len(rep["withdrawn"]) == 1
    a = json.loads((d / "alerts.json").read_text(encoding="utf-8"))
    assert all(x["level"] != 3 or x["area_zh"] != "新疆維吾爾自治區" for x in a["countries"]["CN"]["alerts"])
    # the withdrawn announcement is gone from every export
    assert NEW_ID not in _epid_ids(d) and not (d / "epidemics" / f"{NEW_ID}.json").exists()
    assert NEW_ID not in (d / "epidemics-recent.json").read_text(encoding="utf-8")
    assert validate.validate_dir(d) == []
    w = validate.rollback_warnings(meta)
    assert len(w) == 2 and all("withdrawal" in x for x in w)
    # the next download (same, now current, file): no hold, the warning is not repeated
    meta, d = _run(conn, monkeypatch, "2026-12-22T09:15:00+08:00", bodies["old"])
    assert meta["sources"]["alerts"]["ok"] is True and validate.rollback_warnings(meta) == []
    assert meta["sources"]["alerts"]["accepted_rollback_at"] == "2026-12-21T21:15:00+08:00"
    assert validate.validate_dir(d) == []


def test_three_attempts_within_two_hours_stay_held(conn, bodies, monkeypatch):
    _run(conn, monkeypatch, "2026-12-20T09:15:00+08:00", bodies["new"])
    for t in ("2026-12-20T10:00:00+08:00", "2026-12-20T11:00:00+08:00", "2026-12-20T12:00:00+08:00"):
        meta, d = _run(conn, monkeypatch, t, bodies["old"])
    a = meta["sources"]["epidemics"]
    assert (a["ok"], a["error"], a["rollback_hold"]["attempts"]) == (False, "rolled_back", 3)
    assert NEW_ID in _epid_ids(d)


def test_a_different_older_copy_restarts_the_hold(conn, bodies, monkeypatch):
    _run(conn, monkeypatch, "2026-12-20T09:15:00+08:00", bodies["new"])
    other = {"alerts": bodies["old"]["alerts"].replace(b"\r\n", b"\n"), "epidemics": bodies["old"]["epidemics"].replace(b"\r\n", b"\n")}
    assert other["alerts"] != bodies["old"]["alerts"]
    _run(conn, monkeypatch, "2026-12-20T21:15:00+08:00", bodies["old"])
    _run(conn, monkeypatch, "2026-12-21T09:15:00+08:00", bodies["old"])
    meta, _ = _run(conn, monkeypatch, "2026-12-21T21:15:00+08:00", other)       # 24 h, 3rd attempt, but other content
    a = meta["sources"]["alerts"]
    assert a["ok"] is False and a["rollback_hold"] == {**a["rollback_hold"], "attempts": 1, "since": "2026-12-21T21:15:00+08:00"}
    # a normal (newer) file in between resets it too
    meta, _ = _run(conn, monkeypatch, "2026-12-22T09:15:00+08:00", bodies["new"])
    meta, _ = _run(conn, monkeypatch, "2026-12-22T21:15:00+08:00", other)
    assert meta["sources"]["alerts"]["rollback_hold"]["attempts"] == 1


def test_manual_override_still_accepts_at_once(conn, bodies, monkeypatch):
    _run(conn, monkeypatch, "2026-12-20T09:15:00+08:00", bodies["new"])
    monkeypatch.setenv("SAFETRAVEL_ACCEPT_ROLLBACK", "1")
    meta, d = _run(conn, monkeypatch, "2026-12-20T21:15:00+08:00", bodies["old"])
    assert meta["sources"]["alerts"]["ok"] is True and NEW_ID not in _epid_ids(d)


def test_validate_rollback_hold_fields():
    def errs(src):
        v = validate.V()
        validate._check_clock(v, "meta.json", "alerts", src, "2026-12-21T00:00:00+08:00")
        return v.errors
    base = {"fetched_at": "2026-12-20T09:15:00+08:00", "attempted_at": "2026-12-20T21:15:00+08:00", "ok": False,
            "error": "rolled_back", "reason": "x", "degraded": True,
            "rollback_hold": {"since": "2026-12-20T21:15:00+08:00", "sha256": "a" * 64, "attempts": 1}}
    assert errs(base) == []
    assert errs({**base, "rollback_hold": {"since": "x", "sha256": "a", "attempts": 0}})
    ok = {k: v for k, v in base.items() if k not in ("error", "reason")} | {"ok": True, "degraded": False}
    assert any("only while the latest attempt was held back" in e for e in errs(ok))
