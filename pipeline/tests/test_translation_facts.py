"""#53: high-risk facts in machine translations (numbers, units, contact details, obligation / prohibition,
place / number attribution, negation) are rule-checked in the import path, the Gemini path and again by the exporter;
a flagged translation is never published silently: the Chinese original is shown until it is fixed or a person
accepts it (recorded)."""
import json
import sys

import pytest

from pipeline import common as C
from pipeline import db, export, factcheck as F, gemini
from pipeline import import_translations as I

pytestmark = pytest.mark.factcheck


# ------------------------------------------------------------------ rules: each wrong version is listed
@pytest.mark.parametrize("zh,bad,good,rule", [
    # days / weeks / durations (時效)
    ("接觸者需自最後暴露日起接受21天健康監測。", "Contacts must be monitored for 21 weeks after last exposure.",
     "Contacts must be monitored for 21 days after last exposure.", "days"),
    ("建議出發前4至6週接種疫苗。", "Get vaccinated 4 to 6 days before departure.",
     "Get vaccinated 4 to 6 weeks before departure.", "weeks"),
    ("入境後14日內如出現症狀應就醫。", "If symptoms appear within 14 hours of arrival, see a doctor.",
     "If symptoms appear within 14 days of arrival, see a doctor.", "days"),
    ("該疫苗保護力可維持6個月。", "Protection lasts 6 years.", "Protection lasts 6 months.", "months"),
    # ratios / units
    ("致死率為48.3%。", "The case fatality rate is 48.3 per 100,000.", "The case fatality rate is 48.3%.", "percent"),
    ("病例數較去年同期上升3倍。", "Cases are up 3% on last year.", "Cases are up threefold on last year.", "times"),
    ("20.8%病例為5歲以下兒童。", "20.8% of cases were children under 5 months.", "20.8% of cases were children under 5.", "years"),
    ("成人需接種2劑。", "Adults need 2 days of treatment.", "Adults need 2 doses.", "doses"),
    ("疫區範圍為半徑3公里。", "The affected zone has a radius of 3 miles.", "The affected zone has a radius of 3 km.", "kilometres"),
])
def test_unit_rules(zh, bad, good, rule):
    assert any(rule in n for n in F.unit_notes(zh, bad)), F.unit_notes(zh, bad)
    assert F.unit_notes(zh, good) == []


@pytest.mark.parametrize("zh,bad,good", [
    ("如有疑問請撥打1922防疫專線。", "If in doubt, call the 1955 hotline.", "If in doubt, call the 1922 hotline."),
    ("詳情請洽0800-001-922。", "For details call 0800-001-229.", "For details call 0800 001 922."),
    ("詳見https://www.cdc.gov.tw/Category/Page/abc。", "See the Taiwan CDC website.",
     "See https://www.cdc.gov.tw/Category/Page/abc."),
    ("請寄信至travel@cdc.gov.tw詢問。", "Write to the CDC for questions.", "Write to travel@cdc.gov.tw for questions."),
    ("駐外館處急難救助電話+886-2-2395-9825。", "Emergency number +886-2-2395-9852.", "Emergency number +886 2 2395 9825."),
])
def test_contact_rules(zh, bad, good):
    assert F.contact_notes(zh, bad), bad
    assert F.contact_notes(zh, good) == []


@pytest.mark.parametrize("zh,bad,good,why", [
    ("旅客入境必須出示黃熱病疫苗接種證明。", "Travellers may show a yellow fever vaccination certificate on entry.",
     "Travellers must show a yellow fever vaccination certificate on entry.", "obligation"),
    ("禁止攜帶肉製品入境。", "Meat products may be brought into the country.",
     "Bringing meat products into the country is prohibited.", "prohibition"),
    ("當局呼籲民眾避免前往疫區。", "Authorities urged people to travel to the affected areas.",
     "Authorities urged people to avoid travelling to the affected areas.", "prohibition"),
    ("建議民眾接種疫苗。", "Vaccination is mandatory.", "People are advised to get vaccinated.", "obligation"),
    ("一般民眾可自由入境。", "Entry is prohibited for the public.", "Members of the public may enter freely.", "prohibition"),
])
def test_obligation_and_prohibition_rules(zh, bad, good, why):
    assert any(why in n for n in F.obligation_notes(zh, bad)), F.obligation_notes(zh, bad)
    assert F.obligation_notes(zh, good) == []


