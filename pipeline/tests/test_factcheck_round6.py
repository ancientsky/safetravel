"""#53 (round 6): a summary or overview that keeps every number and every place of the notice but swaps which count
belongs to which country (泰國45例、越南120例 → "Thailand 120 cases, Vietnam 45") was let through, since a summary
was only checked for reversals, added places and changed numbers. factcheck.pairing_notes compares each count's
place, area, year (今年 / 去年 / 2025年) and disease with the notice, in summary_en, summary_zh, overview zh and en,
and full translations, on every entry point: import with and without --check, the Gemini path, the exporter (an item
already stored) and `pending` offering it again. Leaving a place out, rounding and reordering still pass."""
import json
import sys

import pytest

from pipeline import common as C
from pipeline import db, export, factcheck as F, gemini
from pipeline import import_translations as I

pytestmark = pytest.mark.factcheck

S3 = "泰國45例、越南120例。"
# (Chinese source, summary, lang, held?)
SWAPS = [
    # the reviewer's sample: every number and every place kept, the pairs swapped
    (S3, "Thailand 120 cases, Vietnam 45.", "en", True),
    (S3, "泰國120例、越南45例。", "zh", True),
    (S3, "Thailand reported 120 cases and Vietnam 45.", "en", True),
    (S3, "120 cases in Thailand, 45 in Vietnam.", "en", True),
    (S3, "Thailand (120) and Vietnam (45) reported cases.", "en", True),
    # one country kept, the other's number given to it
    (S3, "Vietnam: 45 cases.", "en", True),
    (S3, "越南45例。", "zh", True),
    # three countries rotated
    ("泰國45例、越南120例、寮國30例。", "Thailand 120 cases, Vietnam 30, Laos 45.", "en", True),
    ("泰國45例、越南120例、寮國30例。", "泰國120例、越南30例、寮國45例。", "zh", True),
    # counts written 1.2萬 / 12,000 / 3,400
    ("泰國今年累計1.2萬例,越南3,400例。", "Thailand 3,400 cases this year, Vietnam 12,000.", "en", True),
    ("泰國今年累計1.2萬例,越南3,400例。", "泰國3400例,越南1.2萬例。", "zh", True),
    ("泰國今年累計1.2萬例,越南3,400例。", "Thailand 12,000 cases this year, Vietnam 3,400.", "en", False),
    # years: absolute and relative
    ("2024年120例,2025年45例。", "120 cases in 2025 and 45 in 2024.", "en", True),
    ("2024年120例,2025年45例。", "120 cases in 2024 and 45 in 2025.", "en", False),
    ("今年120例,去年45例。", "120 cases last year and 45 this year.", "en", True),
    ("今年120例,去年45例。", "去年120例,今年45例。", "zh", True),
    ("今年120例,去年45例。", "120 cases this year, 45 last year.", "en", False),
    # two diseases in one notice
    ("麻疹120例,德國麻疹45例。", "Rubella 120 cases, measles 45.", "en", True),
    ("麻疹120例,德國麻疹45例。", "Measles 120 cases, rubella 45.", "en", False),
    # two provinces of one country
    ("廣東省120例,福建省45例。", "Fujian 120 cases, Guangdong 45.", "en", True),
    ("廣東省120例,福建省45例。", "Guangdong 120 cases, Fujian 45.", "en", False),
    # parts of a country
    ("北部報告30例,南部報告12例。", "The south reported 30 cases and the north 12.", "en", True),
    # a country by abbreviation or adjective
    ("美國120例,加拿大45例。", "US 45 cases, Canada 120.", "en", True),
    ("美國120例,加拿大45例。", "美45例,加拿大120例。", "zh", True),
    ("美國120例,加拿大45例。", "US 120 cases, Canada 45.", "en", False),
    (S3, "Thai cases 120, Vietnamese 45.", "en", True),
    (S3, "Thai cases 45, Vietnamese 120.", "en", False),
    # cases <-> deaths of one country (the noun rule)
    ("泰國確診120例、死亡15例。", "Thailand 15 cases and 120 deaths.", "en", True),
    # what a summary may do: leave out, round, reorder, share out
    (S3, "Thailand 45 cases, Vietnam 120.", "en", False),
    (S3, "Vietnam 120 cases, Thailand 45.", "en", False),
    (S3, "越南120例、泰國45例。", "zh", False),
    (S3, "Thailand reported 45 cases.", "en", False),
    (S3, "Dengue cases rose in Thailand and Vietnam.", "en", False),
    ("泰國1,234例,越南567例。", "Thailand about 1,200 cases, Vietnam about 570.", "en", False),
    ("泰國及越南分別45例及120例。", "Thailand and Vietnam reported 45 and 120 cases respectively.", "en", False),
    ("泰國及越南共165例。", "Thailand and Vietnam reported 165 cases in total.", "en", False),
    (S3, "Thailand and Vietnam: 45 and 120 cases.", "en", False),  # a list sharing its numbers: not paired
    # a date is no count (3月2日 / March 2)
    ("泰國3月2日報告45例,越南120例。", "Vietnam reported 120 cases; Thailand reported 45 on March 2.", "en", False),
    # a span of years is no year a count belongs to
    ("哥倫比亞2024年至2026年累計192例。", "Colombia has reported 192 cases since 2024.", "en", False),
    ("該州於1975年至2023年累計129例。", "The state has recorded 129 cases since 1975.", "en", False),
    # 今年 written as the year: not compared (the notice's year is not known to the check)
    ("今年累計55例。", "55 cases in 2025.", "en", False),
]


