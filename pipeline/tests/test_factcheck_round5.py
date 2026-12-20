"""#53 (round 5): the fact check against meaning flips without a changed number (negation, permission, ruled out /
confirmed, still / no longer, higher / lower, before / after, time limits), attribution (areas, years, diseases),
places (a country dropped from a list, another notice's translation), CDC level words, rates, form (empty English,
English that is the Chinese, HTML entities), and the false alarms that held good English back: each real pair that
was held is a row that must pass, next to a near miss that must still be held. Every entry point uses the same
rules: import (with and without --check), the Gemini path, the exporter, MOFA warnings, summaries and overviews in
both languages. Also the review worksheet (`review --out`)."""
import json
import sys

import pytest

from pipeline import common as C
from pipeline import db, export, factcheck as F, gemini
from pipeline import import_translations as I

pytestmark = pytest.mark.factcheck


# ------------------------------------------------------------------ adversarial rows: (zh, en, held?)
FLIPS = [
    # negation / polarity without a number
    ("檢驗結果為陰性。", "The test result was positive.", True),
    ("檢驗結果為陰性。", "The test result was negative.", False),
    ("旅客不得攜帶肉品入境。", "Travellers may bring meat products into the country.", True),
    ("旅客得攜帶肉品入境。", "Travellers must not bring meat products into the country.", True),
    ("入境旅客無須隔離。", "Arriving travellers must quarantine.", True),
    ("入境旅客無須隔離。", "Arriving travellers do not need to quarantine.", False),
    ("入境旅客須隔離。", "Arriving travellers do not need to quarantine.", True),
    ("該國禁止外籍旅客入境。", "The country allows foreign travellers to enter.", True),
    ("該國允許外籍旅客入境。", "The country prohibits foreign travellers from entering.", True),
    ("該病例未出現症狀。", "The case developed symptoms.", True),
    ("該病例已出現症狀。", "The case did not develop symptoms.", True),
    ("已排除感染。", "Infection has been confirmed.", True),
    ("已確診感染。", "Infection has been ruled out.", True),
    ("當局已解除旅遊警示。", "Authorities have issued a travel warning.", True),
    ("當局已發布旅遊警示。", "Authorities have lifted the travel warning.", True),
    ("疫情持續上升。", "The outbreak continues to decline.", True),
    ("疫情持續下降。", "The outbreak continues to rise.", True),
    ("發生率高於去年。", "The incidence is lower than last year.", True),
    ("發生率低於去年。", "The incidence is higher than last year.", True),
    ("該國仍有疫情。", "The country no longer has an outbreak.", True),
    ("該國已無疫情。", "The country still has an outbreak.", True),
    ("不排除人傳人。", "Human-to-human transmission has been ruled out.", True),
    ("並非無人傳人可能。", "There is no possibility of human-to-human transmission.", True),
    ("病例未曾出國。", "The case had travelled abroad.", True),
    ("尚未發現人傳人。", "Human-to-human transmission has been found.", True),
    # time limits, before / after, qualifiers
    ("該措施至12月31日為止。", "The measure is in force from 31 December.", True),
    ("自12月1日起實施。", "In force until 1 December.", True),
    ("證明效期為10年。", "The certificate is valid for 10 months.", True),
    ("須於入境前接種。", "Must be vaccinated after arrival.", True),
    ("須於入境後14天內就醫。", "See a doctor within 14 days before arrival.", True),
    ("14天以內", "more than 14 days", True),
    ("滿6個月以上嬰兒可接種。", "Infants under 6 months can be vaccinated.", True),
    ("未滿6個月嬰兒不可接種。", "Infants over 6 months cannot be vaccinated.", True),
    ("65歲以上長者風險高。", "People under 65 are at high risk.", True),
    # attribution: areas, countries, diseases, years
    ("北部報告30例,南部報告12例。", "The south reported 30 cases and the north 12.", True),
    ("泰國120例,越南35例。", "Vietnam 120 cases, Thailand 35.", True),
    ("麻疹120例,德國麻疹35例。", "Rubella 120 cases, measles 35.", True),
    ("2024年120例,2025年35例。", "120 cases in 2025 and 35 in 2024.", True),
    # places: a country dropped from a list, another notice's translation
    ("泰國及越南報告病例。", "Thailand reported cases.", True),
    ("泰國及越南報告病例。", "Thailand and Viet Nam reported cases.", False),
    ("泰國累計15例。", "Japan reported 40 cases of dengue.", True),
    ("伊拉克今年累計231例克里米亞-剛果出血熱。", "Iraq: 231 cases of Crimean-Congo haemorrhagic fever this year.", False),
    ("伊拉克今年累計231例克里米亞-剛果出血熱。", "Congo: 231 cases of Crimean-Congo haemorrhagic fever this year.", True),
    ("墨西哥多個州報告病例。", "Several Mexican states reported cases.", False),
    # CDC level words
    ("該國為第一級注意。", "The country is at Level 2 Alert.", True),
    ("該國為第一級注意。", "The country is at Watch level.", False),
    ("該國為第二級警示。", "The country is at Level 2 Watch.", True),
    ("該國為第二級警示。", "The country is at Level 1 Watch.", True),
    ("當局啟動三級警戒。", "Authorities raised a Level 3 alert.", False),   # another country's alert, not CDC's
    # units, rates, contacts
    ("請撥打+66-2-123-4567。", "Call +66-2-123-4576.", True),
    ("詳見www.cdc.gov.tw。", "See www.cdc.gov.com.", True),
    ("每劑500毫克。", "Each dose is 500 mL.", True),
    ("每劑5毫升。", "Each dose is 5 mg.", True),
    ("隔離21天。", "Quarantine for 21 months.", True),
    ("致死率為2%。", "The fatality rate is 2 per 100,000.", True),
    ("發生率為每10萬人5例。", "The incidence is 5%.", True),
    ("發生率為每10萬人5例。", "The incidence is 5 per 1,000.", True),
    ("發生率為每10萬人5例。", "The incidence is 5 per 100,000.", False),
    # number forms
    ("累計15例。", "Fifty cases in total.", True),
    ("累計15例。", "Fifteen cases in total.", False),
    ("累計15例。", "Sixteen cases in total.", True),
    ("第3例", "the fourth case", True),
    ("5至10例", "5 to 12 cases", True),
    ("累計１５例。", "16 cases in total.", True),
    ("全球1.5億人", "150 million people", False),
    ("全球1.5億人", "1.5 billion people", True),          # 1.5億 is 150 million
    ("第三級", "Level III", False),
    ("第三級", "Level II", True),
    ("累計15\n例。", "16 cases.", True),
    ("累計1\n5例。", "1 case.", True),
    ("累計3萬例", "3 million cases", True),
    ("累計3百萬例", "3 million cases", False),
    ("累計3百萬例", "300 million cases", True),
    # form: entities, empty, untranslated
    ("累計15例。", "16&nbsp;cases.", True),
    ("累計15例。", "&#49;&#54; cases.", True),
    ("累計15例。", "", True),
    ("累計15例。", "累計15例。", True),
    ("泰國累計15例,無死亡。", "Thailand reported 15 cases, with deaths.", True),
    ("累計15例死亡。", "15 cases, none fatal.", True),
]


