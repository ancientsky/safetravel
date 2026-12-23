"""Full-width punctuation in the exported Chinese texts (common.zh_width): NFKC makes it half width on the way in."""
import json

import pytest

from pipeline import common as C
from pipeline import export, mofa


@pytest.mark.parametrize("raw, want", [
    ("以麻疹為主,另有腦膜炎;死亡10例", "以麻疹為主，另有腦膜炎；死亡10例"),
    ("疫情:今年1,234例,死亡5例", "疫情：今年1,234例，死亡5例"),  # a thousands separator is no comma
    ("風險,5月至10月", "風險，5月至10月"),
    ("泰國南部5府(北大年府Pattani)", "泰國南部5府（北大年府Pattani）"),
    ("邦岱(Bondi)海灘", "邦岱(Bondi)海灘"),  # a name in Latin letters keeps its brackets
    ("(致死率29%),9成有旅遊史", "（致死率29%），9成有旅遊史"),
    ("https://www.boca.gov.tw/a,b?x=1;y=2", "https://www.boca.gov.tw/a,b?x=1;y=2"),
    ("10:30 起飛", "10:30 起飛"),
    ("Dengue, Zika (2 cases)", "Dengue, Zika (2 cases)"),
    ("", ""),
])
def test_zh_width(raw, want):
    got = C.zh_width(raw)
    assert got == want
    assert C.nfkc(got) == C.nfkc(raw)  # widths only
    assert C.zh_width(got) == got


def test_widen_keeps_a_missing_translation_recognisable():
    d = {"zh": "疫情,升溫", "en": "疫情,升溫"}
    C.widen(d)
    assert d == {"zh": "疫情，升溫", "en": "疫情，升溫"}
    d = {"zh": "疫情,升溫", "en": "Cases rise, fast"}
    C.widen(d)
    assert d == {"zh": "疫情，升溫", "en": "Cases rise, fast"}
    d = {"summary_zh": "注意,安全"}
    C.widen(d, "summary_zh", "summary_en")
    assert d == {"summary_zh": "注意，安全"}


def test_widen_epidemics_and_warnings():
    index = {"items": [{"summary_zh": "甲,乙", "summary_en": "A, B"}], "overviews": {"TH": {"zh": "丙;丁", "en": "C; D"}}}
    zh = "泰國甲,乙。越南丙,丁"
    details = {"TH": {"x": {"zh": zh, "en": "Thai A, B. Viet C", "excerpt": {"zh": ["泰國甲,乙。"], "en": ["Thai A, B."]}},
                      "y": {"zh": zh, "en": zh, "excerpt": {"zh": ["泰國甲,"], "en": ["丙,"]}}}}  # y: not translated yet
    export.widen_epidemics(index, details)
    assert index == {"items": [{"summary_zh": "甲，乙", "summary_en": "A, B"}], "overviews": {"TH": {"zh": "丙；丁", "en": "C; D"}}}
    wide = "泰國甲，乙。越南丙，丁"
    assert details["TH"]["x"] == {"zh": wide, "en": "Thai A, B. Viet C", "excerpt": {"zh": ["泰國甲，乙。"], "en": ["Thai A, B."]}}
    assert details["TH"]["y"] == {"zh": wide, "en": wide, "excerpt": {"zh": ["泰國甲，"], "en": ["丙，"]}}
    countries = {"TH": {"summary_zh": "戊,己", "areas": [{"area_zh": "庚,辛", "summary_zh": "壬,癸"}]}}
    texts = {"1": "一、 注意,安全"}
    mofa.widen(countries, texts)
    assert countries == {"TH": {"summary_zh": "戊，己", "areas": [{"area_zh": "庚,辛", "summary_zh": "壬，癸"}]}}
    assert texts == {"1": "一、 注意，安全"}


def test_published_texts_are_wide():
    """The published files hold no half-width comma between two Chinese characters."""
    import re
    half = re.compile("[\u3400-\u9fff],[\u3400-\u9fff]")
    d = C.web_data()
    e = json.loads((d / "epidemics.json").read_text(encoding="utf-8"))
    w = json.loads((d / "warnings.json").read_text(encoding="utf-8"))
    t = json.loads((d / "warnings-text.json").read_text(encoding="utf-8"))
    texts = [i["summary_zh"] for i in e["items"]] + [o["zh"] for o in e["overviews"].values()]
    texts += [c["summary_zh"] for c in w["countries"].values()] + list(t.values())
    assert len(texts) > 500 and not [x[:60] for x in texts if half.search(x)]
