"""CDC source state in meta.json (#56), overview fingerprints (#55), advisory resolution (#62), translation number
checks (#53)."""
import json

import pytest

from pipeline import common as C
from pipeline import db, export, gemini, validate
from pipeline import import_translations as I


# ------------------------------------------------------------------ #56 meta.json sources.alerts / epidemics
def _meta(conn):
    alerts = {"countries": {}}
    return export.build_meta(conn, "2026-10-08T12:00:00+08:00", alerts, {"items": []}, {})


def test_meta_cdc_source_ok(conn):
    db.set_source_state(conn, "alerts", url=C.ALERTS_URL, fetched_at="2026-10-08T09:00:00+08:00", rows=10, ok=1, reason=None)
    db.set_source_state(conn, "epidemics", url=C.EPID_URL, fetched_at="2026-10-08T09:01:00+08:00", rows=5, ok=1, reason=None)
    s = _meta(conn)["sources"]
    assert s["alerts"] == {"url": C.ALERTS_URL, "fetched_at": "2026-10-08T09:00:00+08:00", "attempted_at": None, "rows": 10,
                           "ok": True, "degraded": False}
    assert s["epidemics"]["ok"] is True and "reason" not in s["epidemics"]


def test_meta_cdc_source_failed_keeps_last_success(conn):
    db.set_source_state(conn, "alerts", url=C.ALERTS_URL, fetched_at="2026-10-05T09:00:00+08:00", rows=10, ok=1, reason=None)
    # what __main__.do_fetch writes on a failed download: fetched_at is left alone
    db.set_source_state(conn, "alerts", url=C.ALERTS_URL, ok=0, reason="HTTP 503")
    a = _meta(conn)["sources"]["alerts"]
    assert a["ok"] is False and a["reason"] == "HTTP 503"
    assert a["fetched_at"] == "2026-10-05T09:00:00+08:00"  # not the export time


def test_meta_cdc_source_never_fetched(conn):
    s = _meta(conn)["sources"]
    for k in ("alerts", "epidemics"):  # no download on record: not "ok", and the time stays unknown (#56)
        assert s[k]["fetched_at"] is None and s[k]["ok"] is False and s[k]["error"] == "never_fetched" and s[k]["degraded"]
    db.set_source_state(conn, "epidemics", url=C.EPID_URL, ok=0, reason="timeout", attempted_at="2026-10-08T11:00:00+08:00")
    e = _meta(conn)["sources"]["epidemics"]
    assert e == {"url": C.EPID_URL, "fetched_at": None, "attempted_at": "2026-10-08T11:00:00+08:00", "rows": 0, "ok": False,
                 "error": "download_failed", "reason": "timeout", "degraded": True}


def test_validate_meta_cdc_source():
    base = {"generated_at": "2026-10-08T12:00:00+08:00", "model": "m",
            "sources": {"alerts": {"url": "u", "fetched_at": None, "rows": 0, "ok": False, "reason": "x"},
                        "epidemics": {"url": "u", "fetched_at": "2026-10-08T09:00:00+08:00", "rows": 1, "ok": True},
                        "flights": {"url": "u", "fetched_at": "2026-10-08T09:00:00+08:00", "date": "2026-10-08", "ok": True}},
            "counts": {k: 0 for k in ("countries_with_alerts", "level3", "level2", "level1", "epidemic_items", "ai_translated")}}
    v = validate.V()
    validate.check_meta(v, base)
    assert v.errors == []
    del base["sources"]["alerts"]["reason"]
    v = validate.V()
    validate.check_meta(v, base)
    assert any("alerts.ok=false requires a reason" in e for e in v.errors)


# ------------------------------------------------------------------ #55 overview fingerprint
def test_overview_hash_changes_with_content_under_same_id(loaded):
    start = C.window_start()
    inp = gemini._overview_inputs(loaded, start)
    iso, v = next((k, x) for k, x in inp.items())
    db.put_overview(loaded, iso, v["_hash"], "概況", "Overview", v["notice_count"], "m")
    assert iso not in {p["iso"] for p in gemini.overviews_pending(loaded, start)}
    # CDC corrects a number in one of the country's digests, same epidemicId
    row = loaded.execute("SELECT id, description FROM epidemics WHERE isos LIKE ? ORDER BY effective DESC LIMIT 1",
                         (f"%{iso}%",)).fetchone()
    desc = row["description"] + "（更正：累計12例）"
    loaded.execute("UPDATE epidemics SET description=?, content_hash=? WHERE id=?",
                   (desc, C.sha1("x", desc), row["id"]))
    assert iso in {p["iso"] for p in gemini.overviews_pending(loaded, start)}