@pytest.mark.parametrize("zh,en,hold", FLIPS, ids=[f"{z[:14]} → {e[:30]}" for z, e, _ in FLIPS])
def test_flips_and_forms(zh, en, hold):
    notes = F.risk_notes(zh, en)
    assert bool(notes) is hold, notes


# ------------------------------------------------------------------ the 10 held translations + IQ: real pair passes,
# the near miss is still held
REAL = [
    ("丹麥-梅毒 8百萬", "2022年新增報告8百萬例梅毒病例及70萬例先天性梅毒病例。",
     "In 2022, 8 million new syphilis cases and 700,000 congenital syphilis cases were reported.",
     "In 2022, 800 million new syphilis cases and 700,000 congenital syphilis cases were reported."),
    ("索馬利亞-小兒麻痺 cVDPV2 1件", "cVDPV2新增索馬利亞1例;環境樣本部分,新增索馬利亞cVDPV2 1件。",
     "cVDPV2 added 1 case in Somalia. For environmental samples, cVDPV2 added 1 sample in Somalia.",
     "cVDPV2 added 1 case in Somalia. For environmental samples, cVDPV2 added 21 samples in Somalia."),
    ("德國-玻那 BoDV-1天然宿主", "鼩鼱被認為是BoDV-1天然宿主,經由排泄物及唾液傳播病毒。",
     "Shrews are considered the natural host of BoDV-1, and the virus is transmitted through excreta and saliva.",
     "Shrews are not the natural host of BoDV-1, and the virus is transmitted through excreta and saliva."),
    ("新型A型流感 H1N2 1C", "病毒於歐洲由禽類跨物種傳播至豬隻形成H1N2 1C譜系,自2011-24年間報告至少29例人類感染事件。",
     "In Europe the virus crossed from birds to pigs, forming the H1N2 1C lineage; at least 29 human infections "
     "were reported in 2011–24.",
     "In Europe the virus crossed from birds to pigs, forming the H1N2 1C lineage; at least 21 human infections "
     "were reported in 2011–24."),
    ("M痘 東南亞區0例", "東地中海區2例及東南亞區0例。",
     "Eastern Mediterranean Region 2, and South-East Asia Region 0.",
     "Eastern Mediterranean Region 2, and South-East Asia Region 10."),
    ("M痘 ACAM2000天花疫苗", "美國FDA於8/29核准ACAM2000天花疫苗擴大適應症,可用於M痘高風險族群之預防感染。",
     "On 29 August, the US FDA approved an expanded indication for the ACAM2000 smallpox vaccine, for use in "
     "preventing mpox infection in high-risk groups.",
     "On 29 August, the US FDA approved an expanded indication for the ACAM3000 smallpox vaccine, for use in "
     "preventing mpox infection in high-risk groups."),
    ("百日咳 近百年", "累計報告25,012例病例,其中5例死亡,為近百年來最嚴峻之疫情。",
     "25,012 cases have been reported cumulatively, including 5 deaths. This is the most severe outbreak in nearly "
     "100 years.",
     "25,012 cases have been reported cumulatively, including 5 deaths. This is the most severe outbreak since 2011."),
    ("百日咳 前3月", "7月新增近7.5萬例病例,相較前3月報告8至9萬餘例已有緩和趨勢。",
     "75,000-plus cases were added in July, a trend of easing compared with the 80,000 to 90,000-plus reported in "
     "the previous three months.",
     "75,000-plus cases were added in July, a trend of easing compared with the 80,000 to 90,000-plus reported in "
     "March."),
    ("非洲-麻疹 137~3千", "14國報告137~3千例不等。", "14 countries reported between 137 and 3,000 cases each.",
     "14 countries reported between 137,000 and 3,000 cases each."),
    ("歐洲-百日咳 2.5餘萬", "並超過去年全年報告2.5餘萬例。",
     "exceeding the over 25,000 cases reported in the whole of last year.",
     "exceeding the over 2,500 cases reported in the whole of last year."),
    ("中國-百日咳 3.6及3.4萬", "2022及2023年上升至3.6及3.4萬例。", "this rose to 36,000 in 2022 and 34,000 in 2023.",
     "this rose to 3.6 in 2022 and 34,000 in 2023."),
    ("辛巴威-炭疽 40餘萬劑", "並投入40餘萬劑動物疫苗控制疫情。",
     "and deployed more than 400,000 animal vaccine doses to control the outbreak.",
     "and deployed more than 40,000 animal vaccine doses to control the outbreak."),
]


