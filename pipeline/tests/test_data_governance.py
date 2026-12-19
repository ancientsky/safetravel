"""CDC source state in meta.json (#56), overview fingerprints (#55), advisory resolution (#62), translation number
checks (#53)."""
import json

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
    assert s["alerts"] == {"url": C.ALERTS_URL, "fetched_at": "2026-10-08T09:00:00+08:00", "rows": 10, "ok": True}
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
    for k in ("alerts", "epidemics"):
        assert s[k]["fetched_at"] is None and s[k]["ok"] is True and s[k]["rows"] == 0
    db.set_source_state(conn, "epidemics", url=C.EPID_URL, ok=0, reason="timeout")
    e = _meta(conn)["sources"]["epidemics"]
    assert e == {"url": C.EPID_URL, "fetched_at": None, "rows": 0, "ok": False, "reason": "timeout"}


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
    ok, skipped = I.import_overviews(loaded, {iso: {"zh": "概況", "en": "Overview"}}, "m")
    assert ok == 1 and skipped == 0
    stored = loaded.execute("SELECT items_hash FROM overviews WHERE iso=?", (iso,)).fetchone()[0]
    assert stored == inp[iso]["_hash"]
    assert iso not in {p["iso"] for p in gemini.overviews_pending(loaded, start)}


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
    _alert(conn, "DE", "M痘", 1, "2025-03-05T00:00:00+08:00")
    _alert(conn, "DE", "M痘", 2, "2025-03-05T00:00:00+08:00")
    _alert(conn, "ES", "M痘", 2, "2025-03-05T00:00:00+08:00")
    _alert(conn, "ES", "M痘", 1, "2025-03-05T00:00:00+08:00")
    c = _alerts(conn)["countries"]
    assert c["DE"]["max_level"] == 1 and c["ES"]["max_level"] == 2
    # a row first seen in a later load is newer than any row of earlier loads, whatever its id
    _alert(conn, "ES", "M痘", 0, "2025-03-05T00:00:00+08:00", first_seen="2026-11-01T12:00:00+08:00")
    assert "ES" not in _alerts(conn)["countries"]


def test_global_advisory_not_reapplied_where_cdc_lifted_it(conn):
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
    # CDC's CSV lists the 2025-03-05 L2 row of DE / ES above the L1 row of the same timestamp
    c = _alerts(loaded)["countries"]
    assert c["DE"]["max_level"] == 2 and c["ES"]["max_level"] == 2


# ------------------------------------------------------------------ #53 translation number checks
def test_number_notes_normalises_cdc_forms():
    zh = "美國今年截至10/5累計報告2,987例病例,其中5例死亡,較去(2025)年全年8萬4,369例上升,約1.6萬例住院,疫情集中於5-7月。"
    en = ("As of 5 October this year, the United States has reported 2,987 cases, including five deaths, up from 84,369 "
          "for all of last year; about 16,000 were hospitalised, mostly from May to July.")
    assert I.number_notes(zh, en) == []
    # a changed number and a changed date are listed
    bad = en.replace("2,987", "2,897").replace("5 October", "5 November")
    assert I.number_notes(zh, bad) == ["month 10 (October) not in the English", "number 2987 not in the English"]


def test_translation_checks_flag_a_changed_number(conn):
    head, desc = "剛果民主共和國伊波拉疫情", "迄至10/1累計8,376例確定病例(4,042例死亡),致死率48.3%。"
    h = C.sha1(head, desc)
    conn.execute("INSERT INTO epidemics(id,content_hash,row_hash,effective,headline,description) VALUES(?,?,?,?,?,?)",
                 ("e1", h, "r", "2026-10-02T00:00:00+08:00", head, desc))
    good = {"hash": h, "headline_en": "Ebola in the Democratic Republic of the Congo", "summary_zh": "摘要",
            "summary_en": "Sum", "description_en": "As of 1 October, 8,376 confirmed cases (4,042 deaths); CFR 48.3%."}
    assert I.translation_checks(conn, [good]) == []
    bad = dict(good, description_en="As of 1 October, 8,736 confirmed cases (4,042 deaths); CFR 48.3%.")
    checks = I.translation_checks(conn, [bad])
    assert [(c["id"], c["field"], c["notes"]) for c in checks] == [("e1", "description_en", ["number 8376 not in the English"])]
    # the check never blocks the import itself
    assert I.import_translations(conn, [bad], "m") == (1, 0)


def test_warning_checks():
    assert I.warning_checks([{"hash": "h", "kind": "summary", "zh": "自2026年3月1日起", "en": "From 1 March 2026"}]) == []
    out = I.warning_checks([{"hash": "h", "kind": "summary", "zh": "自2026年3月1日起", "en": "From 1 April 2026"}])
    assert out and "month 3 (March) not in the English" in out[0]["notes"]
