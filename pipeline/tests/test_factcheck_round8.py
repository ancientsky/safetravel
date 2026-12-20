"""#53 (round 8): pairing_notes judged a number as a whole: once one mention in the summary / overview / translation
gave it to its own place, year or disease, a later mention that gave it to another one was never looked at
("Thailand reported 45 cases and Vietnam 120 cases. Vietnam's 45 cases were mostly children." passed). Now every
mention is judged on its own, on every entry point (import with and without --check, the Gemini path, the exporter
and `pending`, overviews, travel warnings). A repeat with no owner beside it ("Of these 45 cases"), a second
mention with the right owner, a number the source gives to two places, reordering and leaving out still pass."""
import json
import sys

import pytest

from pipeline import common as C
from pipeline import db, export, factcheck as F, gemini
from pipeline import import_translations as I
from pipeline.tests.test_factcheck_round6 import DESC, GOOD, HEAD, OV_GOOD, OV_SRC, _epid, _th_overview

pytestmark = pytest.mark.factcheck
NOTE = "belongs to"

S = "泰國45例、越南120例。"
D1 = "泰國累計45例,其中1例死亡;越南累計120例,其中3例死亡。"
SEV = "泰國累計45例,其中5例重症;越南累計120例,其中8例住院。"
Y = "2024年120例,2025年45例。"
DIS = "麻疹120例,德國麻疹45例。"
TWO = "泰國45例、寮國45例、越南120例。"
# (Chinese source, text, lang, held?)
REPEATS = [
    # the right pairs first, then one number given to another owner
    (S, "Thailand reported 45 cases and Vietnam 120 cases. Vietnam's 45 cases were mostly children.", "en", True),
    (S, "Thailand: 45 cases; Vietnam: 120 cases. The 120 cases in Thailand were imported.", "en", True),
    (S, "Vietnam 120 cases, Thailand 45. Later, 120 cases were confirmed in Thailand.", "en", True),
    (S, "泰國45例、越南120例。越南45例多為兒童。", "zh", True),
    (S, "泰國45例、越南120例。泰國120例為境外移入。", "zh", True),
    # deaths and severe cases
    (D1, "Thailand: 45 cases, 1 death; Vietnam: 120 cases, 3 deaths. Thailand's 3 deaths were children.", "en", True),
    (D1, "泰國45例、1例死亡;越南120例、3例死亡。泰國3例死亡皆為兒童。", "zh", True),
    (SEV, "Thailand: 45 cases, 5 severe; Vietnam: 120, 8 hospitalised. Vietnam's 5 severe cases recovered.", "en", True),
    # years and diseases as the owner
    (Y, "120 cases in 2024 and 45 in 2025. The 45 cases in 2024 were imported.", "en", True),
    (Y, "2024年120例,2025年45例。2024年45例多為境外移入。", "zh", True),
    ("今年120例,去年45例。", "120 cases this year, 45 last year. This year's 45 cases were mild.", "en", True),
    (DIS, "Measles 120 cases, rubella 45. The 120 rubella cases were imported.", "en", True),
    (DIS, "麻疹120例,德國麻疹45例。德國麻疹120例多為兒童。", "zh", True),
    # a number the source gives to two places, given to a third
    (TWO, "Thailand 45 cases, Laos 45, Vietnam 120. Vietnam's 45 cases were children.", "en", True),
    # what still passes: a repeat with no owner, the right owner again, reordered, left out, two owners
    (S, "Thailand reported 45 cases and Vietnam 120 cases. Of the 45 cases, most were children.", "en", False),
    (S, "Thailand reported 45 cases and Vietnam 120 cases. Of these 45 cases, most were children.", "en", False),
    (S, "Thailand reported 45 cases and Vietnam 120 cases. The 120 cases there were imported.", "en", False),
    (S, "Thailand reported 45 cases and Vietnam 120 cases. Thailand's 45 cases were mostly children.", "en", False),
    (S, "Vietnam 120 cases. Thailand 45. Thailand's 45 cases were mostly children.", "en", False),
    (S, "Thailand reported 45 cases. Thailand's 45 cases were mostly children.", "en", False),
    (S, "泰國45例、越南120例。這45例多為兒童。", "zh", False),
    (S, "越南120例、泰國45例。泰國45例多為兒童。", "zh", False),
    (TWO, "Thailand 45 cases, Laos 45, Vietnam 120. Laos' 45 cases were children.", "en", False),
    (D1, "Thailand: 45 cases, 1 death; Vietnam: 120 cases, 3 deaths. The 3 deaths were adults.", "en", False),
    ("泰國累計45例,越南累計120例,共3例死亡。", "Thailand 45 cases, Vietnam 120; 3 deaths in total. The 3 deaths were adults.",
     "en", False),
    ("泰國1,234例,越南567例。", "Thailand about 1,200 cases, Vietnam about 570. Thailand's 1,200 cases were mild.", "en", False),
    # not compared: a source that shares its numbers out (分別)
    ("泰國及越南分別45例及120例。", "Thailand and Vietnam reported 45 and 120 cases respectively. Vietnam's 45 were mild.",
     "en", False),
    # a number that names a type or level is no count (type 2, 2級): real CDC texts
    ("cVDPV2新增3國共7例,分別為奈及利亞4例、查德2例、索馬利亞1例;環境樣本查德2件。",
     "Circulating vaccine-derived poliovirus type 2 (cVDPV2) cases increased by seven across three countries: Nigeria (4), "
     "Chad (2) and Somalia (1).", "en", False),
    ("爰將古巴旅遊疫情建議等級提升至第2級。歐洲19例,分布於西班牙(12)、義大利(5)及德國(2)。", "美國將古巴旅遊建議升至2級,歐洲19例", "zh",
     False),
]


