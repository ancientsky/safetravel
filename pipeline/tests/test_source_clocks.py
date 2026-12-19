"""#56 source clocks: the publish time is not the upstream time. One run after another, through the real fetch -> load
-> export path (HTTP mocked), for the four cases the issue names: first run with no snapshot, success with changed and
then unchanged content, failure (previous snapshot reused) and recovery. Each step checks meta.json, static.html,
static-brief.html, sources.json and `pipeline validate`."""
import json

import pytest
import responses

from pipeline import common as C
from pipeline import db, export, load, published, validate
from pipeline.__main__ import apply_static_fallback, do_fetch


def _run(conn, monkeypatch, now, cdc):
    """One scheduled update at `now`: CDC answers with `cdc` ('fail' -> HTTP 503, else the fixture CSV bytes)."""
    monkeypatch.setenv("SAFETRAVEL_NOW", now)
    with responses.RequestsMock(assert_all_requests_are_fired=False) as rs:
        for url, body in ((C.ALERTS_URL, cdc["alerts"]), (C.EPID_URL, cdc["epidemics"])):
            if body == "fail":
                rs.add(responses.GET, url, status=503)
            else:
                rs.add(responses.GET, url, body=body)
        do_fetch(conn, "cdc")
    load.load_all(conn)
    apply_static_fallback(conn)  # no flight data in the fixtures
    export.export_all(conn)
    d = C.web_data()
    meta = json.loads((d / "meta.json").read_text(encoding="utf-8"))
    return meta, d


@pytest.fixture
def bodies(root):
    raw = C.raw_dir()
    b = {"alerts": (raw / "TCDCTravelAlertAll.csv").read_bytes(), "epidemics": (raw / "TCDCIntlEpid.csv").read_bytes()}
    for f in ("TCDCTravelAlertAll.csv", "TCDCIntlEpid.csv"):  # first run: no snapshot on disk at all
        (raw / f).unlink()
    return b


T1, T2, T3, T4, T5 = (f"2026-10-{d:02d}T{h}+08:00" for d, h in ((8, "09:15:00"), (8, "21:15:00"), (9, "09:15:00"), (9, "21:15:00"), (10, "09:15:00")))


def test_four_cases_first_run_success_unchanged_failure_recovery(conn, bodies, monkeypatch):
    fail = {"alerts": "fail", "epidemics": "fail"}
    good = dict(bodies)

    # 1. first run, no snapshot, CDC down: nothing is invented
    meta, d = _run(conn, monkeypatch, T1, fail)
    a = meta["sources"]["alerts"]
    assert a["fetched_at"] is None and a["attempted_at"] == T1 and a["ok"] is False and a["error"] == "download_failed"
    assert a["degraded"] is True and "changed_at" not in a and meta["generated_at"] == T1
    assert set(meta["degraded"]) >= {"alerts", "epidemics"}
    static = (d / "static.html").read_text(encoding="utf-8")
    brief = (d / "static-brief.html").read_text(encoding="utf-8")
    assert "疾管署：尚無成功下載的資料，時間未知（最近一次更新失敗）" in static and "Taiwan CDC: no successful download yet" in static
    assert 'data-testid="brief-degraded"' in brief and "時間未知" in brief
    src = json.loads((d / "sources.json").read_text(encoding="utf-8"))
    assert src["degraded"] == ["cdc"] or "cdc" in src["degraded"]
    assert src["sources"]["cdc"]["fetched_at"] is None and src["sources"]["cdc"]["degraded"] is True
    assert "cdc" in next(f for f in src["files"] if f["path"] == "data/alerts.json")["degraded"]
    assert [e for e in validate.validate_dir(d) if "meta.json" in e or "sources.json" in e or "static" in e] == []

    # 2. success, new content
    meta, d = _run(conn, monkeypatch, T2, good)
    a = meta["sources"]["alerts"]
    assert a == {**a, "fetched_at": T2, "attempted_at": T2, "changed_at": T2, "ok": True, "degraded": False}
    assert "error" not in a and "reason" not in a and a["rows"] > 0
    assert a["period"]["from"] <= a["period"]["to"] and meta["sources"]["epidemics"]["period"]["to"]
    assert "alerts" not in meta["degraded"]
    assert 'data-testid="static-degraded"' not in (d / "static.html").read_text(encoding="utf-8")
    assert validate.validate_dir(d) == []

    # 3. success, content unchanged: a new download time, but the content still dates from T2
    meta, d = _run(conn, monkeypatch, T3, good)
    a = meta["sources"]["alerts"]
    assert (a["fetched_at"], a["attempted_at"], a["changed_at"], a["ok"], a["degraded"]) == (T3, T3, T2, True, False)
    assert validate.validate_dir(d) == []

    # 4. failure: the T3 snapshot is reused and marked everywhere; the export time (T4) is not the CDC time
    meta, d = _run(conn, monkeypatch, T4, fail)
    a = meta["sources"]["alerts"]
    assert (a["fetched_at"], a["attempted_at"], a["changed_at"], a["ok"], a["error"]) == (T3, T4, T2, False, "download_failed")
    assert a["degraded"] is True and "503" in a["reason"] and meta["generated_at"] == T4 != a["fetched_at"]
    static = (d / "static.html").read_text(encoding="utf-8")
    assert "疾管署：沿用 10/9 09:15 的資料（最近一次更新失敗）" in static
    assert "Taiwan CDC: showing data from 10/9 09:15 (the latest update failed)" in static
    assert 'data-testid="static-cdc-time">2026-10-09 09:15<' in static          # last success, not 21:15
    assert "沿用 10/9 09:15" in (d / "static-brief.html").read_text(encoding="utf-8")
    src = json.loads((d / "sources.json").read_text(encoding="utf-8"))
    assert src["sources"]["cdc"]["fetched_at"] == T3 and src["sources"]["cdc"]["attempted_at"] == T4
    assert src["sources"]["cdc"]["ok"] is False and "cdc" in src["degraded"]
    assert all("cdc" in f.get("degraded", []) for f in src["files"] if "cdc" in f["sources"])
    assert validate.validate_dir(d) == []

    # 5. recovery (same content as before): ok again, every mark gone by itself
    meta, d = _run(conn, monkeypatch, T5, good)
    a = meta["sources"]["alerts"]
    assert (a["fetched_at"], a["attempted_at"], a["changed_at"], a["ok"], a["degraded"]) == (T5, T5, T2, True, False)
    assert "error" not in a and "alerts" not in meta["degraded"]
    assert "沿用" not in (d / "static.html").read_text(encoding="utf-8")
    src = json.loads((d / "sources.json").read_text(encoding="utf-8"))
    assert "cdc" not in src["degraded"] and not any("degraded" in f and "cdc" in f["degraded"] for f in src["files"])
    assert validate.validate_dir(d) == []