@pytest.mark.parametrize("src,text,lang,hold", SWAPS, ids=[f"{l}:{t[:30]}" for _s, t, l, _h in SWAPS])
def test_summary_pairing(src, text, lang, hold):
    notes = F.summary_notes(src, text, lang)
    assert bool(notes) is hold, notes


@pytest.mark.parametrize("src,text,lang,hold", [x for x in SWAPS if x[2] == "en"],
                         ids=[f"{t[:30]}" for _s, t, l, _h in SWAPS if l == "en"])
def test_translation_pairing(src, text, lang, hold):
    """A full translation is held for the same swaps (risk_notes; it may not leave anything out, so only the rows
    that keep every fact are compared)."""
    notes = F.risk_notes(src, text)
    if hold:
        assert [n for n in notes if "belongs to" in n or "is about" in n or "counts" in n], notes
    else:  # (the new rule adds no hold; the older attribution rule is not judged here)
        assert not [n for n in notes if "belongs to" in n], notes


def test_note_names_the_number_and_both_places():
    assert F.summary_notes(S3, "Vietnam: 45 cases.", "en") == ["45 belongs to 泰國 in the Chinese source, to 越南 in the English"]
    zh, en, frags = F.explain_note("English overview: 45 belongs to 泰國 in the Chinese source, to 越南 in the English")
    assert zh == "英文概況：公告中數字 45 屬於「泰國」，摘要／譯文卻寫成「越南」的（數字與國家、地區、年份或疾病配錯）"
    assert en.startswith("English overview: In the CDC notice 45 belongs to 泰國; the summary or translation gives it to 越南")
    assert "45" in frags and "泰國" in frags and "越南" in frags


# ------------------------------------------------------------------ an overview built from several notices
OV_SRC = ("近兩年 2年 notice_count 2 則\n2026年3月2日 登革熱 泰國今年累計45例 泰國-登革熱 泰國今年累計45例登革熱確定病例。\n"
          "2026年3月9日 登革熱 越南今年累計120例 越南-登革熱 越南今年累計120例登革熱確定病例。")


@pytest.mark.parametrize("zh,en,hold", [
    ("近兩年共2則通報。泰國今年45例、越南120例。", "2 notices. Thailand 45 cases this year, Vietnam 120.", False),
    ("近兩年共2則通報。泰國今年120例、越南45例。", "2 notices. Thailand 45 cases this year, Vietnam 120.", True),
    ("近兩年共2則通報。泰國今年45例、越南120例。", "2 notices. Thailand 120 cases this year, Vietnam 45.", True),
    ("近兩年共2則通報。越南45例。", "2 notices. Vietnam: 45 cases.", True),
    ("近兩年共2則通報。越南120例、泰國45例。", "2 notices. Vietnam 120, Thailand 45.", False),
], ids=["good", "zh swapped", "en swapped", "wrong pair", "reordered"])
def test_overview_from_several_notices(zh, en, hold):
    notes = F.overview_notes(OV_SRC, zh, en)
    assert bool(notes) is hold, notes


def test_overview_number_in_two_notices_for_two_places_is_not_compared():
    """45 is Thailand's in one notice and Vietnam's in another: the source does not tie it to one place."""
    src = "2026年3月2日 登革熱 泰國45例\n2026年3月9日 登革熱 越南45例,寮國120例"
    assert F.overview_notes(src, "泰國及越南各45例,寮國120例。", "Vietnam 45 cases, Laos 120.") == []


