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
    assert I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview", "v": hashes[iso]["hash"]}}, "m", hashes) == (0, 0, [iso])
    assert loaded.execute("SELECT COUNT(*) FROM overviews").fetchone()[0] == 0


def test_import_never_stamps_with_the_import_time_version(loaded):
    """Even a change that would not alter the overview's wording (a first translation arriving after pending) is not
    papered over: the stored fingerprint is always the one pending recorded, never recomputed at import."""
    iso, rs = _country(loaded)
    loaded.execute("DELETE FROM overviews")
    v = _inp(loaded, iso)
    hashes = {iso: {"hash": v["_hash"], "at": C.iso_ts()}}
    assert I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview", "v": hashes[iso]["hash"]}}, "m", hashes)[0] == 1
    stored = loaded.execute("SELECT items_hash FROM overviews WHERE iso=?", (iso,)).fetchone()[0]
    assert stored == v["_hash"]
    loaded.execute("DELETE FROM overviews")
    db.put_translation(loaded, rs[0]["content_hash"], headline_en="H", summary_zh="新摘要", summary_en="S",
                       description_en="D", model="m")
    assert I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview", "v": hashes[iso]["hash"]}}, "m", hashes) == (0, 0, [iso])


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


# ----------------------------------------------------------------------------------------------- round 5 (#55)
def _pending_dir(loaded, tmp_path, monkeypatch):
    """`python -m pipeline pending --out DIR --only overviews` -> {iso: input entry as the translator reads it}."""
    from pipeline import pending
    monkeypatch.setattr(db, "connect", lambda *a, **k: loaded)
    assert pending.main(["--out", str(tmp_path), "--only", "overviews"]) == 0
    return {x["iso"]: x for p in sorted((tmp_path / "overviews" / "in").glob("*.json"))
            for x in json.loads(p.read_text(encoding="utf-8"))}


def _import_cli(loaded, tmp_path, monkeypatch, data, capsys):
    import sys
    f = tmp_path / "overviews" / "out" / "all.json"
    f.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    loaded.commit()
    monkeypatch.setattr(sys, "argv", ["x", "overviews", str(f), "--db", str(C.ROOT / "data" / "safetravel.db")])
    I.main()
    return capsys.readouterr().out


def test_stale_output_is_not_stamped_by_a_later_pending_run(loaded, tmp_path, monkeypatch, capsys):
    """The routine writes overviews from one `pending`, then `pending --only overviews` runs again (the documented
    rebase retry, or simply a second run) after CDC corrected a notice: hashes.json now holds the CURRENT fingerprint.
    The overview written from the old input must still be refused: an output carries the version of the input it was
    written from ("v"), never the version that is current at import time."""
    iso, rs = _country(loaded)
    loaded.execute("DELETE FROM overviews")
    inp = _pending_dir(loaded, tmp_path, monkeypatch)[iso]
    old = {iso: {"zh": "舊概況：累計5例", "en": "Old overview: 5 cases", "v": inp.get("v")}}
    r = rs[0]
    desc = (r["description"] or "") + "（更正：累計12例）"
    _set(loaded, r["id"], description=desc, content_hash=C.sha1(r["headline"], desc))
    new_inp = _pending_dir(loaded, tmp_path, monkeypatch)[iso]          # hashes.json rewritten: current again
    out = _import_cli(loaded, tmp_path, monkeypatch, old, capsys)
    assert loaded.execute("SELECT COUNT(*) FROM overviews").fetchone()[0] == 0, out
    assert iso in out and not _current(loaded, iso)
    # written from the new input (its "v" copied): imported
    out = _import_cli(loaded, tmp_path, monkeypatch, {iso: {"zh": "新概況", "en": "New overview", "v": new_inp["v"]}},
                      capsys)
    assert _current(loaded, iso), out
    # an output that does not say which input it was written from cannot be verified: refused
    loaded.execute("DELETE FROM overviews")
    out = _import_cli(loaded, tmp_path, monkeypatch, {iso: {"zh": "新概況", "en": "New overview"}}, capsys)
    assert loaded.execute("SELECT COUNT(*) FROM overviews").fetchone()[0] == 0 and iso in out


def test_input_files_carry_their_version_and_hashes_agree(loaded, tmp_path, monkeypatch):
    sent = _pending_dir(loaded, tmp_path, monkeypatch)
    h = json.loads((tmp_path / "overviews" / "hashes.json").read_text(encoding="utf-8"))
    assert sent and all(x["v"] == h[iso]["hash"] for iso, x in sent.items())
    # the version is not part of what the overview is about: the payload / fingerprint are unchanged by it
    iso = next(iter(sent))
    assert {k: v for k, v in sent[iso].items() if k != "v"} == {k: v for k, v in _inp(loaded, iso).items()
                                                                 if not k.startswith("_")}


