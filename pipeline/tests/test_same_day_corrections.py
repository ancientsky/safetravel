"""#55 (round 4): same-day corrections of a CDC notice, run through the real pipeline steps twice (load the CSV, export
every published file) over a modified copy of the fixture. After a correction no published file may still carry the
country's old AI overview or the old number; changes that are not corrections (white space, NFKC forms, the order of
rows with equal times) must not withdraw a valid overview or translation."""
import argparse
import csv
import io
import json
import random

import pytest

from pipeline import common as C
from pipeline import db, export, gemini
from pipeline import import_translations as I
from pipeline.__main__ import cmd_run

SG_OLD, SG_NEW = "新增14例確定病例", "新增15例確定病例"   # a notice in the CDC file (Singapore, mpox)


def _csv(root):
    p = root / "data" / "raw" / "TCDCIntlEpid.csv"
    rows = list(csv.DictReader(io.StringIO(p.read_bytes().decode("utf-8-sig"), newline="")))
    return p, rows


def _write(p, rows):
    buf = io.StringIO(newline="")
    w = csv.DictWriter(buf, fieldnames=list(rows[0]), quoting=csv.QUOTE_ALL, lineterminator="\n")
    w.writeheader()
    w.writerows(rows)
    p.write_bytes(("\ufeff" + buf.getvalue()).encode("utf-8"))


def _run():
    """`python -m pipeline run --offline` (no network, no Gemini: the degraded mode)."""
    assert cmd_run(argparse.Namespace(offline=True, skip_gemini=False)) == 0


def _stamp(conn):
    """Every country gets an AI overview made from what the model receives now (what the Gemini job stores)."""
    for iso, v in gemini._overview_inputs(conn, C.window_start()).items():
        db.put_overview(conn, iso, v["_hash"], f"舊概況{iso}：累計14例", f"OLD-OVERVIEW-{iso}: 14 cases", v["notice_count"], "m")


def _published(root) -> str:
    """Every published file the site, m.html, trip, static.html and the mirror read."""
    out = []
    for f in sorted((root / "web" / "data").rglob("*")):
        if f.is_file() and f.suffix in (".json", ".html"):
            out.append(f.read_text(encoding="utf-8"))
    return "\n".join(out)


def _epid(root):
    return json.loads((root / "web" / "data" / "epidemics.json").read_text(encoding="utf-8"))


@pytest.fixture
def first(root, conn):
    """Load + export once, then store an overview for every country and a translation of the Singapore notice."""
    p, rows = _csv(root)
    # data/raw is updated twice a day: drop what CDC published after the Singapore notice, so that it is the first row
    rows = rows[next(i for i, r in enumerate(rows) if r["ISO3166"] == "SG" and SG_OLD in r["description"]):]
    _write(p, rows)
    _run()
    r = rows[0]
    h = C.sha1(C.nfkc(r["headline"]), C.nfkc(r["description"]))
    db.put_translation(conn, h, model="m", headline_en="Singapore – Mpox", summary_zh="新加坡單週新增14例M痘",
                       summary_en="Singapore: 14 new mpox cases in a week.",
                       description_en="Singapore reported 14 new confirmed cases in week 48.")
    _stamp(conn)                                      # (the overview is written from the translated summary)
    _run()
    e = _epid(root)
    assert e["overviews"]["SG"]["ai"] is True and "OLD-OVERVIEW-SG" in e["overviews"]["SG"]["en"]
    assert "14 new mpox cases" in _published(root)
    return p, rows


def _correct(p, rows, i=0, **cols):
    rows = [dict(r) for r in rows]
    rows[i].update(cols)
    _write(p, rows)
    return rows


def _gone(root, *isos):
    e = _epid(root)
    pub = _published(root)
    for iso in isos:
        ov = e["overviews"][iso]
        assert ov["ai"] is False and ov["pending"] is True, (iso, ov)
        assert f"OLD-OVERVIEW-{iso}" not in pub and f"舊概況{iso}" not in pub, iso
    return e, pub


