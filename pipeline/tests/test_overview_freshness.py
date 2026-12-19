"""#55: an AI country overview is published only while it was made from exactly what the model would receive now;
otherwise the export shows the "being updated" fallback with the confirmed CDC notices."""
import json

import pytest

from pipeline import common as C
from pipeline import db, export, gemini, validate
from pipeline import import_translations as I


def _inp(conn, iso):
    return gemini._overview_inputs(conn, C.window_start())[iso]


def _country(conn, n=3):
    """An ISO with at least n notices (each naming only that country) and its newest row."""
    rows = export.rows_by_country(export.epidemic_rows(conn, C.window_start()))
    iso = next(k for k, v in sorted(rows.items()) if len(v) >= n and len(v) <= 70)
    return iso, rows[iso]


def _stamp(conn, iso):
    """Store an AI overview made from the current payload (what the Gemini job does)."""
    v = _inp(conn, iso)
    db.put_overview(conn, iso, v["_hash"], "舊概況：累計5例，無死亡", "Old overview: 5 cases, no deaths", v["notice_count"], "m")
    return v


def _ov(conn, iso):
    return export.build_epidemics(conn, "x", export.Names(conn))["overviews"][iso]


def _current(conn, iso):
    return _ov(conn, iso).get("ai") is True


def _set(conn, rid, **cols):
    sets = ", ".join(f"{k}=?" for k in cols)
    conn.execute(f"UPDATE epidemics SET {sets} WHERE id=?", (*cols.values(), rid))
    conn.commit()


@pytest.mark.parametrize("change", [
    lambda d: d.replace("例", "例（更正為12例）", 1) if "例" in d else d + "累計12例。",   # a number
    lambda d: "無" + d,                                                                     # a negation
    lambda d: d + "另有1例死亡。",                                                          # past the first sentence
])
def test_same_id_correction_withholds_the_overview(loaded, change):
    iso, rs = _country(loaded)
    _stamp(loaded, iso)
    assert _current(loaded, iso)
    r = rs[0]
    desc = change(r["description"] or "")
    _set(loaded, r["id"], description=desc, content_hash=C.sha1(r["headline"], desc))
    ov = _ov(loaded, iso)
    assert ov["ai"] is False and ov["pending"] is True and "Old overview" not in ov["en"] and "舊概況" not in ov["zh"]
    assert iso in {p["iso"] for p in gemini.overviews_pending(loaded, C.window_start())}


def test_notice_added_or_removed_withholds_the_overview(loaded):
    iso, rs = _country(loaded)
    _stamp(loaded, iso)
    row = dict(rs[0])
    row.update(id="NEW1", content_hash="newhash", row_hash="r", effective="2026-10-08T09:00:00+08:00")
    cols = list(row)
    loaded.execute(f"INSERT INTO epidemics({','.join(cols)}) VALUES({','.join('?' * len(cols))})", list(row.values()))
    assert not _current(loaded, iso)
    loaded.execute("DELETE FROM epidemics WHERE id='NEW1'")
    assert _current(loaded, iso)                       # back to exactly what the model saw
    loaded.execute("DELETE FROM epidemics WHERE id=?", (rs[-1]["id"],))
    assert not _current(loaded, iso)


def test_notice_ageing_out_of_the_two_year_window_withholds_the_overview(loaded, monkeypatch):
    iso, rs = _country(loaded)
    _stamp(loaded, iso)
    oldest = export._ts(rs[-1]["effective"]).date()
    # the day before the oldest notice leaves the window: still current; the day it leaves: withheld
    monkeypatch.setenv("SAFETRAVEL_NOW", f"{oldest.replace(year=oldest.year + 2).isoformat()}T12:00:00+08:00")
    before = export.rows_by_country(export.epidemic_rows(loaded, C.window_start()))[iso]
    assert len(before) == len(rs)
    loaded.execute("DELETE FROM overviews")
    _stamp(loaded, iso)
    nxt = oldest.toordinal() + 1
    from datetime import date
    d = date.fromordinal(nxt)
    monkeypatch.setenv("SAFETRAVEL_NOW", f"{d.replace(year=d.year + 2).isoformat()}T12:00:00+08:00")
    after = export.rows_by_country(export.epidemic_rows(loaded, C.window_start())).get(iso, [])
    assert len(after) < len(rs)
    assert not _current(loaded, iso)