@pytest.mark.parametrize("zh,en", [
    ("禽類肉品及蛋都應熟食。", "Cook poultry and eggs thoroughly."),                      # an imperative carries it
    ("如有疑似症狀，應及時就醫。", "If you have suspicious symptoms, see a doctor promptly."),
    ("當局採取撲殺措施，避免疫情傳播。", "Authorities culled the flock to prevent spread."),
    ("推估實際數應為7000例。", "The true number is estimated at 7000 cases."),          # 應為: likely, not "should"
])
def test_obligation_paraphrases_pass(zh, en):
    assert F.obligation_notes(zh, en) == []


@pytest.mark.parametrize("zh,bad,good", [
    ("歐盟以保加利亞(61例)、義大利(29例)為多。", "Mainly Bulgaria (29) and Italy (61).", "Mainly Bulgaria (61) and Italy (29)."),
    ("美國報告120例,加拿大報告35例。", "The US reported 35 cases and Canada 120.", "The US reported 120 cases, Canada 35."),
    ("以泰國(302例)最多,其次為越南(241例)。", "Thailand had the most (241), followed by Vietnam (302).",
     "Thailand had the most (302), followed by Vietnam (241)."),
])
def test_area_number_attribution(zh, bad, good):
    assert F.attribution_notes(zh, bad), bad
    assert F.attribution_notes(zh, good) == []


@pytest.mark.parametrize("zh,en", [
    ("美國及加拿大150名獸醫參與調查。", "150 veterinarians from the US and Canada took part."),       # shared count
    ("德國、丹麥及荷蘭通報數的30%。", "30% of reports in Germany, Denmark and the Netherlands."),
    ("剛果民主共和國/奈及利亞各21例。", "21 each in the DRC and Nigeria."),
])
def test_attribution_shared_counts_pass(zh, en):
    assert F.attribution_notes(zh, en) == []