def test_a_csv_on_disk_without_a_download_is_not_given_a_time(conn, monkeypatch):
    """load used to stamp fetched_at with the CSV file's mtime (a fresh checkout's time): unknown stays unknown."""
    load.load_all(conn)
    st = db.get_source_state(conn, "alerts")
    assert st["fetched_at"] is None and st["rows"] > 0
    meta = export.build_meta(conn, "2026-10-08T12:00:00+08:00", {"countries": {}}, {"items": []}, {})
    assert meta["sources"]["alerts"]["fetched_at"] is None and meta["sources"]["alerts"]["degraded"] is True


def test_failed_flight_fetch_keeps_unknown_unknown(conn):
    from pipeline.__main__ import _store_flights
    _store_flights(conn, {"ok": False, "reason": "download failed: timeout", "fetched_at": "2026-10-08T12:00:00+08:00"})
    st = db.get_source_state(conn, "flights")
    # the static route fallback stands in (ok=0), but the failed attempt itself never becomes a "last success"
    assert st["attempted_at"] or st["reason"]
    info = export.build_flights(conn, "2026-10-08T12:00:00+08:00", None)[1]
    assert info["ok"] is False and info["degraded"] is True and info["error"]


def test_flights_without_any_data_do_not_use_the_export_time(conn):
    _, info = export.build_flights(conn, "2026-10-08T12:00:00+08:00", None)
    assert info["fetched_at"] is None and info["date"] is None and info["ok"] is False and info["error"] == "never_fetched"


@pytest.mark.parametrize("reason,code", [
    ("download failed: HTTP 503 for x", "download_failed"), ("rejected download: header mismatch", "rejected"),
    ("rejected download: far fewer rows than before (10 vs 100)", "shrunk"), ("crash: ValueError: x", "crash"),
    ("CWA_API_KEY not set", "not_configured"), (None, "unknown"),
    ("rejected download: content older than the snapshot we hold (newest effective a < b)", "rolled_back")])
def test_error_codes(reason, code):
    assert export.error_code(reason) == code