def test_the_same_output_imported_again_on_a_later_day_changes_nothing(loaded, monkeypatch):
    """Importing the same out/ twice is idempotent: the overview keeps the date of the data it was written from
    (pending's "at"), not the day of the latest import."""
    iso, rs = _country(loaded)
    loaded.execute("DELETE FROM overviews")
    v = _inp(loaded, iso)
    hashes = {iso: {"hash": v["_hash"], "at": "2026-10-08T12:00:00+08:00"}}
    data = {iso: {"zh": "概況", "en": "Overview", "v": v["_hash"]}}
    assert I.import_overviews(loaded, data, "m", hashes)[0] == 1
    before = tuple(loaded.execute("SELECT * FROM overviews WHERE iso=?", (iso,)).fetchone())
    monkeypatch.setenv("SAFETRAVEL_NOW", "2026-10-11T09:00:00+08:00")
    I.import_overviews(loaded, data, "m", hashes)
    assert tuple(loaded.execute("SELECT * FROM overviews WHERE iso=?", (iso,)).fetchone()) == before
    assert before[-1] == "2026-10-08"


@pytest.mark.parametrize("form", ["v1", "v2"])
def test_overviews_with_an_older_fingerprint_are_never_current(loaded, form):
    """Older fingerprints ("v2:", and the first id + content_hash form) do not record what the model was given (the
    dates, diseases, Chinese summaries, country names, the count): a summary revised later on the overview's own day,
    or a translation held back by the fact check, went unnoticed. Such an overview is not shown as current; the
    country is offered for a new overview."""
    iso, rs = _country(loaded)
    trans = db.get_translations(loaded)
    h = export.overview_hash(rs) if form == "v1" else export.overview_fingerprint_v2(rs, trans)
    db.put_overview(loaded, iso, h, "舊式概況：累計5例", "Legacy overview: 5 cases", len(rs), "m")
    # the day of the overview, later: CDC relabels a notice's date (same text) -- the model saw the old date
    _set(loaded, rs[1]["id"], effective="2026-10-07T08:00:00+08:00", updated_at="2026-10-08")
    assert not _current(loaded, iso)
    assert iso in {p["iso"] for p in gemini.overviews_pending(loaded, C.window_start())}
    ov = _ov(loaded, iso)
    assert ov["pending"] is True and "Legacy overview" not in ov["en"]


def test_translation_held_or_accepted_after_review_follows_what_the_model_read(loaded, monkeypatch):
    """A translation that becomes held (the overview payload falls back to CDC's own first sentence) changes the
    input; accepted again after review, the input is again exactly what the model read."""
    monkeypatch.undo()   # the real fact check (conftest switches it off for placeholder texts)
    monkeypatch.setenv("SAFETRAVEL_NOW", "2026-10-08T12:00:00+08:00")
    iso, rs = _country(loaded)
    h = rs[0]["content_hash"]
    db.put_translation(loaded, h, headline_en="H", summary_zh="累計999例", summary_en="999 cases", description_en="D",
                       model="m")
    t = db.get_translations(loaded)[h]
    assert h in export.held_translations(loaded)              # 999 is not in the notice
    db.put_review(loaded, "digest", h, export.translation_text_hash(t), "QA")
    assert h not in export.held_translations(loaded)
    _stamp(loaded, iso)                                        # written from the accepted summary
    assert export.overview_current(loaded.execute("SELECT * FROM overviews WHERE iso=?", (iso,)).fetchone(),
                                   rs, export.published_translations(loaded), iso)
    loaded.execute("DELETE FROM translation_reviews")
    loaded.commit()
    assert not export.overview_current(loaded.execute("SELECT * FROM overviews WHERE iso=?", (iso,)).fetchone(),
                                       rs, export.published_translations(loaded), iso)
    db.put_review(loaded, "digest", h, export.translation_text_hash(t), "QA")
    assert export.overview_current(loaded.execute("SELECT * FROM overviews WHERE iso=?", (iso,)).fetchone(),
                                   rs, export.published_translations(loaded), iso)


def test_count_beside_a_published_overview_is_the_count_the_model_was_given(loaded, tmp_path):
    for iso, v in gemini._overview_inputs(loaded, C.window_start()).items():
        db.put_overview(loaded, iso, v["_hash"], "概況", "Overview", v["notice_count"], "m")
    iso, rs = _country(loaded)
    loaded.execute("DELETE FROM epidemics WHERE id=?", (rs[-1]["id"],))     # one notice withdrawn
    out = tmp_path / "o"
    out.mkdir()
    export.export_all(loaded, out)
    e = json.loads((out / "epidemics.json").read_text(encoding="utf-8"))
    stored = {r["iso"]: r["items"] for r in loaded.execute("SELECT iso, items FROM overviews")}
    for k, ov in e["overviews"].items():
        n = sum(1 for it in e["items"] if k in it["countries"])
        assert ov["items"] == n
        if ov["ai"]:
            assert stored[k] == n, k
    assert e["overviews"][iso]["ai"] is False and e["overviews"][iso]["items"] == len(rs) - 1