@pytest.mark.parametrize("src,text,lang,hold", REPEATS, ids=[f"{l}:{t[:40]}" for _s, t, l, _h in REPEATS])
def test_summary_repeat_pairing(src, text, lang, hold):
    notes = F.summary_notes(src, text, lang)
    assert bool([n for n in notes if NOTE in n]) is hold, notes
    if not hold:
        assert notes == [], notes


@pytest.mark.parametrize("src,text", [(s, t) for s, t, l, h in REPEATS if l == "en" and h])
def test_translation_repeat_pairing(src, text):
    assert [n for n in F.risk_notes(src, text) if NOTE in n]


def test_note_names_the_later_mention():
    assert F.summary_notes(S, REPEATS[0][1], "en") == ["45 belongs to 泰國 in the Chinese source, to 越南 in the English"]
    assert F.summary_notes(TWO, REPEATS[13][1], "en") == [
        "45 belongs to 泰國、寮國 in the Chinese source, to 越南 in the English"]


@pytest.mark.parametrize("zh,en,hold", [
    ("近兩年共2則通報。泰國今年45例、越南120例。越南45例多為兒童。", "2 notices. Thailand 45 cases this year, Vietnam 120.", True),
    ("近兩年共2則通報。泰國今年45例、越南120例。", "2 notices. Thailand 45 cases this year, Vietnam 120. Vietnam's 45 cases were children.",
     True),
    ("近兩年共2則通報。泰國今年45例、越南120例。這45例多為兒童。",
     "2 notices. Thailand 45 cases this year, Vietnam 120. Of these 45 cases, most were children.", False),
], ids=["zh repeat", "en repeat", "repeat without owner"])
def test_overview_from_several_notices_repeat(zh, en, hold):
    notes = F.overview_notes(OV_SRC, zh, en)
    assert bool([n for n in notes if NOTE in n]) is hold, notes


# ------------------------------------------------------------------ every entry point
BAD_EN = dict(GOOD, summary_en=GOOD["summary_en"] + " Vietnam's 45 cases were mostly children.")
BAD_ZH = dict(GOOD, summary_zh=GOOD["summary_zh"] + "。越南45例多為兒童")
BAD_DESC = dict(GOOD, description_en=GOOD["description_en"] + " The 120 cases in Thailand were imported.")
OK_REPEAT = dict(GOOD, summary_en=GOOD["summary_en"] + " Of these 45 cases, most were children.",
                 description_en=GOOD["description_en"] + " Thailand's 45 cases were mostly children.")
BADS = [BAD_EN, BAD_ZH, BAD_DESC]
BAD_IDS = ["summary_en repeat", "summary_zh repeat", "description repeat"]


def test_repeat_with_right_or_no_owner_passes(conn):
    h = _epid(conn)
    assert F.digest_checks(HEAD, DESC, OK_REPEAT) == []
    assert I.import_translations(conn, [dict(OK_REPEAT, hash=h)], "m")[:2] == (1, 0)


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
def test_gemini_path_blocks_a_repeat(conn, bad):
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