def test_date_or_disease_relabelled_under_the_same_text_withholds_the_overview(loaded):
    """The model receives each notice's date and disease: CDC changing either (same id, same text) is a new input."""
    iso, rs = _country(loaded)
    _stamp(loaded, iso)
    _set(loaded, rs[1]["id"], disease="測試疾病")
    assert not _current(loaded, iso)
    _set(loaded, rs[1]["id"], disease=rs[1]["disease"])
    assert _current(loaded, iso)
    _set(loaded, rs[1]["id"], effective="2026-10-07T08:00:00+08:00")
    assert not _current(loaded, iso)


def test_translation_revision_of_what_the_model_reads(loaded):
    iso, rs = _country(loaded)
    h = rs[0]["content_hash"]
    db.put_translation(loaded, h, headline_en="H", summary_zh="累計5例", summary_en="5 cases", description_en="D", model="m")
    _stamp(loaded, iso)
    db.put_translation(loaded, h, headline_en="H", summary_zh="累計5例，1例死亡", summary_en="5 cases", description_en="D",
                       model="fix")
    assert not _current(loaded, iso)
    _stamp(loaded, iso)
    # English the model never receives: the input is unchanged, no regeneration
    db.put_translation(loaded, h, headline_en="H2", summary_zh="累計5例，1例死亡", summary_en="5 cases, 1 death",
                       description_en="D2", model="fix2")
    assert _current(loaded, iso)
    assert iso not in {p["iso"] for p in gemini.overviews_pending(loaded, C.window_start())}


def test_fingerprint_is_exactly_the_payload_plus_cdc_versions(loaded):
    iso, rs = _country(loaded)
    trans = db.get_translations(loaded)
    v = _inp(loaded, iso)
    sent = {k: x for k, x in v.items() if not k.startswith("_")}
    assert sent == export.overview_payload(iso, rs, trans)
    assert v["_hash"] == export.overview_fingerprint(rs, trans, iso)
    # a field the model does not receive (the CDC page link) does not change it
    _set(loaded, rs[0]["id"], url="https://www.cdc.gov.tw/other")
    assert _inp(loaded, iso)["_hash"] == v["_hash"]
    # the country names it receives do
    geo = json.loads((C.web_data() / "countries.json").read_text(encoding="utf-8"))
    geo[iso] = dict(geo.get(iso, {}), zh="改名")
    assert export.overview_fingerprint(rs, trans, iso, geo) != v["_hash"]


def test_update_during_gemini_generation_is_not_stamped_current(loaded):
    """CDC corrects a notice while the model is writing: the overview is stored with the fingerprint of what the
    model was given, so the export withholds it and the next run regenerates it."""
    iso, rs = _country(loaded)
    loaded.execute("DELETE FROM overviews")

    class Racing:
        model = "m"
        calls = 0

        def generate_json(self, system, user, schema):
            self.calls += 1
            payload = json.loads(user)
            r = rs[0]
            desc = (r["description"] or "") + "（更正：累計12例）"
            _set(loaded, r["id"], description=desc, content_hash=C.sha1(r["headline"], desc))
            return [{"iso": p["iso"], "zh": "概況", "en": "Overview"} for p in payload]

    v = _inp(loaded, iso)
    stats = {"overviews": 0, "errors": 0, "consecutive_errors": 0}
    gemini._overview_batch(loaded, Racing(), [v], stats)
    assert stats["overviews"] == 1
    stored = loaded.execute("SELECT items_hash FROM overviews WHERE iso=?", (iso,)).fetchone()[0]
    assert stored == v["_hash"]
    assert not _current(loaded, iso) and _ov(loaded, iso)["pending"] is True


def test_update_during_routine_generation_is_not_imported(loaded):
    iso, rs = _country(loaded)
    loaded.execute("DELETE FROM overviews")
    v = _inp(loaded, iso)
    hashes = {iso: {"hash": v["_hash"], "at": C.iso_ts()}}
    r = rs[0]
    desc = (r["description"] or "") + "無死亡"
    _set(loaded, r["id"], description=desc, content_hash=C.sha1(r["headline"], desc))   # while being written
    assert I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview"}}, "m", hashes) == (0, 0, [iso])
    assert loaded.execute("SELECT COUNT(*) FROM overviews").fetchone()[0] == 0