@pytest.mark.parametrize("label,zh,good,near", REAL, ids=[r[0] for r in REAL])
def test_real_false_alarms_pass_and_near_misses_hold(label, zh, good, near):
    assert F.risk_notes(zh, good) == []
    assert F.risk_notes(zh, near), near


IQ_SRC = ("2025年9月3日 伊拉克今年累計231例克里米亞-剛果出血熱,36例死亡,北部新增2例 "
          "2025年6月18日 喬治亞南部薩姆茨赫-賈瓦赫蒂區今年迄今報告3例,該國已針對該區大型牲畜場域進行殺蟎劑處理,以減少蜱蟲數量。 "
          "2025年4月23日 伊拉克今年迄今共8省報告19例,其中2例死亡")
IQ_ZH = "近兩年共 3 則疫情通報,全為克里米亞-剛果出血熱。2025 年 9 月通報今年累計 231 例、36 例死亡,北部新增 2 例。"
IQ_EN = ("3 notices in the past two years, all on Crimean-Congo haemorrhagic fever. The latest, in September 2025, "
         "reported 231 cases and 36 deaths for the year, with 2 new cases in the north. Counts rose steadily from 19 "
         "cases in April.")


def test_iq_overview_purpose_clause_is_not_a_trend():
    """以減少蜱蟲數量 says what spraying is for, not that cases fell: the overview's "Counts rose" is supported."""
    assert F.overview_notes(IQ_SRC, IQ_ZH, IQ_EN) == []
    # a real fall in the source still contradicts "rose", in either language
    fell = IQ_SRC.replace("以減少蜱蟲數量", "病例數減少")
    assert F.overview_notes(fell, IQ_ZH, IQ_EN)
    assert F.overview_notes(IQ_SRC.replace("北部新增2例", "疫情轉為下降"), IQ_ZH.replace("北部新增 2 例", "病例持續上升"), IQ_EN)
    # and a country the source never names is still caught in the overview
    assert F.overview_notes(IQ_SRC, IQ_ZH, IQ_EN.replace("in the north", "in Congo"))