@pytest.mark.parametrize("bad", BADS, ids=BAD_IDS)
def test_stored_repeat_is_held_and_offered_again(conn, tmp_path, bad):
    from pipeline import pending
    h = _epid(conn)
    db.put_translation(conn, h, model="legacy",
                       **{k: bad[k] for k in ("headline_en", "summary_zh", "summary_en", "description_en")})
    out = tmp_path / "out"
    out.mkdir()
    export.export_all(conn, out)
    it = {x["id"]: x for x in json.loads((out / "epidemics.json").read_text(encoding="utf-8"))["items"]}["e1"]
    assert it["ai"] is False and it["headline_en"] == HEAD
    again = {x["hash"]: x for x in pending.pending_translations(conn)}
    assert h in again and NOTE in " ".join(again[h]["held"])
    assert db.get_translations(conn)[h]["summary_en"] == bad["summary_en"]  # never edited by the check


OV_BADS = [dict(OV_GOOD, en=OV_GOOD["en"] + " Vietnam's 45 cases were mostly children."),
           dict(OV_GOOD, zh=OV_GOOD["zh"] + "越南45例多為兒童。")]


@pytest.mark.parametrize("bad", OV_BADS, ids=["en repeat", "zh repeat"])
def test_overview_paths_hold_a_repeat(conn, bad):
    v = _th_overview(conn)

    class Model:
        model = "m"
        reply = bad

        def generate_json(self, system, user, schema):
            return [dict(self.reply, iso="TH")]

    stats = {"overviews": 0, "errors": 0, "consecutive_errors": 0}
    gemini._overview_batch(conn, Model(), [v], stats)
    assert stats["overviews"] == 0 and stats["blocked"] == 1
    assert I.import_overviews(conn, {"TH": dict(bad, v=v["_hash"])}, "m", {"TH": {"hash": v["_hash"]}})[0] == 1
    ov = export.build_epidemics(conn, "x", export.Names(conn))["overviews"]["TH"]
    assert ov["ai"] is False and ov["held"] is True
    again = {x["iso"]: x for x in gemini.overviews_pending(conn, C.window_start())}
    assert "TH" in again and NOTE in " ".join(again["TH"]["held"])


def test_travel_warning_repeat_is_held(conn):
    from pipeline import mofa
    zh = "泰國今年累計45例登革熱,越南120例。"
    bad = "Thailand has reported 45 dengue cases this year and Vietnam 120. Vietnam's 45 cases were children."
    assert [c for c in I.warning_checks([{"hash": "w1", "kind": "summary", "zh": zh, "en": bad}])
            if NOTE in " ".join(c["notes"])]
    conn.execute("INSERT INTO mofa_translations(hash, kind, zh, en, model, created_at) VALUES('w1','summary',?,?,'m','x')",
                 (zh, bad))
    conn.commit()
    assert "w1" in mofa.held_translations(conn)


# An opening phrase names the owner of the clause after its comma (In Vietnam, 45 cases ...). The English text was
# split at every comma, so such a count had no owner and was never compared.
LEADS = [
    (S, "In Vietnam, 45 cases were reported.", True),
    (S, "Thailand reported 45 cases and Vietnam 120. In Vietnam, 45 cases were children.", True),
    (S, "Thailand reported 45 cases, and in Thailand, 120 were also reported.", True),
    (S, "For Vietnam, the figure was 45.", True),
    (S, "Across Thailand, 120 cases were logged.", True),
    (Y, "In 2024, 45 cases were reported.", True),
    (DIS, "For rubella, 120 cases were reported.", True),
    (TWO, "In Vietnam, 45 cases were reported.", True),
    # the right owner, the clause's own owner, lists, totals and spans still pass
    (S, "In Thailand, 45 cases were reported; in Vietnam, 120 cases were reported.", False),
    (S, "In Thailand, 45 cases were reported, and in Vietnam, 120.", False),
    (S, "In Vietnam, Thailand's 45 cases drew attention.", False),
    (S, "In Vietnam, 120 cases were reported, compared with 45 in Thailand.", False),
    (S, "In Thailand and Vietnam, 45 and 120 cases were reported respectively.", False),
    (S, "In Thailand, Vietnam and Laos, 45 cases were reported.", False),
    (S, "In total, 165 cases were reported, 45 of them in Thailand.", False),
    (S, "In 2 weeks, Vietnam reported 120 cases.", False),
    (TWO, "In Laos, 45 cases were reported.", False),
    (Y, "In 2024, 120 cases were reported, compared with 45 in 2025.", False),
    (Y, "Since 2025, 120 cases have been reported.", False),
    (DIS, "For measles, 120 cases were reported; for rubella, 45.", False),
]


@pytest.mark.parametrize("src,text,hold", LEADS, ids=[t[:44] for _s, t, _h in LEADS])
def test_opening_phrase_owns_the_clause(src, text, hold):
    for notes in (F.summary_notes(src, text, "en"), F.risk_notes(src, text)):
        assert bool([n for n in notes if NOTE in n]) is hold, notes
