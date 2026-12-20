"""#53 (round 4): adversarial number cases for translations, digest summaries and country AI overviews. Each row is a
CDC Chinese source and a text written from it; `hold` says whether the fact check must hold it back (should-hold) or
let it through (should-pass: a faithful paraphrase). Run through the same entry points the importer, the Gemini job
and the exporter use (factcheck.digest_checks, factcheck.overview_notes)."""
import pytest

from pipeline import factcheck as F

pytestmark = pytest.mark.factcheck

HEAD = "美國-麻疹"
DESC = ("美國今(2026)年截至12/16累計2,746例麻疹確定病例，其中16例死亡，病例數較去年同期上升3倍；"
        "逾半數病例為5歲以下兒童，疫苗接種率約92.5%，已有逾300例住院。")
GOOD_EN = ("As of December 16, the United States has reported 2,746 confirmed measles cases this year, 16 of them fatal; "
           "cases are up threefold on last year. More than half of the cases are children under 5, vaccination "
           "coverage is about 92.5%, and more than 300 people have been hospitalised.")


def _sub(old, new, text=GOOD_EN):
    assert old in text, old
    return text.replace(old, new)


# (label, Chinese source, English description, hold?)
TRANSLATION = [
    ("faithful translation", DESC, GOOD_EN, False),
    ("full-width digits, same number", DESC, _sub("2,746", "２,７４６"), False),
    ("full-width digits, other number", DESC, _sub("2,746", "２,７６４"), True),
    ("decimal swapped (92.5 → 95.2)", DESC, _sub("92.5%", "95.2%"), True),
    ("thousands separator read as a decimal (2,746 → 2.746)", DESC, _sub("2,746", "2.746"), True),
    ("number moved to another noun (cases ↔ deaths)", DESC,
     _sub("2,746 confirmed measles cases this year, 16 of them fatal", "16 confirmed measles cases this year, and 2,746 deaths"), True),
    ("number dropped", DESC, _sub(", 16 of them fatal", ""), True),
    ("number added", DESC, _sub("hospitalised.", "hospitalised and 120 admitted to intensive care."), True),
    ("qualifier reversed (逾300 → up to 300)", DESC, _sub("more than 300 people", "up to 300 people"), True),
    ("qualifier reversed (逾300 → nearly 300)", DESC, _sub("more than 300 people", "nearly 300 people"), True),
    ("qualifier dropped (逾300 → 300): a paraphrase", DESC, _sub("more than 300 people", "300 people"), False),
    ("date day changed (12/16 → December 19)", DESC, _sub("December 16", "December 19"), True),
    ("date written 16 Dec", DESC, _sub("As of December 16", "As of 16 Dec"), False),
    ("date written 16/12 (day first)", DESC, _sub("As of December 16", "As of 16/12"), False),
    ("year added for 今年: a paraphrase", DESC, _sub("this year", "in 2026"), False),
    ("percent turned into a count", DESC, _sub("about 92.5%", "about 92.5 people"), True),
    # Chinese numerals and magnitudes
    ("三十例 → 13 cases", "泰國今年累計三十例。", "Thailand has reported 13 cases this year.", True),
    ("三十例 → 30 cases", "泰國今年累計三十例。", "Thailand has reported 30 cases this year.", False),
    ("三十例 → thirty cases", "泰國今年累計三十例。", "Thailand has reported thirty cases this year.", False),
    ("兩千人 → 200 people", "約兩千人接受隔離。", "About 200 people are in quarantine.", True),
    ("兩千人 → 2,000 people", "約兩千人接受隔離。", "About 2,000 people are in quarantine.", False),
    ("兩千人 → two thousand", "約兩千人接受隔離。", "About two thousand people are in quarantine.", False),
    ("1.2萬 → 120,000", "印尼累計1.2萬例。", "Indonesia has reported 120,000 cases.", True),
    ("1.2萬 → 12,000", "印尼累計1.2萬例。", "Indonesia has reported 12,000 cases.", False),
    ("1.2萬 → 12 thousand", "印尼累計1.2萬例。", "Indonesia has reported 12 thousand cases.", False),
    ("1.5億 → 15 million", "全球累計1.5億人感染。", "150 million... no: 15 million people infected worldwide.".split(": ")[1], True),
    ("1.5億 → 150 million", "全球累計1.5億人感染。", "150 million people infected worldwide.", False),
    ("１２例 (full-width source) → 21", "新增１２例。", "21 new cases.", True),
    ("１２例 (full-width source) → 12", "新增１２例。", "12 new cases.", False),
    ("第二級 → Level 3", "疾管署將該國調升為第二級旅遊疫情建議。", "Taiwan CDC raised the country to a Level 3 travel notice.", True),
    ("第二級 → Level 2", "疾管署將該國調升為第二級旅遊疫情建議。", "Taiwan CDC raised the country to a Level 2 travel notice.", False),
    # ranges, ROC years
    ("range 5至10天 → 5-15 days", "潛伏期為5至10天。", "The incubation period is 5-15 days.", True),
    ("range 5至10天 → 5 to 10 days", "潛伏期為5至10天。", "The incubation period is 5 to 10 days.", False),
    ("民國115年3月 → March 2025", "自民國115年3月起實施。", "In force from March 2025.", True),
    ("民國115年3月 → March 2026", "自民國115年3月起實施。", "In force from March 2026.", False),
    # ordinals and counts
    ("第3例 → 3 cases", "該國出現今年第3例本土病例。", "The country has reported 3 local cases this year.", True),
    ("第3例 → third case", "該國出現今年第3例本土病例。", "The country has reported its third local case this year.", False),
    # negation next to a number
    ("無死亡病例 → 1 death", "累計45例，無死亡病例。", "45 cases have been reported, with 1 death.", True),
    ("無死亡病例 → one death", "累計45例，無死亡病例。", "45 cases have been reported, including one death.", True),
    ("無死亡病例 → no deaths", "累計45例，無死亡病例。", "45 cases have been reported, with no deaths.", False),
    ("2例死亡 → no deaths", "累計45例，其中2例死亡，均不明原因。", "45 cases have been reported, with no deaths.", True),
    ("至少5例 → at most 5", "至少5例與該餐廳有關。", "At most 5 cases are linked to the restaurant.", True),
    ("至少5例 → at least 5", "至少5例與該餐廳有關。", "At least 5 cases are linked to the restaurant.", False),
    ("近千例 → over a thousand", "近千例。", "Over a thousand cases.", True),
    ("近千例 → nearly a thousand", "近千例。", "Nearly a thousand cases.", False),
    # codes are not numbers
    ("virus codes", "柬埔寨出現H5N1流感病例1例。", "Cambodia reported 1 human H5N1 influenza case.", False),
    ("COVID-19 and clade", "COVID-19疫情趨緩，2.3.4.4b分支持續。", "COVID-19 activity is easing; clade 2.3.4.4b persists.", False),
    # forms found on the real translations (false alarms of an earlier draft of these rules): must pass
    ("7/24為 is a date", "疫苗已於7/24為首位自願者接種。", "The vaccine was given to its first volunteer on 24 July.", False),
    ("WHO1/27 is a date", "澳洲疾管局1/9、WHO1/27。", "(Australian CDC, 9 January; WHO, 27 January).", False),
    ("days listed after a date", "3例分別於2/4、6、10發病。", "The 3 cases fell ill on 4, 6 and 10 February respectively.", False),
    ("CDC's range 3/28-/6/4", "共6國於2025/3/28-/6/4期間新增9起疫情。", "6 countries reported 9 outbreaks between 28 March and 4 June 2025.", False),
    ("variant share XFG(2.8%)", "變異株以XFG(2.8%)為少數。", "XFG (2.8%) is a minor variant.", False),
    ("Clade IIb(27例) is a count", "餘為Clade IIb(27例)。", "The rest were clade IIb (27 cases).", False),
    ("Clade IIb(27例) → 72 cases", "餘為Clade IIb(27例)。", "The rest were clade IIb (72 cases).", True),
    ("1歲半 → 18 months", "第2劑提前至1歲半接種。", "The second dose is brought forward to 18 months of age.", False),
    ("四歲半 → four-and-a-half", "死者為四歲半兒童。", "The death was a four-and-a-half-year-old child.", False),
    ("四歲半 → 4½", "死者為四歲半兒童。", "The death was a 4½-year-old child.", False),
    ("病例中六成 → 60%", "病例中六成為5歲以下兒童。", "60% of cases are children under 5.", False),
    ("病例中六成 → 70%", "病例中六成為5歲以下兒童。", "70% of cases are children under 5.", True),
    ("啟動三級 → Level 3", "當局啟動三級警戒。", "Authorities raised a Level 3 alert.", False),
    ("rate per million", "通報率為每百萬人77.4例。", "The notification rate was 77.4 per million.", False),
    ("增加6倍 → sixfold", "新增感染增加6倍。", "New infections increased sixfold.", False),
    ("二次傳播 → secondary spread", "首例二次傳播至其餘5人。", "The first case spread the virus to 5 others.", False),
    ("2026-27年 season", "PAHO宣布2026-27年流行季開始。", "PAHO announced the start of the 2026–27 season.", False),
    ("Echo 11 virus", "日本今年報告5例Echo11病例。", "Japan has reported 5 Echo 11 virus cases this year.", False),
    ("3例確診死亡 → 3 confirmed deaths", "累計26例疑病例,其中4例確診病例,3例確診死亡。",
     "26 suspected cases, including 4 confirmed cases and 3 confirmed deaths.", False),
    ("3例確診死亡 → 3 confirmed cases", "累計26例疑病例,其中3例確診死亡。", "26 suspected cases, including 3 confirmed cases.", True),
    ("26例病例死亡 → 26 of these cases died", "報告7,417例確定病例,其中26例病例死亡。",
     "7,417 confirmed cases, and 26 of these cases have died.", False),
    ("死亡病例數為216例 → 216 deaths", "兒童死亡病例數為216例。", "216 paediatric deaths.", False),
    ("病例數2例及死亡數1例 → 2 cases and 1 death", "高於去年病例數2例及死亡數1例。", "Above last year's 2 cases and 1 death.", False),
    ("93例確定病例死亡 → 93 of them confirmed", "死亡656例(其中93例確定病例死亡)。", "656 deaths (93 of them confirmed cases).", False),
    ("5千8百餘例 → over 5,800", "累計5千8百餘例死亡。", "More than 5,800 deaths.", False),
    ("101 ,214 (a stray space) → 101,214", "2024年累計101 ,214例病例。", "101,214 cases in 2024.", False),
    ("同月24日 is a date", "12月21日遭襲,巴國軍機於同月24日晚間空襲。", "Attacked on 21 December; on the evening of 24 December the military struck.", False),
    ("民國114年 named as ROC year 114", "自114年3月1日起調整。", "From 1 March 2025 (ROC Year 114), it changed.", False),
    ("不超過90天 → up to 90 days", "可免簽證入境不超過90天。", "Visa-free entry for up to 90 days.", False),
    ("不超過90天 → more than 90 days", "可免簽證入境不超過90天。", "Visa-free entry for more than 90 days.", True),
    ("1例新生兒死亡 → one newborn death", "通報1例新生兒死亡,今年迄今無其他死亡。", "One newborn death was reported; there have been no other deaths this year.", False),
]