def test_real_translations_rarely_flagged_by_the_new_rules():
    """False alarms would hide good English: on the committed translations the new rules flag almost nothing."""
    import sqlite3
    path = C.ROOT / "data" / "safetravel.db"
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True) if path.exists() else None  # read only: never touch it
    if conn is None or not conn.execute("SELECT COUNT(*) FROM translations").fetchone()[0]:
        pytest.skip("no committed translations")
    rows = conn.execute("SELECT e.headline, e.description, t.headline_en, t.description_en FROM epidemics e "
                        "JOIN translations t USING(content_hash)").fetchall()
    flagged = sum(1 for r in rows if F.unit_notes(r[1] or r[0], r[3] or r[2]) or F.contact_notes(r[1] or r[0], r[3] or r[2])
                  or F.obligation_notes(r[1] or r[0], r[3] or r[2]) or F.attribution_notes(r[1] or r[0], r[3] or r[2]))
    assert flagged <= max(20, len(rows) // 100), flagged


# ------------------------------------------------------------------ the three paths
def _epid(conn, eid, head, desc, isos="JP"):
    h = C.sha1(head, desc)
    conn.execute("INSERT INTO epidemics(id,content_hash,row_hash,effective,headline,description,disease,isos,url,"
                 "is_global) VALUES(?,?,?,?,?,?,?,?,?,0)",
                 (eid, h, "r", "2026-10-02T08:00:00+08:00", head, desc, "麻疹", isos,
                  f"https://www.cdc.gov.tw/Bulletin/Detail/{eid}"))
    conn.commit()
    return h


HEAD, DESC = "日本-麻疹", "日本今年截至10/1累計報告1,234例確定病例,無死亡病例,當局呼籲民眾出國前應確認疫苗接種史。"
GOOD = {"headline_en": "Japan – Measles", "summary_zh": "日本累計1,234例麻疹", "summary_en": "Japan: 1,234 measles cases.",
        "description_en": "As of 1 October, Japan has reported 1,234 confirmed cases this year, with no deaths; "
                          "authorities urge people to check their vaccination history before travelling abroad."}
CHANGED_NUMBER = dict(GOOD, description_en=GOOD["description_en"].replace("1,234", "1,324"))
NEGATION = dict(GOOD, description_en=GOOD["description_en"].replace("with no deaths", "with deaths"))
OBLIGATION = dict(GOOD, description_en=GOOD["description_en"].replace(
    "; authorities urge people to check", ". People sometimes check"))


@pytest.mark.parametrize("bad", [CHANGED_NUMBER, NEGATION, OBLIGATION])
def test_import_path_blocks_and_keeps_the_rest(conn, bad):
    h1 = _epid(conn, "e1", HEAD, DESC)
    h2 = _epid(conn, "e2", "泰國-登革熱", "泰國今年累計報告2,345例病例。", "TH")
    ok_item = {"hash": h2, "headline_en": "Thailand – Dengue", "summary_zh": "泰國2,345例", "summary_en": "Thailand: 2,345 cases.",
               "description_en": "Thailand has reported 2,345 cases this year."}
    ok, skipped, blocked = I.import_translations(conn, [dict(bad, hash=h1), ok_item], "m")
    assert (ok, skipped) == (1, 0) and {c["hash"] for c in blocked} == {h1}
    assert h1 not in db.get_translations(conn) and h2 in db.get_translations(conn)


@pytest.mark.parametrize("bad", [CHANGED_NUMBER, NEGATION])
def test_gemini_path_blocks(conn, bad):
    h = _epid(conn, "e1", HEAD, DESC)

    class Model:
        model = "m"

        def generate_json(self, system, user, schema):
            return [dict(bad, id="e1")]

    rows = [r for r in export.epidemic_rows(conn, C.window_start()) if r["id"] == "e1"]
    stats = {"translated": 0, "errors": 0, "consecutive_errors": 0}
    gemini._translate_batch(conn, Model(), rows, stats)
    assert stats["translated"] == 0 and stats["blocked"] == 1 and h not in db.get_translations(conn)
    err = conn.execute("SELECT last_error FROM ai_failures WHERE key=?", (h,)).fetchone()[0]
    assert err.startswith("high-risk check")
    # the right English goes through
    class Right(Model):
        def generate_json(self, system, user, schema):
            return [dict(GOOD, id="e1")]
    gemini._translate_batch(conn, Right(), rows, stats)
    assert h in db.get_translations(conn)


def _web(conn, tmp_path):
    out = tmp_path / "web"
    out.mkdir(exist_ok=True)
    export.export_all(conn, out)
    e = json.loads((out / "epidemics.json").read_text(encoding="utf-8"))
    return {it["id"]: it for it in e["items"]}, e, out


@pytest.mark.parametrize("bad", [CHANGED_NUMBER, NEGATION])
def test_end_to_end_import_then_export_shows_the_chinese(conn, tmp_path, bad):
    h = _epid(conn, "e1", HEAD, DESC)
    I.import_translations(conn, [dict(bad, hash=h)], "m")
    items, e, out = _web(conn, tmp_path)
    it = items["e1"]
    assert it["ai"] is False and it["headline_en"] == HEAD and it["summary_en"] == it["summary_zh"]
    assert "1,324" not in json.dumps(e, ensure_ascii=False) and "with deaths" not in json.dumps(e, ensure_ascii=False)
    detail = json.loads((out / "epidemics" / "JP.json").read_text(encoding="utf-8"))["e1"]
    assert detail["en"] == C.zh_width(DESC)                     # the full text is CDC's Chinese, not a wrong English


@pytest.mark.parametrize("bad", [CHANGED_NUMBER, NEGATION])
def test_exporter_holds_back_a_flagged_translation_that_got_in_anyway(conn, tmp_path, bad):
    """A translation stored before a rule existed, or written straight into the database, is caught at export;
    `review --accept` (a person compared it) publishes exactly that text, and a later edit needs a new review."""
    h = _epid(conn, "e1", HEAD, DESC)
    db.put_translation(conn, h, model="legacy", **{k: bad[k] for k in ("headline_en", "summary_zh", "summary_en", "description_en")})
    items, e, _ = _web(conn, tmp_path)
    assert items["e1"]["ai"] is False and items["e1"]["headline_en"] == HEAD
    assert e["overviews"]["JP"]["ai"] is False
    held = I.held_items(conn)
    assert {x["hash"] for x in held} == {h}
    # the routine is offered the item again, with the reasons
    from pipeline import pending
    p = [x for x in pending.pending_translations(conn) if x["hash"] == h]
    assert p and p[0]["held"]
    # a person accepts it: published, review recorded
    left, done = I.review(conn, ["e1"], "Dr Test")
    assert done == [h] and left == []
    r = conn.execute("SELECT reviewed_by, notes FROM translation_reviews WHERE key=?", (h,)).fetchone()
    assert r[0] == "Dr Test" and r[1]
    items, _, _ = _web(conn, tmp_path)
    assert items["e1"]["ai"] is True
    # the text changes afterwards: the review does not carry over
    db.put_translation(conn, h, model="edit", **{k: dict(bad, summary_en="Edited.")[k]
                                                 for k in ("headline_en", "summary_zh", "summary_en", "description_en")})
    items, _, _ = _web(conn, tmp_path)
    assert items["e1"]["ai"] is False


def test_accept_on_import_records_the_review(conn, root, tmp_path, monkeypatch, capsys):
    h = _epid(conn, "e1", HEAD, DESC)
    f = tmp_path / "out.json"
    f.write_text(json.dumps([dict(NEGATION, hash=h)], ensure_ascii=False), encoding="utf-8")
    dbf = str(root / "data" / "safetravel.db")
    monkeypatch.setattr(sys, "argv", ["x", "translations", str(f), "--db", dbf, "--accept", "e1", "--reviewer", "QA"])
    I.main()
    assert "accepted by hand" in capsys.readouterr().out
    c2 = db.connect(dbf)
    assert c2.execute("SELECT reviewed_by FROM translation_reviews WHERE key=?", (h,)).fetchone()[0] == "QA"
    assert h not in export.held_translations(c2)
    monkeypatch.setattr(sys, "argv", ["x", "review", "--db", dbf])
    I.main()
    assert "0 translations held back" in capsys.readouterr().out


def test_travel_warning_held_back_until_reviewed(conn):
    from pipeline import mofa
    zh = "外交部已解除該國旅遊警示"
    h = mofa.text_hash(zh)
    conn.execute("INSERT INTO mofa_translations(hash,kind,zh,en,model,created_at) VALUES(?,?,?,?,?,?)",
                 (h, "summary", zh, "MOFA has issued a travel warning for the country", "legacy", C.iso_ts()))
    countries = {"XX": {"source": "mofa", "name_zh": "某國", "name_en": "X", "summary_zh": zh, "areas": []}}
    assert mofa.apply_translations(conn, countries) == 1 and "summary_en" not in countries["XX"]
    assert h in {x["hash"] for x in I.held_items(conn)}
    I.review(conn, [h], "QA")
    assert mofa.apply_translations(conn, countries) == 0 and countries["XX"]["summary_en"].startswith("MOFA")


def test_travel_prescription_lines_use_the_same_rules():
    tm = [{"kind": "line", "zh": "出發前4至6週接種第1劑", "en": "Get the first dose 4 to 6 days before departure"},
          {"kind": "line", "zh": "禁止攜帶生肉入境", "en": "Raw meat may be brought in"},
          {"kind": "line", "zh": "如有疑問請撥打1922", "en": "If in doubt call 1955"},
          {"kind": "line", "zh": "出發前4至6週接種", "en": "Get vaccinated 4 to 6 weeks before departure"}]
    assert [c["zh"] for c in I.travelmed_checks(tm)] == [t["zh"] for t in tm[:3]]