def test_import_overviews_uses_the_same_fingerprint(loaded):
    start = C.window_start()
    inp = gemini._overview_inputs(loaded, start)
    iso = next(iter(inp))
    # without pending's hashes.json nothing can be verified: nothing is imported (#55)
    assert I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview"}}, "m") == (0, 0, [iso])
    hashes = {iso: {"hash": inp[iso]["_hash"], "at": C.iso_ts()}}
    ok, skipped, changed = I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview", "v": hashes[iso]["hash"]}}, "m", hashes)
    assert ok == 1 and skipped == 0 and changed == []
    stored = loaded.execute("SELECT items_hash FROM overviews WHERE iso=?", (iso,)).fetchone()[0]
    assert stored == inp[iso]["_hash"] and stored.startswith("v3:")
    assert iso not in {p["iso"] for p in gemini.overviews_pending(loaded, start)}


def _ov_setup(conn):
    """A country with a current AI overview; returns (iso, its newest row)."""
    start = C.window_start()
    inp = gemini._overview_inputs(conn, start)
    iso, v = next((k, x) for k, x in inp.items() if x["notice_count"] >= 2)
    db.put_overview(conn, iso, v["_hash"], "舊概況：累計5例", "Old overview: 5 cases", v["notice_count"], "m")
    row = conn.execute("SELECT * FROM epidemics WHERE isos LIKE ? AND is_global=0 ORDER BY effective DESC LIMIT 1",
                       (f"%{iso}%",)).fetchone()
    return iso, row


def _ov(conn, iso):
    return export.build_epidemics(conn, "x", export.Names(conn))["overviews"][iso]


def _correct(conn, row, extra="（更正：累計12例）"):
    desc = (row["description"] or "") + extra
    conn.execute("UPDATE epidemics SET description=?, content_hash=? WHERE id=?", (desc, C.sha1(row["headline"], desc), row["id"]))
    conn.commit()


def test_export_withholds_an_overview_after_a_same_id_correction(loaded):
    iso, row = _ov_setup(loaded)
    ov = _ov(loaded, iso)
    assert ov["ai"] is True and ov["en"] == "Old overview: 5 cases" and "pending" not in ov
    _correct(loaded, row)
    ov = _ov(loaded, iso)
    # the old AI text is not published beside the corrected notice; the CDC notices stand in, marked as updating
    assert ov["ai"] is False and ov["pending"] is True
    assert "Old overview" not in ov["en"] and "舊概況" not in ov["zh"]
    assert ov["zh"].startswith("AI 概況更新中") and "CDC notices below" in ov["en"]
    assert iso in {p["iso"] for p in gemini.overviews_pending(loaded, C.window_start())}
    v = validate.V()
    validate.check_epidemics(v, export.split_epidemics(export.build_epidemics(loaded, "2026-10-08T12:00:00+08:00",
                                                                                export.Names(loaded)))[0], {})
    assert not [e for e in v.errors if "overviews" in e], v.errors


def test_export_withholds_an_overview_after_a_translation_only_correction(loaded):
    start = C.window_start()
    row = loaded.execute("SELECT * FROM epidemics WHERE isos != '' AND is_global=0 ORDER BY effective DESC LIMIT 1").fetchone()
    db.put_translation(loaded, row["content_hash"], headline_en="H", summary_zh="累計5例", summary_en="5 cases",
                       description_en="5 cases.", model="m")
    iso = row["isos"].split(",")[0]
    v = gemini._overview_inputs(loaded, start)[iso]
    db.put_overview(loaded, iso, v["_hash"], "概況", "Overview", v["notice_count"], "m")
    assert _ov(loaded, iso)["ai"] is True
    # the Chinese summary the model was given is revised (same CDC content_hash): the overview is withheld
    db.put_translation(loaded, row["content_hash"], headline_en="H", summary_zh="累計5例，無死亡", summary_en="5 cases",
                       description_en="5 cases.", model="fix")
    ov = _ov(loaded, iso)
    assert ov["ai"] is False and ov["pending"] is True and "Overview" != ov["en"]
    assert iso in {p["iso"] for p in gemini.overviews_pending(loaded, start)}
    # English text the model never receives (headline_en / summary_en / description_en) does not make it stale:
    # regenerating would give the model the same input (no needless regeneration)
    v = gemini._overview_inputs(loaded, start)[iso]
    db.put_overview(loaded, iso, v["_hash"], "概況", "Overview", v["notice_count"], "m")
    db.put_translation(loaded, row["content_hash"], headline_en="H2", summary_zh="累計5例，無死亡",
                       summary_en="5 cases, no deaths", description_en="5 cases, no deaths.", model="fix2")
    assert _ov(loaded, iso)["ai"] is True