@pytest.mark.parametrize("label,zh,en,hold", TRANSLATION, ids=[t[0] for t in TRANSLATION])
def test_translation_numbers(label, zh, en, hold):
    t = {"headline_en": "United States – Measles", "description_en": en,
         "summary_zh": "美國麻疹疫情", "summary_en": "Measles in the United States."}
    notes = [n for f, ns in F.digest_checks(HEAD, zh, t) for n in ns]
    assert bool(notes) is hold, notes


# digest summaries (summary_zh / summary_en): may leave facts out, may not change them
SUMMARY = [
    ("leaves numbers out", "美國麻疹疫情升溫，已有死亡病例。", "Measles is rising in the United States, with deaths.", False),
    ("same numbers", "美國今年麻疹2,746例、16例死亡。", "US: 2,746 measles cases this year, 16 deaths.", False),
    ("same numbers in words", "美國今年麻疹2,746例，十六例死亡。", "US: 2,746 measles cases this year, sixteen deaths.", False),
    ("Chinese summary changes the count", "美國今年麻疹2,764例。", "US: 2,746 measles cases this year.", True),
    ("English summary changes the count", "美國今年麻疹2,746例。", "US: 2,764 measles cases this year.", True),
    ("Chinese summary invents a number", "美國今年麻疹逾3000例。", "US: 2,746 measles cases this year.", True),
    ("English summary invents a number", "美國今年麻疹2,746例。", "US: 2,746 measles cases, 41 deaths.", True),
    ("Chinese summary moves the count to deaths", "美國今年16例麻疹、2,746例死亡。", "US: 2,746 measles cases.", True),
    ("English summary moves the count to deaths", "美國今年麻疹2,746例。", "US: 16 measles cases and 2,746 deaths.", True),
    ("English summary reverses the qualifier", "美國逾300例住院。", "US: up to 300 hospitalised.", True),
    ("English summary changes the decimal", "接種率約92.5%。", "Coverage about 95.2%.", True),
    ("English summary: a death where CDC has none", "美國麻疹2,746例。", "US: 2,746 measles cases.", False),
    ("Chinese summary in Chinese numerals", "美國今年麻疹兩千七百四十六例。", "US: 2,746 measles cases.", False),
]
# summaries written from their own source: totals of listed counts, round figures, small numerals in characters
SUMMARY_SRC = [
    ("total of listed counts", "英國報告20例、奧地利/法國均為7例、荷蘭1例,其中27例有旅遊史。", "歐洲35例相同菌株,27例有旅遊史",
     "Europe: 35 cases, 27 with travel history.", False),
    ("a total no sum gives", "英國報告20例、奧地利/法國均為7例、荷蘭1例,其中27例有旅遊史。", "歐洲36例相同菌株",
     "Europe: 36 cases.", True),
    ("千餘例 → over 1,000", "泰國達每月千餘例之規模。", "泰國每月逾1000例", "Thailand: over 1,000 cases a month.", False),
    ("兩起 → 2起", "香港發生兩起群聚,累計9例。", "香港2起群聚共9例", "Hong Kong: 2 clusters, 9 cases.", False),
    ("增加1倍 → up 100%", "較去年同期增加1倍。", "較去年增1倍", "Up 100% on last year.", False),
]