def test_import_never_stamps_with_the_import_time_version(loaded):
    """Even a change that would not alter the overview's wording (a first translation arriving after pending) is not
    papered over: the stored fingerprint is always the one pending recorded, never recomputed at import."""
    iso, rs = _country(loaded)
    loaded.execute("DELETE FROM overviews")
    v = _inp(loaded, iso)
    hashes = {iso: {"hash": v["_hash"], "at": C.iso_ts()}}
    assert I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview"}}, "m", hashes)[0] == 1
    stored = loaded.execute("SELECT items_hash FROM overviews WHERE iso=?", (iso,)).fetchone()[0]
    assert stored == v["_hash"]
    loaded.execute("DELETE FROM overviews")
    db.put_translation(loaded, rs[0]["content_hash"], headline_en="H", summary_zh="新摘要", summary_en="S",
                       description_en="D", model="m")
    assert I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview"}}, "m", hashes) == (0, 0, [iso])


def test_import_cli_requires_the_pending_hashes(loaded, root, tmp_path, monkeypatch, capsys):
    import sys
    iso, _ = _country(loaded)
    loaded.commit()
    f = tmp_path / "overviews" / "out" / "all.json"
    f.parent.mkdir(parents=True)
    f.write_text(json.dumps({iso: {"zh": "概況", "en": "Overview"}}), encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["x", "overviews", str(f), "--db", str(root / "data" / "safetravel.db")])
    with pytest.raises(SystemExit) as e:
        I.main()
    assert e.value.code == 1 and "nothing imported" in capsys.readouterr().out


def test_pending_only_overviews_writes_inputs_and_hashes(loaded, tmp_path, monkeypatch):
    from pipeline import pending
    monkeypatch.setattr(db, "connect", lambda *a, **k: loaded)
    (tmp_path / "overviews" / "in").mkdir(parents=True)
    (tmp_path / "overviews" / "in" / "countries_99.json").write_text("[]", encoding="utf-8")  # stale file
    assert pending.main(["--out", str(tmp_path), "--only", "overviews"]) == 0
    h = json.loads((tmp_path / "overviews" / "hashes.json").read_text(encoding="utf-8"))
    files = sorted((tmp_path / "overviews" / "in").glob("*.json"))
    assert h and all(v["hash"].startswith("v3:") for v in h.values())
    assert "countries_99.json" not in [p.name for p in files]
    assert not (tmp_path / "translations").exists()
    sent = [x for p in files for x in json.loads(p.read_text(encoding="utf-8"))]
    assert {x["iso"] for x in sent} == set(h) and all("_hash" not in x for x in sent)


def test_older_fingerprints_yield_once_a_notice_row_changes(loaded):
    iso, rs = _country(loaded)
    trans = db.get_translations(loaded)
    db.put_overview(loaded, iso, export.overview_fingerprint_v2(rs, trans), "概況", "Overview", len(rs), "m")
    assert _current(loaded, iso)                     # v2 still matching: no mass regeneration after the upgrade
    _set(loaded, rs[0]["id"], updated_at="2026-10-09")  # load.py on a later day: the row changed (date, disease...)
    assert not _current(loaded, iso)


def test_export_end_to_end_pending_overview_lists_the_cdc_notices(loaded, tmp_path):
    iso, rs = _country(loaded)
    _stamp(loaded, iso)
    r = rs[0]
    desc = (r["description"] or "") + "（更正：累計12例）"
    _set(loaded, r["id"], description=desc, content_hash=C.sha1(r["headline"], desc))
    out = tmp_path / "out"
    out.mkdir()
    export.export_all(loaded, out)
    e = json.loads((out / "epidemics.json").read_text(encoding="utf-8"))
    ov = e["overviews"][iso]
    assert ov["pending"] is True and ov["ai"] is False and ov["items"] == len(rs)
    assert ov["zh"].startswith("AI 概況更新中") and ov["en"].startswith("AI overview being updated")
    assert "Old overview" not in json.dumps(e, ensure_ascii=False)
    # the confirmed CDC notices of the country (incl. the corrected one) are published beside it
    mine = [it for it in e["items"] if iso in it["countries"]]
    assert len(mine) == len(rs) and any(it["id"] == r["id"] for it in mine)
    v = validate.V()
    validate.check_epidemics(v, e, json.loads((out / "alerts.json").read_text(encoding="utf-8")))
    assert v.errors == []