# ------------------------------------------------------------------ every entry point
HEAD, DESC = "東南亞-登革熱", "泰國今年累計45例登革熱確定病例,越南120例,寮國30例。"
GOOD = {"headline_en": "Southeast Asia – Dengue", "summary_zh": "泰國今年45例、越南120例、寮國30例登革熱",
        "summary_en": "Thailand 45 dengue cases this year, Vietnam 120 and Laos 30.",
        "description_en": "This year Thailand has reported 45 confirmed dengue cases, Vietnam 120 and Laos 30."}
SWAP_EN = dict(GOOD, summary_en="Thailand 120 dengue cases this year, Vietnam 45 and Laos 30.")
SWAP_ZH = dict(GOOD, summary_zh="泰國今年120例、越南45例、寮國30例登革熱")
SWAP_DESC = dict(GOOD, description_en="This year Thailand has reported 120 confirmed dengue cases, Vietnam 45 and Laos 30.")
BADS = [SWAP_EN, SWAP_ZH, SWAP_DESC]
BAD_IDS = ["summary_en swapped", "summary_zh swapped", "description swapped"]
NOTE = "belongs to"


def _epid(conn, eid="e1"):
    h = C.sha1(HEAD, DESC)
    conn.execute("INSERT INTO epidemics(id,content_hash,row_hash,effective,headline,description,disease,isos,url,"
                 "is_global) VALUES(?,?,?,?,?,?,?,?,?,0)",
                 (eid, h, "r", "2026-10-02T08:00:00+08:00", HEAD, DESC, "登革熱", "TH",
                  f"https://www.cdc.gov.tw/Bulletin/Detail/{eid}"))
    conn.commit()
    return h


def test_good_translation_passes(conn):
    h = _epid(conn)
    assert F.digest_checks(HEAD, DESC, GOOD) == []
    assert I.import_translations(conn, [dict(GOOD, hash=h)], "m")[:2] == (1, 0)


@pytest.mark.parametrize("bad", BADS, ids=BAD_IDS)
def test_cli_import_with_and_without_check(conn, root, tmp_path, monkeypatch, capsys, bad):
    h = _epid(conn)
    f = tmp_path / "out.json"
    f.write_text(json.dumps([dict(bad, hash=h)], ensure_ascii=False), encoding="utf-8")
    dbf = str(root / "data" / "safetravel.db")
    monkeypatch.setattr(sys, "argv", ["x", "translations", str(f), "--db", dbf, "--check"])
    with pytest.raises(SystemExit) as ex:
        I.main()
    out = capsys.readouterr().out
    assert ex.value.code == 1 and "blocked 1" in out and NOTE in out
    monkeypatch.setattr(sys, "argv", ["x", "translations", str(f), "--db", dbf])
    I.main()
    assert "imported 0" in capsys.readouterr().out
    assert h not in db.get_translations(db.connect(dbf))


@pytest.mark.parametrize("bad", BADS, ids=BAD_IDS)
def test_gemini_path_blocks_a_swap(conn, bad):
    h = _epid(conn)

    class Model:
        model = "m"
        reply = bad

        def generate_json(self, system, user, schema):
            return [dict(self.reply, id="e1")]

    rows = [r for r in export.epidemic_rows(conn, C.window_start()) if r["id"] == "e1"]
    stats = {"translated": 0, "errors": 0, "consecutive_errors": 0}
    gemini._translate_batch(conn, Model(), rows, stats)
    assert stats["blocked"] == 1 and h not in db.get_translations(conn)
    Model.reply = GOOD
    gemini._translate_batch(conn, Model(), rows, stats)
    assert h in db.get_translations(conn)


@pytest.mark.parametrize("bad", BADS, ids=BAD_IDS)
def test_stored_swap_is_shown_in_chinese_and_offered_again(conn, tmp_path, bad):
    from pipeline import pending
    h = _epid(conn)
    db.put_translation(conn, h, model="legacy",
                       **{k: bad[k] for k in ("headline_en", "summary_zh", "summary_en", "description_en")})
    out = tmp_path / "out"
    out.mkdir()
    export.export_all(conn, out)
    it = {x["id"]: x for x in json.loads((out / "epidemics.json").read_text(encoding="utf-8"))["items"]}["e1"]
    assert it["ai"] is False and it["headline_en"] == HEAD
    assert h in {x["hash"] for x in I.held_items(conn)}
    again = {x["hash"]: x for x in pending.pending_translations(conn)}
    assert h in again and NOTE in " ".join(again[h]["held"])
    # the stored translation is never edited or accepted by the check
    assert db.get_translations(conn)[h]["summary_en"] == bad["summary_en"]
    assert I.import_translations(conn, [dict(GOOD, hash=h)], "m")[0] == 1
    export._check_cache.clear()
    assert h not in {x["hash"] for x in pending.pending_translations(conn)}


