"""#58: per-country passages of multi-country CDC notices (pipeline/export.py country_excerpt / add_country_excerpts)."""
from pipeline import export, validate

# 2026-12-15 global dengue notice (official Chinese text and its stored translation, as published)
ZH = ("美國佛羅里達州今年截至12/5累計報告707例本土病例及535例境外移入病例;今年本土病例數已達近年高峰(2023年199例)的3倍以上,"
      "為該州自1930年以來最大規模疫情。另關島今年截至12/9報告今年首例確定病例,經疫調判定為本土感染。 "
      "泰國今年截至12/9累計報告4萬1,515例病例及56例死亡,曼谷亦為全國死亡數最多地區。 "
      "越南多樂省(Dak Lak) 今年截至12/8累計報告1萬5,043例及4例死亡。另該國今年截至第45週(11/8)累計報告逾19萬例病例及21例死亡。 "
      "多明加疫情持續,第46週(11/15-21)新增56例確定病例,今年累計報告767例。")
EN = ("Florida, United States, reported 707 local cases and 535 imported cases cumulatively as of 5 December this year. "
      "The local case count is more than three times the recent peak (199 cases in 2023) and is the largest outbreak in the state since 1930. "
      "Guam reported its first confirmed case this year as of 9 December; investigation classified it as locally acquired. "
      "Thailand reported 41,515 cases and 56 deaths cumulatively as of 9 December this year. Bangkok has the most deaths of any area. "
      "Dak Lak Province, Vietnam, reported 15,043 cases and 4 deaths as of 8 December. "
      "Vietnam also reported over 190,000 cases and 21 deaths this year as of week 45 (8 November). "
      "The Dominican Republic's outbreak continues, with 56 new confirmed cases in week 46, bringing the total this year to 767.")
LISTED = ["DO", "TH", "US", "VN"]
NAMES = export.excerpt_names({
    "US": {"zh": "美國", "en": "United States"}, "VN": {"zh": "越南", "en": "Vietnam"}, "TH": {"zh": "泰國", "en": "Thailand"},
    "DO": {"zh": "多明尼加", "en": "Dominican Republic"}, "GU": {"zh": "關島", "en": "Guam"}, "IN": {"zh": "印度", "en": "India"},
    "ID": {"zh": "印度尼西亞", "en": "Indonesia"}, "CD": {"zh": "剛果民主共和國", "en": "Democratic Republic of the Congo"},
    "CG": {"zh": "剛果", "en": "Republic of the Congo"}, "AU": {"zh": "澳洲", "en": "Australia"},
})


def ex(iso, zh=ZH, en=EN, listed=LISTED):
    return export.country_excerpt(zh, en, iso, listed, NAMES)


def test_us_and_vn_get_their_own_paragraph_in_both_languages():
    us, vn = ex("US"), ex("VN")
    assert us["zh"] == [ZH.split(" ")[0].strip()] and "關島" in us["zh"][0]      # Guam is part of the US paragraph
    assert us["en"][0].startswith("Florida, United States") and len(us["en"]) == 3 and not any("Thailand" in s for s in us["en"])
    assert vn["zh"][0].startswith("越南多樂省") and "另該國" in vn["zh"][0] and "泰國" not in "".join(vn["zh"])
    assert "多明加" not in "".join(vn["zh"])  # the next paragraph (another country, misspelt) is not a continuation
    assert vn["en"][0].startswith("Dak Lak Province, Vietnam") and vn["en"][1].startswith("Vietnam also") and len(vn["en"]) == 2
    for e, src in ((us, None), (vn, None)):
        assert all(s in ZH for s in e["zh"]) and all(s in EN for s in e["en"])   # verbatim slices only


def test_no_excerpt_when_the_text_does_not_name_the_country():
    # the official text misspells 多明尼加 (多明加): no reliable passage → the page shows the note and the full-text link
    assert ex("DO") is None


def test_coverage_follows_the_official_list_not_place_names():
    # Guam is named in the text but is not in the notice's ISO list: no card, no excerpt
    out = export.country_excerpts([{"id": "x", "countries": LISTED, "description_zh": ZH, "description_en": EN}], NAMES)
    assert set(out["x"]) == {"TH", "US", "VN"} and "GU" not in out["x"]


def test_english_dropped_when_numbers_do_not_line_up():
    en_bad = EN.replace("41,515", "41,000")
    th = ex("TH", en=en_bad)
    assert th["zh"] and th["en"] == []
    assert ex("TH")["en"][0].startswith("Thailand reported 41,515")


def test_longest_name_wins_and_radicals_fold():
    zh = "印度尼西亞新增病例300例。 印度通報200例。"
    en = "Indonesia reported 300 cases. India reported 200 cases."
    assert ex("IN", zh, en, ["ID", "IN"]) == {"zh": ["印度通報200例。"], "en": ["India reported 200 cases."]}
    zh2 = "澳洲通報1例疑似個案,檢驗陰性。 剛果⺠主共和國新增48例。"  # ⺠ radical look-alike in the official text
    got = ex("CD", zh2, "", ["AU", "CD"])
    assert got["zh"] == ["剛果⺠主共和國新增48例。"] and got["en"] == []


def test_excerpts_land_in_the_country_detail_files_and_validate():
    items = [{"id": "x", "countries": LISTED, "description_zh": ZH, "description_en": EN},
             {"id": "y", "countries": ["VN"], "description_zh": "越南新增病例。", "description_en": "Vietnam reported cases."}]
    details = {"US": {"x": {"zh": ZH, "en": EN}}, "VN": {"x": {"zh": ZH, "en": EN}, "y": {"zh": "越南新增病例。", "en": "Vietnam reported cases."}},
               "DO": {"x": {"zh": ZH, "en": EN}}, "TH": {"x": {"zh": ZH, "en": EN}}}
    export.add_country_excerpts(items, details, NAMES)
    assert details["US"]["x"]["excerpt"]["zh"][0].startswith("美國") and "excerpt" not in details["DO"]["x"]
    assert "excerpt" not in details["VN"]["y"]                                   # single-country notice: nothing added
    v = validate.V()
    validate.check_excerpt(v, "US.x", details["US"]["x"])
    assert v.errors == []
    forged = {"zh": ZH, "en": EN, "excerpt": {"zh": ["美國今年疫情已結束。"], "en": []}}  # not a slice of the official text
    v = validate.V()
    validate.check_excerpt(v, "US.x", forged)
    assert any("not in the zh text" in str(e) for e in v.errors)


def test_a_following_paragraph_that_goes_on_about_the_place_is_kept():
    zh = "奈及利亞宣布疫情結束。 剛果民主共和國(DRC)持續新增病例,12/7新增48例。 目前累計12,888例確定病例。"
    en = "Nigeria declared its outbreak over. The DRC continues to report new cases: 48 on 7 December. A total of 12,888 confirmed cases have been recorded."
    cd = ex("CD", zh, en, ["CD", "NG"])
    assert cd["zh"] == ["剛果民主共和國(DRC)持續新增病例,12/7新增48例。", "目前累計12,888例確定病例。"]
    assert cd["en"] == ["The DRC continues to report new cases: 48 on 7 December.", "A total of 12,888 confirmed cases have been recorded."]