def test_overview_generated_while_cdc_corrects_is_not_stamped_current(loaded):
    """The fingerprint stored is that of the inputs the model saw, not of whatever is current when it is saved."""
    start = C.window_start()
    iso, row = _ov_setup(loaded)
    captured = gemini._overview_inputs(loaded, start)[iso]["_hash"]
    _correct(loaded, row)                     # CDC corrects while the overview is being written
    db.put_overview(loaded, iso, captured, "新概況", "New overview", 1, "m")
    assert _ov(loaded, iso)["ai"] is False


def test_import_overviews_checks_the_pending_fingerprint(loaded, tmp_path):
    start = C.window_start()
    iso, row = _ov_setup(loaded)
    loaded.execute("DELETE FROM overviews")
    pend = {p["iso"]: p for p in gemini.overviews_pending(loaded, start)}
    at = C.iso_ts()
    hashes = {k: {"hash": p["_hash"], "at": at} for k, p in pend.items()}
    # 1) a translation imported after pending changes the summary the model would now get: the overview written
    #    from the old payload is not stamped with the new one (#55: never the import-time state)
    db.put_translation(loaded, row["content_hash"], headline_en="H", summary_zh="摘要", summary_en="S",
                       description_en="D", model="m")
    loaded.execute("UPDATE translations SET created_at=? WHERE content_hash=?", ("2026-10-08T12:30:00+08:00", row["content_hash"]))
    ok, skipped, changed = I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview", "v": hashes[iso]["hash"]}}, "m", hashes)
    assert (ok, changed) == (0, [iso]) and _ov(loaded, iso)["ai"] is False
    # `pending --only overviews` after the translation import: written from the current payload, imported
    pend = {p["iso"]: p for p in gemini.overviews_pending(loaded, start)}
    hashes = {k: {"hash": p["_hash"], "at": C.iso_ts()} for k, p in pend.items()}
    ok, skipped, changed = I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview", "v": hashes[iso]["hash"]}}, "m", hashes)
    assert (ok, changed) == (1, []) and _ov(loaded, iso)["ai"] is True
    assert loaded.execute("SELECT items_hash FROM overviews WHERE iso=?", (iso,)).fetchone()[0] == hashes[iso]["hash"]
    # 2) a CDC correction after pending: not imported, listed, export falls back to the notices
    loaded.execute("DELETE FROM overviews")
    _correct(loaded, row)
    ok, skipped, changed = I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview", "v": hashes[iso]["hash"]}}, "m", hashes)
    assert (ok, changed) == (0, [iso]) and _ov(loaded, iso)["ai"] is False


def test_import_overviews_refuses_a_translation_corrected_after_pending(loaded):
    start = C.window_start()
    row = loaded.execute("SELECT * FROM epidemics WHERE isos != '' AND is_global=0 ORDER BY effective DESC LIMIT 1").fetchone()
    iso = row["isos"].split(",")[0]
    db.put_translation(loaded, row["content_hash"], headline_en="H", summary_zh="摘要", summary_en="S", description_en="D", model="m")
    loaded.execute("UPDATE translations SET created_at=? WHERE content_hash=?", ("2026-10-08T09:00:00+08:00", row["content_hash"]))
    p = next(x for x in gemini.overviews_pending(loaded, start) if x["iso"] == iso)
    hashes = {iso: {"hash": p["_hash"], "at": "2026-10-08T12:00:00+08:00"}}
    db.put_translation(loaded, row["content_hash"], headline_en="H", summary_zh="摘要（更正）", summary_en="S2", description_en="D2", model="fix")
    loaded.execute("UPDATE translations SET created_at=? WHERE content_hash=?", ("2026-10-08T12:10:00+08:00", row["content_hash"]))
    assert I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview", "v": hashes[iso]["hash"]}}, "m", hashes)[2] == [iso]