def test_validate_meta_clocks():
    base = {"generated_at": "2026-10-08T12:00:00+08:00", "model": "m", "degraded": ["alerts"],
            "sources": {"alerts": {"url": "u", "fetched_at": "2026-10-07T09:00:00+08:00", "attempted_at": "2026-10-08T11:00:00+08:00",
                                   "rows": 1, "ok": False, "error": "download_failed", "reason": "x", "degraded": True},
                        "epidemics": {"url": "u", "fetched_at": "2026-10-08T09:00:00+08:00", "attempted_at": "2026-10-08T09:00:00+08:00",
                                      "changed_at": "2026-10-01T09:00:00+08:00", "period": {"from": "2026-01-01", "to": "2026-10-07"},
                                      "rows": 1, "ok": True, "degraded": False},
                        "flights": {"url": "u", "fetched_at": "2026-10-08T09:00:00+08:00", "date": "2026-10-08", "ok": True,
                                    "attempted_at": "2026-10-08T09:00:00+08:00", "degraded": False}},
            "counts": {k: 0 for k in ("countries_with_alerts", "level3", "level2", "level1", "epidemic_items", "ai_translated")}}

    def errs(m):
        v = validate.V()
        validate.check_meta(v, m)
        return v.errors
    assert errs(base) == []
    bad = json.loads(json.dumps(base))
    bad["sources"]["alerts"]["degraded"] = False          # a failed source must be marked
    assert any("degraded must be true" in e for e in errs(bad))
    bad = json.loads(json.dumps(base))
    bad["sources"]["epidemics"]["fetched_at"] = "2026-10-08T13:00:00+08:00"   # filled in with a later (build) time
    assert any("later than generated_at" in e for e in errs(bad))
    bad = json.loads(json.dumps(base))
    bad["degraded"] = []
    assert any("must list exactly" in e for e in errs(bad))
    bad = json.loads(json.dumps(base))
    del bad["sources"]["alerts"]["error"]
    assert any("requires an error code" in e for e in errs(bad))


def test_published_files_are_idempotent_with_clocks(conn, bodies, monkeypatch):
    _run(conn, monkeypatch, T1, {"alerts": "fail", "epidemics": "fail"})
    d = C.web_data()
    before = {n: (d / n).read_bytes() for n in ("static.html", "static-brief.html", "sources.json")}
    published.write(d)
    assert before == {n: (d / n).read_bytes() for n in before}


def _rolled_back(body: bytes, days: int = 20) -> bytes:
    """The same CSV as CDC served it some time ago: rows whose `effective` is in the last `days` days removed (the row
    count stays above the shrink guard), nothing else changed."""
    import csv
    import io
    from datetime import timedelta
    text = body.decode("utf-8-sig")
    rows = list(csv.DictReader(io.StringIO(text, newline="")))
    cut = (max(export._ts(r["effective"]) for r in rows) - timedelta(days=days)).isoformat()
    keep = [r for r in rows if export._ts(r["effective"]).isoformat() <= cut]
    assert 0.8 * len(rows) < len(keep) < len(rows)
    out = io.StringIO(newline="")
    w = csv.DictWriter(out, fieldnames=list(rows[0]), quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    w.writeheader()
    w.writerows(keep)
    return ("\ufeff" + out.getvalue()).encode("utf-8")


def test_success_with_older_content_is_a_rollback_not_an_update(conn, bodies, monkeypatch):
    """#56 round 4: CDC answers 200 but serves an OLDER copy of the CSV (a stale cache or mirror; its newest
    `effective` is older than the snapshot we hold). That is not "latest": the download is rejected, the previous
    snapshot stays on disk and every output marks the data as reused, exactly like a failed update."""
    good = dict(bodies)
    _run(conn, monkeypatch, T2, good)
    raw = C.raw_dir()
    snap = {f: (raw / f).read_bytes() for f in ("TCDCTravelAlertAll.csv", "TCDCIntlEpid.csv")}
    old = {"alerts": _rolled_back(bodies["alerts"], 60), "epidemics": _rolled_back(bodies["epidemics"], 3)}
    meta, d = _run(conn, monkeypatch, T3, old)
    for k in ("alerts", "epidemics"):
        a = meta["sources"][k]
        assert (a["ok"], a["degraded"], a["fetched_at"], a["attempted_at"], a["error"]) == (False, True, T2, T3, "rolled_back"), (k, a)
        assert "older than the snapshot" in a["reason"]
        assert k in meta["degraded"]
    assert {f: (raw / f).read_bytes() for f in snap} == snap, "the newer snapshot on disk is kept"
    static = (d / "static.html").read_text(encoding="utf-8")
    assert "疾管署：沿用 10/8 21:15 的資料（最近一次更新失敗）" in static
    src = json.loads((d / "sources.json").read_text(encoding="utf-8"))
    assert "cdc" in src["degraded"] and src["sources"]["cdc"]["ok"] is False
    assert validate.validate_dir(d) == []
    # the next good download clears it by itself
    meta, d = _run(conn, monkeypatch, T4, good)
    assert meta["sources"]["alerts"]["ok"] is True and meta["degraded"] == [k for k in meta["degraded"] if k not in ("alerts", "epidemics")]


def test_rollback_guard_can_be_overridden(conn, bodies, monkeypatch):
    """A maintainer who checked that CDC really withdrew its newest rows accepts the file once."""
    _run(conn, monkeypatch, T2, dict(bodies))
    monkeypatch.setenv("SAFETRAVEL_ACCEPT_ROLLBACK", "1")
    meta, _ = _run(conn, monkeypatch, T3, {"alerts": _rolled_back(bodies["alerts"], 60), "epidemics": bodies["epidemics"]})
    assert meta["sources"]["alerts"]["ok"] is True and meta["sources"]["alerts"]["changed_at"] == T3