# ------------------------------------------------------------------ summaries and overviews, both languages
SRC = "日本今年累計45例麻疹確定病例,無死亡病例,入境旅客無須隔離,疫情持續下降,檢驗結果為陰性。"
SUMMARY = [
    ("en", "Japan: 45 measles cases, no deaths.", False),
    ("en", "Japan: 45 measles cases, 2 deaths.", True),
    ("en", "Japan: measles cases rising.", True),
    ("en", "Japan: travellers must quarantine.", True),
    ("en", "Japan: tests positive.", True),
    ("en", "Thailand: 45 measles cases.", True),
    ("zh", "日本累計45例麻疹,無死亡。", False),
    ("zh", "日本麻疹疫情上升。", True),
    ("zh", "日本入境旅客須隔離。", True),
    ("zh", "日本檢驗陽性。", True),
    ("zh", "泰國累計45例麻疹。", True),
]


@pytest.mark.parametrize("lang,text,hold", SUMMARY, ids=[f"{l}:{t[:24]}" for l, t, _ in SUMMARY])
def test_summary_flips(lang, text, hold):
    assert bool(F.summary_notes(SRC, text, lang)) is hold, F.summary_notes(SRC, text, lang)


@pytest.mark.parametrize("lang,text,hold", SUMMARY, ids=[f"{l}:{t[:24]}" for l, t, _ in SUMMARY])
def test_overview_flips(lang, text, hold):
    zh, en = (text, "Japan: 45 measles cases, no deaths.") if lang == "zh" else ("日本累計45例麻疹,無死亡。", text)
    assert bool(F.overview_notes(SRC, zh, en)) is hold, F.overview_notes(SRC, zh, en)


# ------------------------------------------------------------------ every entry point: a negation-only flip
HEAD, DESC = "日本-麻疹", "日本今年截至10/1累計報告1,234例確定病例,不排除人傳人,入境旅客無須隔離。"
GOOD = {"headline_en": "Japan – Measles", "summary_zh": "日本累計1,234例麻疹,不排除人傳人",
        "summary_en": "Japan: 1,234 measles cases; human-to-human spread not ruled out.",
        "description_en": "As of 1 October, Japan has reported 1,234 confirmed cases this year; human-to-human "
                          "transmission cannot be ruled out, and arriving travellers do not need to quarantine."}
FLIP_DESC = dict(GOOD, description_en=GOOD["description_en"].replace("cannot be ruled out", "has been ruled out"))
FLIP_QUAR = dict(GOOD, description_en=GOOD["description_en"].replace("do not need to quarantine", "must quarantine"))
FLIP_SUM_EN = dict(GOOD, summary_en="Japan: 1,234 measles cases; human-to-human spread ruled out.")
FLIP_SUM_ZH = dict(GOOD, summary_zh="日本累計1,234例麻疹,已排除人傳人")
BADS = [FLIP_DESC, FLIP_QUAR, FLIP_SUM_EN, FLIP_SUM_ZH]
BAD_IDS = ["description ruled out", "description must quarantine", "summary_en ruled out", "summary_zh 已排除"]