@pytest.mark.parametrize("label,src,szh,sen,hold", SUMMARY_SRC, ids=[t[0] for t in SUMMARY_SRC])
def test_summary_numbers_from_their_source(label, src, szh, sen, hold):
    t = {"headline_en": "Report", "description_en": "", "summary_zh": szh, "summary_en": sen}
    notes = [(f, n) for f, ns in F.digest_checks("報告", src, t) for n in ns if f.startswith("summary")]
    assert bool(notes) is hold, notes


@pytest.mark.parametrize("label,szh,sen,hold", SUMMARY, ids=[t[0] for t in SUMMARY])
def test_summary_numbers(label, szh, sen, hold):
    t = {"headline_en": "United States – Measles", "description_en": GOOD_EN, "summary_zh": szh, "summary_en": sen}
    notes = [(f, n) for f, ns in F.digest_checks(HEAD, DESC, t) for n in ns]
    assert bool(notes) is hold, notes
    assert all(f in ("summary_zh", "summary_en") for f, _ in notes)


# country AI overviews: numbers only from what the overview was written from
OV_SRC = ("近兩年 2年 兩年 notice_count 3 2026年12月16日 麻疹 美國今年麻疹2,746例、16例死亡 "
          "2026年3月2日 麻疹 美國德州爆發麻疹疫情，累計159例 2025年8月1日 登革熱 美國佛州出現本土登革熱病例")