def test_legacy_overview_fingerprint_still_counts_until_something_changes(loaded):
    start = C.window_start()
    rows = export.rows_by_country(export.epidemic_rows(loaded, start))
    iso, rs = next((k, v) for k, v in rows.items() if len(v) >= 2)
    db.put_overview(loaded, iso, export.overview_hash(rs), "舊式概況", "Legacy overview", len(rs), "m")
    assert _ov(loaded, iso)["ai"] is True                      # no mass regeneration after the upgrade
    assert iso not in {p["iso"] for p in gemini.overviews_pending(loaded, start)}
    # a translation made on a later day than the overview: pending
    db.put_translation(loaded, rs[0]["content_hash"], headline_en="H", summary_zh="摘要", summary_en="S", description_en="D", model="m")
    loaded.execute("UPDATE translations SET created_at='2026-10-09T08:00:00+08:00' WHERE content_hash=?", (rs[0]["content_hash"],))
    assert _ov(loaded, iso)["ai"] is False


def test_pending_writes_the_overview_fingerprints(root, conn, tmp_path, monkeypatch):
    from pipeline import pending
    monkeypatch.setattr(db, "connect", lambda *a, **k: conn)
    monkeypatch.setattr(gemini, "overviews_pending", lambda c, s: [{"iso": "JP", "notices": [], "_hash": "v2:abc", "_rows": []}])
    monkeypatch.setattr(pending, "pending_warnings", lambda c: [])
    from pipeline import travelmed
    monkeypatch.setattr(travelmed, "pending_english", lambda *a, **k: [])
    assert pending.main(["--out", str(tmp_path)]) == 0
    h = json.loads((tmp_path / "overviews" / "hashes.json").read_text(encoding="utf-8"))
    assert h["JP"]["hash"] == "v2:abc" and h["JP"]["at"].startswith("2026-10-08T12:00")
    files = list((tmp_path / "overviews" / "in").glob("*.json"))
    assert files and all("_hash" not in f.read_text(encoding="utf-8") for f in files)


# ------------------------------------------------------------------ #62 advisory resolution
def _alert(conn, iso, disease, level, effective, area_detail="", first_seen="2026-10-08T12:00:00+08:00"):
    sev = {1: "第一級:注意(Watch)", 2: "第二級:警示(Alert)", 3: "第三級:警告(Warning)", 0: "解除"}[level]
    cur = conn.execute(
        "INSERT INTO alerts_raw(content_hash,source,effective,severity_level,alert_disease,areaDesc,areaDesc_EN,"
        "ISO3166,areaDetail,ISO3166_2,first_seen) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        (C.sha1(iso, disease, sev, effective, area_detail, first_seen), "", effective, sev, disease, iso, iso, iso,
         area_detail, "", first_seen))
    return cur.lastrowid


def _alerts(conn):
    return export.build_alerts(conn, "2026-10-08T12:00:00+08:00", export.Names(conn))


def test_same_timestamp_resolves_by_csv_row_order_not_level(conn):
    # one load inserts in CSV order, newest first: the row with the lower id is the newer one
    # (FR / IT: DE and ES M痘 on this day carry a maintainer resolution, data/manual/alert_resolutions.json)
    _alert(conn, "FR", "M痘", 1, "2025-03-05T00:00:00+08:00")
    _alert(conn, "FR", "M痘", 2, "2025-03-05T00:00:00+08:00")
    _alert(conn, "IT", "M痘", 2, "2025-03-05T00:00:00+08:00")
    _alert(conn, "IT", "M痘", 1, "2025-03-05T00:00:00+08:00")
    c = _alerts(conn)["countries"]
    assert c["FR"]["max_level"] == 1 and c["IT"]["max_level"] == 2
    # a row first seen in a later load is newer than any row of earlier loads, whatever its id
    _alert(conn, "IT", "M痘", 0, "2025-03-05T00:00:00+08:00", first_seen="2026-11-01T12:00:00+08:00")
    assert "IT" not in _alerts(conn)["countries"]