def _epid(conn, eid="e1", head=HEAD, desc=DESC, isos="JP"):
    h = C.sha1(head, desc)
    conn.execute("INSERT INTO epidemics(id,content_hash,row_hash,effective,headline,description,disease,isos,url,"
                 "is_global) VALUES(?,?,?,?,?,?,?,?,?,0)",
                 (eid, h, "r", "2026-10-02T08:00:00+08:00", head, desc, "麻疹", isos,
                  f"https://www.cdc.gov.tw/Bulletin/Detail/{eid}"))
    conn.commit()
    return h


def test_good_translation_passes_every_check(conn):
    h = _epid(conn)
    assert F.digest_checks(HEAD, DESC, GOOD) == []
    assert I.import_translations(conn, [dict(GOOD, hash=h)], "m")[:2] == (1, 0)


@pytest.mark.parametrize("bad", BADS, ids=BAD_IDS)
def test_cli_import_check_lists_and_import_blocks(conn, root, tmp_path, monkeypatch, capsys, bad):
    h = _epid(conn)
    f = tmp_path / "out.json"
    f.write_text(json.dumps([dict(bad, hash=h)], ensure_ascii=False), encoding="utf-8")
    dbf = str(root / "data" / "safetravel.db")
    monkeypatch.setattr(sys, "argv", ["x", "translations", str(f), "--db", dbf, "--check"])
    with pytest.raises(SystemExit) as ex:
        I.main()
    assert ex.value.code == 1 and "blocked 1" in capsys.readouterr().out
    monkeypatch.setattr(sys, "argv", ["x", "translations", str(f), "--db", dbf])
    I.main()
    assert "imported 0" in capsys.readouterr().out
    assert h not in db.get_translations(db.connect(dbf))


@pytest.mark.parametrize("bad", BADS, ids=BAD_IDS)
def test_gemini_path_blocks_a_flip(conn, bad):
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
def test_exporter_holds_a_stored_flip(conn, tmp_path, bad):
    h = _epid(conn)
    db.put_translation(conn, h, model="legacy",
                       **{k: bad[k] for k in ("headline_en", "summary_zh", "summary_en", "description_en")})
    out = tmp_path / "out"
    out.mkdir()
    export.export_all(conn, out)
    it = {x["id"]: x for x in json.loads((out / "epidemics.json").read_text(encoding="utf-8"))["items"]}["e1"]
    assert it["ai"] is False and it["headline_en"] == HEAD
    assert h in {x["hash"] for x in I.held_items(conn)}


def test_mofa_warning_flip_held(conn):
    from pipeline import mofa
    zh = "該國禁止外籍旅客入境,入境旅客須隔離14天"
    h = mofa.text_hash(zh)
    conn.execute("INSERT INTO mofa_translations(hash,kind,zh,en,model,created_at) VALUES(?,?,?,?,?,?)",
                 (h, "summary", zh, "The country allows foreign travellers to enter; arrivals quarantine for 14 days",
                  "legacy", C.iso_ts()))
    countries = {"XX": {"source": "mofa", "name_zh": "某國", "name_en": "X", "summary_zh": zh, "areas": []}}
    assert mofa.apply_translations(conn, countries) == 1 and "summary_en" not in countries["XX"]
    assert I.warning_checks([{"hash": h, "zh": zh, "en": "Foreigners may enter; arrivals need not quarantine"}])



def _jp_overview(conn):
    _epid(conn)
    I.import_translations(conn, [dict(GOOD, hash=C.sha1(HEAD, DESC))], "m")
    return gemini._overview_inputs(conn, C.window_start())["JP"]


OV_GOOD = {"zh": "近兩年共 1 則疫情通報。日本今年累計1,234例麻疹,不排除人傳人,入境旅客無須隔離。",
           "en": "1 notice in the past two years. Japan has reported 1,234 measles cases this year; human-to-human "
                 "transmission cannot be ruled out and arriving travellers do not need to quarantine."}