OVERVIEW = [
    ("faithful", "近兩年疾管署共發布3則美國疫情摘要。今年麻疹累計2,746例、16例死亡，德州曾爆發159例。",
     "Taiwan CDC issued 3 digests on the United States in the past two years. Measles: 2,746 cases this year with 16 "
     "deaths; Texas had an outbreak of 159 cases.", False),
    ("Chinese overview changes a count", "今年麻疹累計27,460例、16例死亡。", "Measles: 2,746 cases with 16 deaths.", True),
    ("English overview changes a count", "今年麻疹累計2,746例、16例死亡。", "Measles: 2,746 cases with 61 deaths.", True),
    ("overview invents a number", "今年麻疹累計2,746例、16例死亡，另有約500人住院。",
     "Measles: 2,746 cases with 16 deaths; about 500 hospitalised.", True),
    ("overview moves the count to another noun", "今年麻疹累計16例、2,746例死亡。", "Measles: 16 cases, 2,746 deaths.", True),
    ("overview: notice count and window", "近兩年共3則摘要。", "3 digests in the past two years.", False),
    ("overview: year of a notice", "2025年8月佛州出現本土登革熱。", "Florida had local dengue in August 2025.", False),
    ("the two languages leave out different facts (each written from the notices)", "今年麻疹累計2,746例、16例死亡。",
     "Measles: 2,746 cases this year; Texas had an outbreak of 159 cases.", False),
]