def _th_overview(conn):
    _epid(conn)
    I.import_translations(conn, [dict(GOOD, hash=C.sha1(HEAD, DESC))], "m")
    return gemini._overview_inputs(conn, C.window_start())["TH"]


OV_GOOD = {"zh": "近兩年共 1 則疫情通報。泰國今年累計45例登革熱,越南120例、寮國30例。",
           "en": "1 notice in the past two years. Thailand has reported 45 dengue cases this year, Vietnam 120 and Laos 30."}
OV_BADS = [dict(OV_GOOD, en=OV_GOOD["en"].replace("45 dengue", "120 dengue").replace("Vietnam 120", "Vietnam 45")),
           dict(OV_GOOD, zh=OV_GOOD["zh"].replace("45例", "120例").replace("越南120例", "越南45例"))]


@pytest.mark.parametrize("bad", OV_BADS, ids=["en swapped", "zh swapped"])
def test_overview_paths_hold_a_swap_and_offer_it_again(conn, bad):
    v = _th_overview(conn)

    class Model:
        model = "m"
        reply = bad

        def generate_json(self, system, user, schema):
            return [dict(self.reply, iso="TH")]

    stats = {"overviews": 0, "errors": 0, "consecutive_errors": 0}
    gemini._overview_batch(conn, Model(), [v], stats)
    assert stats["overviews"] == 0 and stats["blocked"] == 1
    # imported by hand: stored, exported as held, offered for writing again, until a person accepts it
    assert I.import_overviews(conn, {"TH": dict(bad, v=v["_hash"])}, "m", {"TH": {"hash": v["_hash"]}})[0] == 1
    ov = export.build_epidemics(conn, "x", export.Names(conn))["overviews"]["TH"]
    assert ov["ai"] is False and ov["pending"] is True and ov["held"] is True
    again = {x["iso"]: x for x in gemini.overviews_pending(conn, C.window_start())}
    assert "TH" in again and NOTE in " ".join(again["TH"]["held"])
    Model.reply = OV_GOOD
    gemini._overview_batch(conn, Model(), [v], stats)
    assert stats["overviews"] == 1
    ov = export.build_epidemics(conn, "x", export.Names(conn))["overviews"]["TH"]
    assert ov["ai"] is True and "held" not in ov
    assert "TH" not in {x["iso"] for x in gemini.overviews_pending(conn, C.window_start())}