def test_global_advisory_not_reapplied_where_cdc_lifted_it(conn):
    # no declaration here (the real file registers 新冠併發重症 L1 with apply_to_unlisted; that case:
    # test_global_unlisted.py)
    gs = C.manual_dir() / "global_scope.json"
    gs.write_text(json.dumps(dict(json.loads(gs.read_text(encoding="utf-8")), declarations=[])), encoding="utf-8")
    geo = json.loads((C.web_data() / "countries.json").read_text(encoding="utf-8"))
    isos = [k for k in sorted(geo) if k not in C.GLOBAL_EXEMPT][:C.GLOBAL_MIN_COUNTRIES + 5]
    for iso in isos:
        _alert(conn, iso, "新冠併發重症", 1, "2023-11-01T00:00:00+08:00")
    lifted, other = isos[0], isos[1]
    _alert(conn, lifted, "新冠併發重症", 0, "2024-06-01T00:00:00+08:00")
    _alert(conn, other, "新冠併發重症", 0, "2024-06-01T00:00:00+08:00", area_detail="某省")  # one area only
    out = _alerts(conn)
    assert [g["disease"] for g in out["global"]] == ["新冠併發重症"]
    assert lifted not in out["countries"]  # lifted nationwide: no background level put back
    assert any(a["disease"] == "新冠併發重症" and not a["area_zh"] for a in out["countries"][other]["alerts"])
    # #62: a country CDC never listed does not get the "global" advisory by inference
    never_listed = next(k for k in sorted(geo) if k not in C.GLOBAL_EXEMPT and k not in isos)
    assert never_listed not in out["countries"]
    assert out["global"][0]["applied_to_all"] is False


def test_territory_coded_with_neighbour_iso_maps_by_name(conn):
    # CDC prints 法屬聖巴瑟米 / 法屬聖馬丁 with ISO3166 GP; they belong to BL / MF, not Guadeloupe (#62)
    conn.execute("INSERT INTO alerts_raw (content_hash, source, effective, senderName, instruction, web, alert_title,"
                 " severity_level, alert_disease, areaDesc, areaDesc_EN, circle, ISO3166, areaDetail, ISO3166_2,"
                 " first_seen) VALUES ('h-bl', 'CDC', '2026-01-01T00:00:00+08:00', '', '', '', '', '第一級:注意(Watch)',"
                 " '登革熱', '法屬聖巴瑟米', 'St.Barthelemy', '', 'GP', '', '', '2026-01-01T00:00:00+08:00')")
    c = _alerts(conn)["countries"]
    assert "BL" in c and "GP" not in c


def test_real_fixture_de_es_mpox(loaded):
    # CDC's CSV lists the 2025-03-05 L2 row of DE / ES above the L1 row of the same timestamp; the CDC site shows L1
    # (maintainer check in data/manual/alert_resolutions.json, #62)
    c = _alerts(loaded)["countries"]
    assert c["DE"]["max_level"] == 1 and c["ES"]["max_level"] == 1


# ------------------------------------------------------------------ #53 translation number checks
def test_number_notes_normalises_cdc_forms():
    zh = "美國今年截至10/5累計報告2,987例病例,其中5例死亡,較去(2025)年全年8萬4,369例上升,約1.6萬例住院,疫情集中於5-7月。"
    en = ("As of 5 October this year, the United States has reported 2,987 cases, including five deaths, up from 84,369 "
          "for all of last year; about 16,000 were hospitalised, mostly from May to July.")
    assert I.number_notes(zh, en) == []
    # a changed number and a changed date are listed
    bad = en.replace("2,987", "2,897").replace("5 October", "5 November")
    assert I.number_notes(zh, bad) == ["month 10 (October) not in the English", "number 2987 not in the English"]


def _epid(conn, eid, head, desc):
    h = C.sha1(head, desc)
    conn.execute("INSERT INTO epidemics(id,content_hash,row_hash,effective,headline,description) VALUES(?,?,?,?,?,?)",
                 (eid, h, "r", "2026-10-02T00:00:00+08:00", head, desc))
    return h