# --------------------------------------------------------------------------- corrections that must invalidate
@pytest.mark.parametrize("what,cols", [
    ("number only", lambda r: {"description": r["description"].replace(SG_OLD, SG_NEW)}),
    ("negation only", lambda r: {"description": r["description"].replace("尚無證據", "已有證據")}),
    ("title only", lambda r: {"headline": "新加坡-M痘(更正)"}),
    ("an attachment link in the text", lambda r: {"description": r["description"] + " 附件：https://www.cdc.gov.tw/File/a.pdf"}),
])
def test_same_day_correction_withdraws_the_overview_everywhere(root, conn, first, what, cols):
    p, rows = first
    r = rows[0]
    _correct(p, rows, **cols(r))                     # same id, same sent / effective time, same day
    _run()
    e, pub = _gone(root, "SG")
    assert "14 new mpox cases" not in pub and "14 new confirmed cases" not in pub   # the old English is not reused
    sg = next(it for it in e["items"] if "SG" in it["countries"] and it["date"] == r["effective"][:10]
              and it["disease_zh"] == r["alert_disease"])
    assert sg["ai"] is False                          # the new text has no translation yet: CDC's Chinese
    if what == "number only":
        assert SG_OLD not in pub and SG_NEW in pub
    # countries the notice does not name keep their overview
    assert e["overviews"]["JP"]["ai"] is True and "OLD-OVERVIEW-JP" in e["overviews"]["JP"]["en"]


def test_two_corrections_in_one_day(root, conn, first):
    p, rows = first
    rows = _correct(p, rows, description=rows[0]["description"].replace(SG_OLD, SG_NEW))
    _run()
    _gone(root, "SG")
    _stamp(conn)                                      # regenerated from the first correction
    _run()
    assert _epid(root)["overviews"]["SG"]["ai"] is True
    _correct(p, rows, description=rows[0]["description"].replace(SG_NEW, "新增16例確定病例"))
    _run()
    _, pub = _gone(root, "SG")
    assert SG_NEW not in pub and "新增16例確定病例" in pub


def test_two_versions_in_one_file_with_equal_times_pick_the_same_one_whatever_the_order(root, conn, first):
    """Two corrections of one notice published with the same sent time: the loader's choice may not depend on the
    row order of the download, or the overview would flap between runs."""
    p, rows = first
    a = dict(rows[0], description=rows[0]["description"].replace(SG_OLD, SG_NEW))
    b = dict(rows[0], description=rows[0]["description"].replace(SG_OLD, "新增16例確定病例"))
    seen = set()
    for order in ([a, b], [b, a]):
        _write(p, order + rows[1:])
        _run()
        seen.add(conn.execute("SELECT content_hash FROM epidemics WHERE description LIKE '%新加坡近期疫情升溫%'").fetchone()[0])
    assert len(seen) == 1
    _gone(root, "SG")


def test_correction_of_a_notice_shared_by_several_countries(root, conn, first):
    p, rows = first
    i = next(k for k, r in enumerate(rows) if r["ISO3166"] == "AT,CZ,HU,PL,SK")
    _correct(p, rows, i, description=rows[i]["description"] + "（更正）")
    _run()
    e, _ = _gone(root, "AT", "CZ", "HU", "PL", "SK")
    assert e["overviews"]["SG"]["ai"] is True       # untouched country


def test_withdrawn_notice_disappears_and_withdraws_the_overview(root, conn, first):
    p, rows = first
    _write(p, rows[1:])                               # CDC took the Singapore notice down
    _run()
    e, pub = _gone(root, "SG")
    assert SG_OLD not in pub and "14 new mpox cases" not in pub
    assert conn.execute("SELECT COUNT(*) FROM epidemics WHERE description LIKE '%新加坡近期疫情升溫%'").fetchone()[0] == 0


def test_a_broken_download_missing_many_notices_removes_nothing(root, conn, first):
    p, rows = first
    n = conn.execute("SELECT COUNT(*) FROM epidemics").fetchone()[0]
    _write(p, rows[:200])                             # truncated file: not 2,500 withdrawals
    _run()
    assert conn.execute("SELECT COUNT(*) FROM epidemics").fetchone()[0] == n


def test_correction_between_pending_and_import_is_not_imported(root, conn, first):
    p, rows = first
    iso = "SG"
    hashes = {iso: {"hash": gemini._overview_inputs(conn, C.window_start())[iso]["_hash"], "at": "x"}}   # `pending`
    _correct(p, rows, description=rows[0]["description"].replace(SG_OLD, SG_NEW))
    _run()                                            # CDC corrects while the routine writes the overview
    assert I.import_overviews(conn, {iso: {"zh": "新概況", "en": "New overview", "v": hashes[iso]["hash"]}}, "m", hashes) == (0, 0, [iso])
    _run()
    _gone(root, iso)


def test_degraded_with_a_key_but_failing_model_shows_no_stale_overview(root, conn, first, monkeypatch):
    p, rows = first
    _correct(p, rows, description=rows[0]["description"].replace(SG_OLD, SG_NEW))

    class Down:
        model = "m"

        def generate_json(self, *a, **k):
            raise gemini.GeminiError("503")

    monkeypatch.setenv("GEMINI_API_KEY", "dummy")
    from pipeline import load
    load.load_all(conn)
    stats = {"overviews": 0, "errors": 0, "consecutive_errors": 0}
    gemini.refresh_overviews(conn, Down(), stats)
    export.export_all(conn)
    _gone(root, "SG")