OV_BADS = [dict(OV_GOOD, en=OV_GOOD["en"].replace("cannot be ruled out", "has been ruled out")),
           dict(OV_GOOD, zh=OV_GOOD["zh"].replace("無須隔離", "須隔離"))]


@pytest.mark.parametrize("bad", OV_BADS, ids=["en ruled out", "zh must quarantine"])
def test_overview_paths_hold_a_flip(conn, bad):
    v = _jp_overview(conn)

    class Model:
        model = "m"
        reply = bad

        def generate_json(self, system, user, schema):
            return [dict(self.reply, iso="JP")]

    stats = {"overviews": 0, "errors": 0, "consecutive_errors": 0}
    gemini._overview_batch(conn, Model(), [v], stats)
    assert stats["overviews"] == 0 and stats["blocked"] == 1
    # imported by hand: stored, exported as held (its own label, not "updating"), until a person accepts it
    assert I.import_overviews(conn, {"JP": dict(bad, v=v["_hash"])}, "m", {"JP": {"hash": v["_hash"]}})[0] == 1  # "v": #55
    ov = export.build_epidemics(conn, "x", export.Names(conn))["overviews"]["JP"]
    assert ov["ai"] is False and ov["pending"] is True and ov["held"] is True
    Model.reply = OV_GOOD
    gemini._overview_batch(conn, Model(), [v], stats)
    assert stats["overviews"] == 1
    ov = export.build_epidemics(conn, "x", export.Names(conn))["overviews"]["JP"]
    assert ov["ai"] is True and "held" not in ov


# ------------------------------------------------------------------ explanations and the review worksheet
def test_explain_note_is_bilingual_with_fragments():
    zh, en, frags = F.explain_note("place 印尼 in the Chinese, not in the English")
    assert "印尼" in zh and "Indonesia" not in zh and "印尼" in frags and en
    note = F.risk_notes("累計1,234例。", "1,324 cases in total.")
    zh, en, frags = F.explain_note(next(n for n in note if "1324" in n))
    assert "1324" in "".join(frags) and "1324" in zh and "1324" in en and zh != en


def _held_db(conn):
    h = _epid(conn, desc=DESC + "<script>alert(1)</script>")
    db.put_translation(conn, h, model="legacy", **{k: FLIP_DESC[k] for k in
                                                     ("headline_en", "summary_zh", "summary_en", "description_en")})
    return h


def test_worksheet_html_is_escaped_and_offline(conn, tmp_path):
    _held_db(conn)
    entries = I.worksheet_items(conn)
    assert len(entries) == 1 and entries[0]["command"].startswith("python -m pipeline.import_translations review --accept")
    p = I.write_worksheet(tmp_path / "w.html", entries)
    s = p.read_text(encoding="utf-8")
    assert "<script>alert(1)</script>" not in s and "&lt;script&gt;" in s
    assert "http://" not in s.split("<body", 1)[0] and "<link" not in s and "src=" not in s   # nothing to fetch
    assert "ruled out" in s and "<mark>" in s
    assert conn.execute("SELECT COUNT(*) FROM translation_reviews").fetchone()[0] == 0     # nothing accepted


def test_worksheet_csv_has_bom_and_refuses_web(conn, root, tmp_path):
    _held_db(conn)
    p = I.write_worksheet(tmp_path / "w.csv", I.worksheet_items(conn))
    b = p.read_bytes()
    assert b.startswith(b"\xef\xbb\xbf") and "排除" in b.decode("utf-8-sig")
    target = I.ROOT / "web" / "data" / "review-worksheet-never-written.html"   # the repository's published tree
    with pytest.raises(SystemExit):
        I.write_worksheet(target, I.worksheet_items(conn))
    assert not target.exists()


def test_review_out_cli(conn, root, tmp_path, monkeypatch, capsys):
    _held_db(conn)
    dbf = str(root / "data" / "safetravel.db")
    out = tmp_path / "ws.html"
    monkeypatch.setattr(sys, "argv", ["x", "review", "--db", dbf, "--out", str(out)])
    I.main()
    assert f"review worksheet: {out}" in capsys.readouterr().out and out.is_file()
