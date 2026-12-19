"""#62 (round 4): an advisory that CDC revokes and then restores with the SAME effective timestamp.

CDC's CSV has no version field, so the order of rows that share an `effective` comes from the downloads themselves.
Each case below is a series of scheduled downloads through the real loader (load.load_alerts) and exporter; the
level CDC's latest file states must win, deterministically, whatever the level, and every neighbour that reads the
same rows (alerts.json, alerts-report, the warnings.json "changes" list) must agree."""
import csv
import json

import pytest

from pipeline import common as C
from pipeline import db, export, load, mofa

SEV = {1: "第一級:注意(Watch)", 2: "第二級:警示(Alert)", 3: "第三級:警告(Warning)", 0: "解除"}
T = "2025-03-05T00:00:00+08:00"


def _csv(path, rows):
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=C.ALERT_COLUMNS)
        w.writeheader()
        for iso, level, eff in rows:
            w.writerow({"source": "CDC", "effective": eff, "senderName": "疾病管制署", "instruction": "", "web": "",
                        "alert_title": "國際間旅遊疫情建議", "severity_level": SEV[level], "alert_disease": "M痘",
                        "areaDesc": iso, "areaDesc_EN": iso, "circle": "", "ISO3166": iso, "areaDetail": "",
                        "ISO3166_2": ""})


class Feed:
    """Successive CDC downloads, one day apart, each loaded like a scheduled run."""

    def __init__(self, conn, tmp_path, monkeypatch):
        self.conn, self.f, self.mp, self.day = conn, tmp_path / "TCDCTravelAlertAll.csv", monkeypatch, 0

    def load(self, *rows):
        self.day += 1
        self.mp.setenv("SAFETRAVEL_NOW", f"2026-10-{self.day:02d}T09:15:00+08:00")
        _csv(self.f, rows)
        load.load_alerts(self.conn, self.f)
        return self

    def level(self, iso="DE"):
        lv = {a["iso"]: a["level"] for a in export.latest_alerts(self.conn)}
        return lv.get(iso)

    def report(self, iso="DE"):
        return next(r for r in export.alerts_report(self.conn) if r["iso"] == iso)


@pytest.fixture
def feed(conn, tmp_path, monkeypatch):
    return Feed(conn, tmp_path, monkeypatch)


# --------------------------------------------------------------- the reviewer's case and its mirror image
def test_revoke_then_restore_by_withdrawing_the_lift(feed):
    """confirm L2 @t; revoke (解除 @t, same timestamp); restore: CDC's file lists L2 @t again and no longer the lift."""
    assert feed.load(("DE", 2, T)).level() == 2
    assert feed.load(("DE", 0, T), ("DE", 2, T)).level() == 0
    assert feed.load(("DE", 2, T)).level() == 2
    rep = feed.report()
    # the withdrawn lift no longer decides at all (#56): only the L2 row is live; the lift stays visible in the report
    assert rep["basis"] == "only_row" and rep["ambiguous"] is False and len(rep["withdrawn"]) == 1


def test_revoke_then_restore_by_printing_the_level_again(feed):
    """restore printed as a new L2 line on top while the lift and the original L2 line stay in the file."""
    feed.load(("DE", 2, T))
    assert feed.load(("DE", 0, T), ("DE", 2, T)).level() == 0
    assert feed.load(("DE", 2, T), ("DE", 0, T), ("DE", 2, T)).level() == 2
    assert feed.report()["basis"] == "same_effective_later_download"


def test_restore_then_revoke_again(feed):
    """[confirm, restore, revoke] at one timestamp: the last state CDC published wins each time."""
    feed.load(("DE", 2, T))
    assert feed.load(("DE", 0, T), ("DE", 2, T)).level() == 0
    assert feed.load(("DE", 2, T)).level() == 2
    assert feed.load(("DE", 0, T), ("DE", 2, T)).level() == 0   # the lift comes back: it is newer again
    assert feed.report()["basis"] == "same_effective_later_download"


def test_unchanged_file_keeps_the_judgement_and_the_database(feed, conn):
    feed.load(("DE", 2, T))
    feed.load(("DE", 0, T), ("DE", 2, T))
    feed.load(("DE", 2, T))
    dump = list(conn.iterdump())
    feed.load(("DE", 2, T))       # the same file again (a failed fetch reuses it, or an offline run)
    feed.load(("DE", 2, T))
    assert feed.level() == 2
    assert list(conn.iterdump()) == dump, "loading the same file again must not change the database (idempotent)"