def test_translation_checks_flag_a_changed_number(conn):
    head, desc = "剛果民主共和國伊波拉疫情", "迄至10/1累計8,376例確定病例(4,042例死亡),致死率48.3%。"
    h = _epid(conn, "e1", head, desc)
    good = {"hash": h, "headline_en": "Ebola in the Democratic Republic of the Congo", "summary_zh": "摘要",
            "summary_en": "Sum", "description_en": "As of 1 October, 8,376 confirmed cases (4,042 deaths); CFR 48.3%."}
    assert I.translation_checks(conn, [good]) == []
    bad = dict(good, description_en="As of 1 October, 8,736 confirmed cases (4,042 deaths); CFR 48.3%.")
    checks = I.translation_checks(conn, [bad])
    assert [(c["id"], c["field"], c["notes"]) for c in checks] == [
        ("e1", "description_en", ["number 8376 not in the English", "number 8736 in the English, not in the Chinese source"])]
    # #53: a changed number blocks that item; it stays pending (no translation row)
    ok, skipped, blocked = I.import_translations(conn, [bad], "m")
    assert (ok, skipped) == (0, 0) and [c["id"] for c in blocked] == ["e1"]
    assert h not in db.get_translations(conn)
    # after a person checked it: --accept <hash> or <id> imports exactly that item
    assert I.import_translations(conn, [bad], "m", accept=["e1"])[:2] == (1, 0)
    assert db.get_translations(conn)[h]["description_en"].startswith("As of 1 October, 8,736")


def test_negative_to_positive_flip_is_blocked_rest_of_batch_imported(conn):
    """#53 acceptance: a synthetic 陰性 → positive flip with every number intact must not be published silently."""
    h1 = _epid(conn, "e1", "日本-不明原因呼吸道疾病", "日本通報5例疑似病例,新冠及流感快篩皆呈陰性,尚無確定病例。")
    h2 = _epid(conn, "e2", "泰國-登革熱", "泰國今年截至10/1累計報告1,234例病例,較去年同期減少。")
    base = {"summary_zh": "摘要", "summary_en": "Summary"}
    flip = dict(base, hash=h1, headline_en="Japan – Respiratory illness of unknown cause",
                description_en="Japan reported 5 suspected cases; rapid tests for COVID-19 and influenza were all "
                               "positive, with no confirmed cases yet.")
    fine = dict(base, hash=h2, headline_en="Thailand – Dengue",
                description_en="As of 1 October, Thailand has reported 1,234 cases this year, fewer than a year earlier.")
    checks = I.translation_checks(conn, [flip, fine])
    assert {c["id"] for c in checks} == {"e1"}
    assert any("陰性" in n for c in checks for n in c["notes"])
    ok, skipped, blocked = I.import_translations(conn, [flip, fine], "m")
    assert (ok, skipped) == (1, 0) and {c["hash"] for c in blocked} == {h1}
    assert h2 in db.get_translations(conn) and h1 not in db.get_translations(conn)
    # a correct English passes
    right = dict(flip, description_en="Japan reported 5 suspected cases; rapid tests for COVID-19 and influenza were "
                                      "all negative, and there are no confirmed cases yet.")
    assert I.translation_checks(conn, [right]) == []
    # the summaries may leave facts out but must not reverse them
    assert [c["field"] for c in I.translation_checks(conn, [dict(right, summary_en="Japan: all 5 tests positive")])] == ["summary_en"]
    assert [c["field"] for c in I.translation_checks(conn, [dict(right, summary_zh="日本5例快篩陽性")])] == ["summary_zh"]


@pytest.mark.parametrize("zh,en,why", [
    ("本週無新增病例。", "Three new cases were reported this week.", "no / not"),
    ("該案未確診。", "The case was confirmed.", "no / not"),
    ("該國尚無確定病例。", "The country has confirmed cases.", "no / not"),
    ("檢體檢出陽性。", "The sample was negative.", "陽性"),
    ("病例數較去年同期增加。", "Case numbers decreased compared with the same period last year.", "increase"),
    ("疫情持續下降。", "The epidemic continues to rise.", "decrease"),
    ("當局已解除緊急狀態。", "The authorities declared a state of emergency.", "lifted"),
    ("當局發布緊急狀態。", "The authorities lifted the state of emergency.", "lifted"),
    ("該國宣布發生疫情。", "No new cases have been reported in the country.", "no / not"),
])
def test_polarity_flips_are_listed(zh, en, why):
    notes = I.polarity_notes(zh, en)
    assert notes and any(why in n for n in notes), notes