# ------------------------------------------------------------------ deaths, severe cases and hospital stays
# A death / severe / hospitalised count written after a country's case count (越南累計120例,其中3例死亡 /
# 越南120例及3例死亡 / Vietnam: 120 cases, 3 deaths) is that country's, as the case count is; moving it to another
# country is held. A total for the whole notice (共3例死亡), a list of countries before it (泰國45例、越南120例,
# 其中3例死亡) and the same number for two countries are not compared.
D1 = "泰國累計45例,其中1例死亡;越南累計120例,其中3例死亡。"
D3 = "泰國累計45例、1例死亡;越南累計120例、3例死亡。"
D4 = "泰國今年累計報告45例登革熱病例,越南累計報告120例,其中3例死亡。"
D5 = "泰國報告45例,越南報告120例及3例死亡。"
D6 = "泰國報告45例;越南報告120例,3例死亡。"
DEATHS = [
    (D1, "Thailand: 45 cases, 3 deaths; Vietnam: 120 cases, 1 death.", "en", True),
    (D1, "Thailand: 45 cases, 1 death; Vietnam: 120 cases, 3 deaths.", "en", False),
    (D1, "泰國45例、3例死亡;越南120例、1例死亡", "zh", True),
    (D1, "泰國45例、1例死亡;越南120例、3例死亡", "zh", False),
    (D3, "Thailand: 45 cases, 3 deaths; Vietnam: 120 cases, 1 death.", "en", True),
    (D3, "Thailand: 45 cases, 1 death; Vietnam: 120 cases, 3 deaths.", "en", False),
    (D4, "Thailand has reported 45 cases including 3 deaths.", "en", True),
    (D4, "泰國累計45例、3例死亡", "zh", True),
    (D4, "Thailand has reported 45 cases; Vietnam 120, including 3 deaths.", "en", False),
    (D4, "越南累計120例、3例死亡", "zh", False),
    (D5, "Thailand reported 45 cases and 3 deaths.", "en", True),
    (D5, "泰國報告45例及3例死亡", "zh", True),
    (D5, "Vietnam reported 120 cases and 3 deaths.", "en", False),
    (D6, "Thailand reported 3 deaths.", "en", True),
    (D6, "泰國3例死亡", "zh", True),
    (D6, "Vietnam reported 3 deaths.", "en", False),
    # word order: the place after the count
    (D1, "45 cases and 3 deaths in Thailand; 120 cases in Vietnam.", "en", True),
    (D1, "45 cases in Thailand; 120 cases and 3 deaths in Vietnam.", "en", False),
    (D1, "3 deaths in Vietnam, 1 in Thailand.", "en", False),
    # severe cases and hospital stays
    ("泰國累計45例,其中5例重症;越南累計120例,其中8例住院。", "Thailand: 45 cases, 8 hospitalised; Vietnam: 120 cases.", "en", True),
    ("泰國累計45例,其中5例重症;越南累計120例,其中8例住院。", "Thailand: 45 cases, 5 severe; Vietnam: 120, 8 hospitalised.", "en", False),
    ("泰國累計45例,重症5例;越南累計120例,死亡7例。", "泰國45例、死亡7例", "zh", True),
    # three countries
    ("泰國累計45例,其中2例死亡;越南累計120例,其中3例死亡;寮國累計30例,其中4例死亡。",
     "Thailand 45 cases (2 deaths), Vietnam 120 (4 deaths), Laos 30 (3 deaths).", "en", True),
    ("泰國累計45例,其中2例死亡;越南累計120例,其中3例死亡;寮國累計30例,其中4例死亡。",
     "Thailand 45 cases (2 deaths); Vietnam 120 (3 deaths); Laos 30 (4 deaths).", "en", False),
    # not compared: the same number for two countries, a total for the notice, a list of countries before it
    ("泰國累計45例,其中3例死亡;越南累計120例,其中3例死亡。", "Thailand: 45 cases, 3 deaths; Vietnam: 120 cases, 3 deaths.", "en", False),
    ("泰國累計3例,其中1例死亡;越南累計45例,其中3例死亡。", "Thailand: 3 cases; Vietnam: 45 cases, 1 death.", "en", False),
    ("泰國累計45例,越南累計120例,共3例死亡。", "Thailand reported 45 cases and 3 deaths.", "en", False),
    ("泰國累計45例,越南累計120例,共3例死亡。", "泰國45例、3例死亡", "zh", False),
    ("泰國45例、越南120例,其中3例死亡。", "Thailand reported 45 cases and 3 deaths.", "en", False),
    (D1, "Thailand and Vietnam reported 45 and 120 cases, with 3 deaths.", "en", False),
    (D1, "Thailand 45 cases, Vietnam 120; 3 deaths in total.", "en", False),
]


@pytest.mark.parametrize("src,text,lang,hold", DEATHS, ids=[f"{l}:{s[:6]}:{t[:30]}" for s, t, l, _h in DEATHS])
def test_summary_death_count_pairing(src, text, lang, hold):
    notes = F.summary_notes(src, text, lang)
    assert bool([n for n in notes if NOTE in n]) is hold, notes


@pytest.mark.parametrize("src,text", [(s, t) for s, t, l, h in DEATHS if l == "en" and h])
def test_translation_death_count_pairing(src, text):
    assert [n for n in F.risk_notes(src, text) if NOTE in n]


OV_DEATHS = ("近兩年 2年 notice_count 2 則\n2026年3月2日 登革熱 泰國累計45例 泰國-登革熱 泰國今年累計45例登革熱確定病例,其中1例死亡。\n"
             "2026年3月9日 登革熱 越南累計120例 越南-登革熱 越南今年累計120例登革熱確定病例,其中3例死亡。")


@pytest.mark.parametrize("zh,en,hold", [
    ("近兩年共2則通報。泰國45例、1例死亡;越南120例、3例死亡。", "2 notices. Thailand: 45 cases, 1 death; Vietnam: 120 cases, 3 deaths.", False),
    ("近兩年共2則通報。泰國45例、3例死亡;越南120例、1例死亡。", "2 notices. Thailand: 45 cases, 1 death; Vietnam: 120 cases, 3 deaths.", True),
    ("近兩年共2則通報。泰國45例、1例死亡;越南120例、3例死亡。", "2 notices. Thailand: 45 cases, 3 deaths; Vietnam: 120 cases, 1 death.", True),
    ("近兩年共2則通報。泰國45例,越南120例及3例死亡。", "2 notices. Thailand reported 45 cases and 3 deaths; Vietnam 120.", True),
], ids=["good", "zh deaths moved", "en deaths moved", "en deaths given to Thailand"])
def test_overview_death_count_pairing(zh, en, hold):
    notes = F.overview_notes(OV_DEATHS, zh, en)
    assert bool([n for n in notes if NOTE in n]) is hold, notes