def test_one_download_follows_csv_order_and_flags_a_conflict(feed):
    """Within one file CDC lists newer rows first; a same-timestamp pair with different levels is reported as
    ambiguous (only the CSV order decides)."""
    feed.load(("DE", 2, T), ("DE", 0, T), ("FR", 0, T), ("FR", 1, T))
    assert (feed.level("DE"), feed.level("FR")) == (2, 0)
    assert feed.report("DE")["ambiguous"] is True and feed.report("DE")["basis"] == "same_effective_csv_order_conflict"


def test_same_day_date_only_stamps(feed):
    """A date-only stamp and a timed stamp of the same Taipei day carry no usable order between them: they tie, and
    the downloads decide (not the hour CDC happened to print on one of them)."""
    feed.load(("DE", 2, "2025-03-05"))
    assert feed.load(("DE", 0, "2025-03-05T10:00:00+08:00"), ("DE", 2, "2025-03-05")).level() == 0
    assert feed.load(("DE", 2, "2025-03-05"), ("DE", 0, "2025-03-05T10:00:00+08:00"), ("DE", 2, "2025-03-05")).level() == 2
    rep = feed.report()
    assert rep["date_only_tie"] is True and rep["basis"] == "same_effective_later_download"
    # date-only and midnight with an offset are the same instant
    feed.load(("ES", 2, "2025-03-05T00:00:00+08:00"))
    assert feed.load(("ES", 0, "2025-03-05"), ("ES", 2, "2025-03-05T00:00:00+08:00")).level("ES") == 0


def test_alerts_json_and_change_list_agree_with_the_resolution(feed, conn, tmp_path):
    feed.load(("DE", 2, T))
    feed.load(("DE", 0, T), ("DE", 2, T))
    feed.load(("DE", 2, T))
    out = tmp_path / "out"
    out.mkdir()
    export.export_all(conn, out)
    a = json.loads((out / "alerts.json").read_text(encoding="utf-8"))
    assert [x["level"] for x in a["countries"]["DE"]["alerts"]] == [2]
    from datetime import date
    ch = [c for c in mofa.cdc_changes(conn, date(2025, 1, 1)) if c["iso"] == "DE"]
    assert ch and ch[0]["to"] == 2, ch   # the newest change ends at the level in force, never at the lift


def test_legacy_rows_keep_the_round3_order(conn):
    """Rows stored before downloads were tracked (no load history): a lift first seen in a later download still wins."""
    for lvl, seen in ((2, "2026-10-01T12:00:00+08:00"), (0, "2026-10-02T12:00:00+08:00")):
        conn.execute("INSERT INTO alerts_raw(content_hash,source,effective,severity_level,alert_disease,areaDesc,"
                     "areaDesc_EN,ISO3166,areaDetail,ISO3166_2,first_seen) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                     (C.sha1(str(lvl)), "CDC", T, SEV[lvl], "M痘", "DE", "DE", "DE", "", "", seen))
    assert {a["iso"]: a["level"] for a in export.latest_alerts(conn)}["DE"] == 0


def test_first_load_after_upgrade_keeps_known_order(feed, conn):
    """The first load with download tracking must not reshuffle rows already in the database."""
    for lvl, seen in ((2, "2026-09-01T12:00:00+08:00"), (0, "2026-09-02T12:00:00+08:00")):
        conn.execute("INSERT INTO alerts_raw(content_hash,source,effective,senderName,instruction,web,alert_title,"
                     "severity_level,alert_disease,areaDesc,areaDesc_EN,circle,ISO3166,areaDetail,ISO3166_2,first_seen)"
                     " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                     (C.sha1("CDC", T, "疾病管制署", "", "", "國際間旅遊疫情建議", SEV[lvl], "M痘", "DE", "DE", "", "DE",
                             "", ""), "CDC", T, "疾病管制署", "", "", "國際間旅遊疫情建議", SEV[lvl], "M痘", "DE", "DE",
                      "", "DE", "", "", seen))
    conn.commit()
    assert feed.level() == 0
    assert feed.load(("DE", 2, T), ("DE", 0, T)).level() == 0   # both still listed, nothing new: unchanged


def test_validate_flags_ambiguous_order(feed, conn):
    from pipeline import validate
    feed.load(("DE", 2, T), ("DE", 0, T), ("FR", 2, T))
    w = validate.alert_order_warnings(conn)
    assert len(w) == 1 and "M痘 DE" in w[0] and "level 2" in w[0] and "csv_order_conflict" in w[0]
    feed.load(("DE", 0, T), ("FR", 2, T))         # the next file settles it: the 解除 is the only listed row
    assert validate.alert_order_warnings(conn) == [] and feed.level() == 0