@pytest.mark.parametrize("label,zh,en,hold", OVERVIEW, ids=[t[0] for t in OVERVIEW])
def test_overview_numbers(label, zh, en, hold):
    notes = F.overview_notes(OV_SRC, zh, en)
    assert bool(notes) is hold, notes


# ------------------------------------------------------------------ overviews: the three paths (#53)
def _us(conn):
    from pipeline import common as C
    h = C.sha1(HEAD, DESC)
    conn.execute("INSERT INTO epidemics(id,content_hash,row_hash,effective,headline,description,disease,isos,url,"
                 "is_global) VALUES(?,?,?,?,?,?,?,?,?,0)",
                 ("e1", h, "r", "2026-12-17T08:00:00+08:00", HEAD, DESC, "麻疹", "US",
                  "https://www.cdc.gov.tw/Bulletin/Detail/e1"))
    conn.commit()
    return h


OV_GOOD = {"zh": "近兩年共 1 則疫情通報。美國今年累計2,746例麻疹、16例死亡。",
           "en": "1 notice in the past two years. The United States has reported 2,746 measles cases this year, 16 deaths."}
OV_BAD = {"zh": "近兩年共 1 則疫情通報。美國今年累計2,746例麻疹、61例死亡。",
          "en": "1 notice in the past two years. The United States has reported 2,746 measles cases this year, 61 deaths."}


def _ov_export(conn):
    from pipeline import export
    return export.build_epidemics(conn, "x", export.Names(conn))["overviews"]["US"]


def test_overview_gemini_path_blocks_a_wrong_number(conn):
    from pipeline import common as C, gemini
    _us(conn)
    v = gemini._overview_inputs(conn, C.window_start())["US"]

    class Model:
        model = "m"
        reply = OV_BAD

        def generate_json(self, system, user, schema):
            return [dict(self.reply, iso="US")]

    stats = {"overviews": 0, "errors": 0, "consecutive_errors": 0}
    gemini._overview_batch(conn, Model(), [v], stats)
    assert stats["overviews"] == 0 and stats["blocked"] == 1
    assert conn.execute("SELECT COUNT(*) FROM overviews").fetchone()[0] == 0
    assert conn.execute("SELECT last_error FROM ai_failures WHERE kind='overview' AND key='US'").fetchone()[0] \
        .startswith("high-risk check")
    ov = _ov_export(conn)
    assert ov["ai"] is False and "61" not in ov["zh"] + ov["en"]   # degraded: the CDC notices, never the wrong text
    Model.reply = OV_GOOD
    gemini._overview_batch(conn, Model(), [v], stats)
    assert stats["overviews"] == 1 and _ov_export(conn)["ai"] is True


def test_overview_import_then_export_holds_until_reviewed(conn):
    from pipeline import common as C, gemini, import_translations as I
    _us(conn)
    v = gemini._overview_inputs(conn, C.window_start())["US"]
    hashes = {"US": {"hash": v["_hash"], "at": "x"}}
    assert I.import_overviews(conn, {"US": {**OV_BAD, "v": v["_hash"]}}, "m", hashes)[0] == 1
    ov = _ov_export(conn)
    assert ov["ai"] is False and ov["pending"] is True and ov["held"] is True
    assert ov["zh"].startswith("AI 概況待人工確認") and ov["en"].startswith("AI overview held for review")
    assert "61" not in ov["zh"] + ov["en"]
    held = [x for x in I.held_items(conn) if x["kind"] == "overview"]
    assert [x["hash"] for x in held] == ["US"] and any("61" in n for n in held[0]["notes"])
    left, done = I.review(conn, ["US"], "QA")
    assert done == ["US"] and not [x for x in left if x["kind"] == "overview"]
    assert _ov_export(conn)["ai"] is True
    # the text changes afterwards: the review does not carry over
    conn.execute("UPDATE overviews SET en=? WHERE iso='US'", (OV_BAD["en"].replace("61", "62"),))
    conn.commit()
    assert _ov_export(conn).get("held") is True


def test_overview_with_the_right_numbers_is_published(conn):
    from pipeline import common as C, gemini, import_translations as I
    _us(conn)
    v = gemini._overview_inputs(conn, C.window_start())["US"]
    assert I.import_overviews(conn, {"US": {**OV_GOOD, "v": v["_hash"]}}, "m", {"US": {"hash": v["_hash"]}})[0] == 1
    ov = _ov_export(conn)
    assert ov["ai"] is True and "held" not in ov and "pending" not in ov