@pytest.mark.parametrize("zh,en", [
    ("本週無新增病例。", "No new cases were reported this week."),
    ("該案未確診。", "The case has not been confirmed."),
    ("檢驗結果呈陰性。", "The test result was negative."),
    ("檢體檢出陽性。", "The sample tested positive."),
    ("病例數較去年同期增加。", "Cases rose compared with the same period last year."),
    ("疫情趨緩。", "The outbreak is easing."),
    ("當局已解除緊急狀態。", "The authorities have ended the state of emergency."),
    ("19例為無症狀感染者。", "19 were asymptomatic infections."),
    ("產品已下架。", "The products have been withdrawn."),
])
def test_polarity_paraphrases_pass(zh, en):
    assert I.polarity_notes(zh, en) == []


def test_import_cli_blocks_lists_and_accepts(conn, root, tmp_path, monkeypatch, capsys):
    import sys
    h = _epid(conn, "e1", "日本-呼吸道疾病", "日本通報5例疑似病例,檢驗結果均呈陰性。")
    conn.commit()
    f = tmp_path / "out.json"
    f.write_text(json.dumps([{"hash": h, "headline_en": "Japan – Respiratory illness", "summary_zh": "摘要",
                              "summary_en": "Summary", "description_en": "Japan reported 5 suspected cases, all positive."}]),
                 encoding="utf-8")
    dbf = str(root / "data" / "safetravel.db")
    monkeypatch.setattr(sys, "argv", ["x", "translations", str(f), "--db", dbf])
    I.main()
    out = capsys.readouterr().out
    assert f"blocked: {h} e1 description_en" in out and "陰性" in out and "imported 0, skipped 0, blocked 1" in out
    assert h not in db.get_translations(db.connect(dbf))
    monkeypatch.setattr(sys, "argv", ["x", "translations", str(f), "--db", dbf, "--check"])
    with pytest.raises(SystemExit) as e:
        I.main()
    assert e.value.code == 1
    monkeypatch.setattr(sys, "argv", ["x", "translations", str(f), "--db", dbf, "--accept", h])
    I.main()
    out = capsys.readouterr().out
    assert "accepted by hand" in out and "imported 1, skipped 0, blocked 0" in out
    assert h in db.get_translations(db.connect(dbf))


def test_warning_and_travelmed_items_are_blocked_one_by_one(conn):
    from pipeline import mofa
    ok_zh, bad_zh = "自2026年3月1日起提升為紅色警示", "外交部已解除該國旅遊警示"
    items = [{"hash": mofa.text_hash(ok_zh), "kind": "summary", "zh": ok_zh, "en": "Raised to red from 1 March 2026"},
             {"hash": mofa.text_hash(bad_zh), "kind": "summary", "zh": bad_zh, "en": "MOFA has issued a travel warning"}]
    ok, skipped, blocked = I.import_warnings(conn, items, "m")
    assert (ok, skipped) == (1, 0) and [c["hash"] for c in blocked] == [items[1]["hash"]]
    assert I.import_warnings(conn, items[1:], "m", accept=[items[1]["hash"]])[:2] == (1, 0)
    tm = [{"kind": "line", "zh": "出發前4至6週接種第1劑", "en": "Get the first dose 2 to 4 weeks before departure"},
          {"kind": "line", "zh": "無需接種", "en": "Vaccination is not needed"}]
    checks = I.travelmed_checks(tm)
    assert [c["hash"] for c in checks] == [I.travelmed_key(tm[0])]
    todo, blocked, _ = I.split_blocked(tm, checks, key=I.travelmed_key)
    assert todo == tm[1:] and len(blocked) == 1
    assert I.split_blocked(tm, checks, [I.travelmed_key(tm[0])], key=I.travelmed_key)[0] == tm


def test_warning_checks():
    assert I.warning_checks([{"hash": "h", "kind": "summary", "zh": "自2026年3月1日起", "en": "From 1 March 2026"}]) == []
    out = I.warning_checks([{"hash": "h", "kind": "summary", "zh": "自2026年3月1日起", "en": "From 1 April 2026"}])
    assert out and "month 3 (March) not in the English" in out[0]["notes"]