# --------------------------------------------------------------------------- changes that are not corrections
@pytest.mark.parametrize("what,cols", [
    ("white space only", lambda r: {"description": "  " + r["description"].replace("，", "， ").replace("。", "。\n") + " ",
                                    "headline": " " + r["headline"] + " "}),
    ("NFKC forms only (full-width digits)", lambda r: {"description": r["description"].replace("14", "１４")}),
])
def test_not_a_correction_keeps_the_overview_and_translation(root, conn, first, what, cols):
    p, rows = first
    _correct(p, rows, **cols(rows[0]))
    _run()
    e = _epid(root)
    assert e["overviews"]["SG"]["ai"] is True and "OLD-OVERVIEW-SG" in e["overviews"]["SG"]["en"]
    assert "14 new mpox cases" in _published(root)    # the translation is still the published English


def test_equal_timestamps_order_of_rows_does_not_change_any_fingerprint(root, conn, first):
    p, rows = first
    before = {iso: v["_hash"] for iso, v in gemini._overview_inputs(conn, C.window_start()).items()}
    shuffled = rows[:]
    random.Random(55).shuffle(shuffled)
    _write(p, shuffled)
    conn.execute("DELETE FROM epidemics")
    conn.commit()
    _run()                                            # a fresh load from the reordered file
    after = {iso: v["_hash"] for iso, v in gemini._overview_inputs(conn, C.window_start()).items()}
    assert before == after
    ovs = _epid(root)["overviews"]
    assert ovs["SG"]["ai"] is True and not [k for k, o in ovs.items() if o.get("pending")]


# --------------------------------------------------------------------------- round 5: many notices really withdrawn
def _fetched(conn, at):
    """What a successful download records (__main__.record_fetch): the time of the last successful fetch."""
    db.set_source_state(conn, "epidemics", fetched_at=at, attempted_at=at, ok=1)


def test_many_notices_really_withdrawn_are_removed_once_a_second_download_confirms(root, conn, first, capsys,
                                                                                 monkeypatch):
    """More than WITHDRAWN_MAX notices missing at once is first treated as a broken download (kept). If the NEXT
    successful download still lacks the same notices, CDC really withdrew them: they are removed and their countries'
    overviews withdrawn. Re-running on the same downloaded file (offline run, failed download) confirms nothing. Each
    step is announced in the Actions log."""
    from pipeline import load
    p, rows = first
    sg = rows[0]
    # 30 notices from the newest part of the file (Singapore's among them), inside the file's date range
    gone = rows[:30]
    _write(p, rows[30:])
    n0 = conn.execute("SELECT COUNT(*) FROM epidemics").fetchone()[0]
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    _fetched(conn, "2026-10-08T11:00:00+08:00")
    _run()
    assert conn.execute("SELECT COUNT(*) FROM epidemics").fetchone()[0] == n0          # first time: kept
    assert "::warning" in capsys.readouterr().out
    _run()                                                                               # same file again: still kept
    assert conn.execute("SELECT COUNT(*) FROM epidemics").fetchone()[0] == n0
    _fetched(conn, "2026-10-08T23:00:00+08:00")                                          # next download, same gaps
    _run()
    ids = {r[0] for r in conn.execute("SELECT id FROM epidemics")}
    assert not ids & {load.epidemic_id(r["web"], C.nfkc(r["headline"]), C.nfkc(r["effective"])) for r in gone}
    assert "::warning" in capsys.readouterr().out
    _gone(root, "SG")
    assert sg["description"] and SG_OLD not in _published(root)
    # CDC puts them back: they return (and the overview made from exactly them is current again)
    _write(p, rows)
    _fetched(conn, "2026-10-09T11:00:00+08:00")
    _run()
    assert conn.execute("SELECT COUNT(*) FROM epidemics").fetchone()[0] == n0
    assert _epid(root)["overviews"]["SG"]["ai"] is True


def test_a_broken_download_that_comes_back_whole_removes_nothing(root, conn, first):
    p, rows = first
    n0 = conn.execute("SELECT COUNT(*) FROM epidemics").fetchone()[0]
    _write(p, rows[30:])
    _fetched(conn, "2026-10-08T11:00:00+08:00")
    _run()
    _write(p, rows)                                    # the next download is whole again
    _fetched(conn, "2026-10-08T23:00:00+08:00")
    _run()
    _write(p, rows[30:])                               # a later broken one starts counting afresh
    _fetched(conn, "2026-10-09T11:00:00+08:00")
    _run()
    assert conn.execute("SELECT COUNT(*) FROM epidemics").fetchone()[0] == n0
